import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { GAME_CONFIG } from '../config/game';
import type { Track } from '../track/Track';

const UP = new THREE.Vector3(0, 1, 0);
/** 可切换的候选车道（赛道半宽 6.5m，车宽 1.9m，±4.5 仍留安全余量） */
const FREE_LANES = [-4.5, -2.2, 0, 2.2, 4.5];
/** 车道偏移上限，巡游+弯道内切叠加后也不能压到路缘 */
const LANE_LIMIT = 5.2;

/**
 * 单车驾驶性格：把原本"速度只差 7.5%、两条车道齐步走"的 AI
 * 拆成四种明显不同的开法，彼此之间会自然拉开、聚合、再拉开。
 * 这也是 Q1/Q2 答辩里可指认的"AI 行为分级"考点。
 */
interface DrivingStyle {
  /** 直道能力，决定基础速度档次 */
  skill: number;
  /** 速度波动频率（rad/s），各不相同 → 节奏不同步 */
  pace: number;
  /** 速度波动幅度（m/s），激进车忽快忽慢，稳健车匀速 */
  wave: number;
  /** 入弯减速强度 0~1，乘以前瞻曲率；早刹车的车弯中明显掉速 */
  brake: number;
  /** 走线巡游幅度（m），叠加在偏好车道上缓慢摆动 */
  wander: number;
  /** 弯道内切倾向（m），激进车切弯心，保守车走外侧 */
  apex: number;
  /** 变道激进度：>=0.6 遇前车主动换道超车，<0.6 倾向跟车 */
  aggression: number;
  /** 跟车减速强度，保守车离前车越近收油越明显 */
  follow: number;
  /** 速度响应快慢（越大越贴近目标速度） */
  response: number;
  /** 相位种子，让四辆车的波动起点彻底错开 */
  seed: number;
  /** 偏好车道 = laneOffset × 该系数 */
  laneFactor: number;
}

/**
 * 四种性格按 index 顺序分配：激进领跑 / 稳健追赶 / 灵巧游走 / 保守收尾。
 * 参数集中在 Rival.ts，只影响 AI 行为，不改物理与判定。
 */
const STYLES: DrivingStyle[] = [
  // AI-1 激进领跑：最快、晚刹车、速度起伏大、主动超车
  { skill: 1.00, pace: 0.85, wave: 1.70, brake: 0.10, wander: 0.50, apex: 1.80, aggression: 0.95, follow: 0.05, response: 2.4, seed: 0.0, laneFactor: 1.35 },
  // AI-2 稳健追赶：中高速、几乎匀速、走线干净
  { skill: 0.78, pace: 1.35, wave: 0.45, brake: 0.24, wander: 0.15, apex: 0.70, aggression: 0.50, follow: 0.20, response: 1.7, seed: 2.1, laneFactor: -1.10 },
  // AI-3 灵巧游走：中速、节奏最快、频繁变换走线
  { skill: 0.62, pace: 2.15, wave: 1.15, brake: 0.18, wander: 1.10, apex: 1.20, aggression: 0.75, follow: 0.10, response: 2.0, seed: 4.3, laneFactor: 0.45 },
  // AI-4 保守收尾：偏慢、早刹车、稳稳跟车
  { skill: 0.48, pace: 0.60, wave: 0.70, brake: 0.34, wander: 0.25, apex: 0.40, aggression: 0.25, follow: 0.35, response: 1.2, seed: 5.7, laneFactor: -0.45 },
];

/**
 * AI 对手：沿赛道中心线巡航，不做物理刚体。
 * 设计借鉴 HexGL 的样条巡道与 LibreCorsa 的对手分级思路，
 * 但代码完全独立实现（两个参考项目均非可直接复制的许可）。
 * 图形学考点：样条曲线求值、朝向插值（切线 → 旋转）、前瞻曲率估计。
 */
export class Rival {
  readonly mesh = new THREE.Group();
  /** 运动学碰撞体：随样条移动，能挡住玩家车但不受玩家撞击影响路线 */
  readonly body: CANNON.Body;
  readonly name: string;
  readonly color: number;

  /** 归一化弧长进度 0~1 */
  t = 0;
  lap = 1;
  finished = false;

  private speed = 0;
  /** 本车驾驶性格（四种风格循环分配） */
  private readonly style: DrivingStyle;
  lane: number; // 当前车道偏移（巡游/避让时平滑变化）
  private phase = 0; // 速度波动相位，起点由 seed 错开

  constructor(
    private readonly track: Track,
    index: number,
    world: CANNON.World,
  ) {
    const cfg = GAME_CONFIG.ai;
    this.style = STYLES[index % STYLES.length];
    this.color = [0x00e5ff, 0xffd166, 0x06d6a0, 0xef476f, 0xb388ff][index % 5];
    this.name = `AI-${index + 1}`;
    this.lane = THREE.MathUtils.clamp(cfg.laneOffset * this.style.laneFactor, -LANE_LIMIT, LANE_LIMIT);
    this.speed = this.targetSpeed(1);

    // 碰撞体：与玩家车同尺寸的运动学盒体，能挡住玩家但不受玩家撞击偏离路线。
    // 注意：碰撞体逻辑保持原样，性格差异只改变巡道速度与走线，不改变碰撞行为。
    this.body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      shape: new CANNON.Box(new CANNON.Vec3(0.95, 0.3, 1.8)),
    });
    world.addBody(this.body);

    this.buildMesh();
  }

  /**
   * 前瞻曲率：取当前采样点与前方第 8 个采样点（约 21m）的切线夹角。
   * amount 0=直道、1=急弯；sign 表示转向方向，供内外线选择。
   * 只读 track.samples，不改赛道任何数据。
   */
  private curvatureAt(t: number): { amount: number; sign: number } {
    const samples = this.track.samples;
    const n = samples.length;
    const wrapped = ((t % 1) + 1) % 1;
    const i = Math.floor(wrapped * n) % n;
    const a = samples[i].tangent;
    const b = samples[(i + 8) % n].tangent;
    const dot = THREE.MathUtils.clamp(a.x * b.x + a.z * b.z, -1, 1);
    const angle = Math.acos(dot); // 0~π
    // XZ 平面叉积的 y 分量决定转向左右
    const crossY = a.z * b.x - a.x * b.z;
    return { amount: Math.min(1, angle / 0.9), sign: Math.sign(crossY) || 1 };
  }

  /** 按性格、圈数与前方弯道计算目标速度：档次差 + 波动 + 入弯减速 */
  private targetSpeed(lap: number): number {
    const cfg = GAME_CONFIG.ai;
    const s = this.style;
    const base = cfg.baseSpeed * (1 - cfg.skillSpread + s.skill * cfg.skillSpread);
    const lapUp = (lap - 1) * cfg.lapSpeedUp;
    const curve = this.curvatureAt(this.t);
    const brake = s.brake * curve.amount * base; // 早刹车的车弯中明显掉速
    const jitter = Math.sin(this.phase) * s.wave * (1 - s.skill * 0.35);
    return Math.max(9, base + lapUp + jitter - brake);
  }

  /** 每辆车不同的走线：偏好车道 + 缓慢巡游 + 弯道内外切 */
  private desiredLane(): number {
    const cfg = GAME_CONFIG.ai;
    const s = this.style;
    const wander = Math.sin(this.phase * 0.53 + s.seed) * s.wander;
    const curve = this.curvatureAt(this.t);
    const apex = -curve.sign * s.apex * curve.amount;
    return THREE.MathUtils.clamp(
      cfg.laneOffset * s.laneFactor + wander + apex,
      -LANE_LIMIT,
      LANE_LIMIT,
    );
  }

  /** 从候选车道里挑一条离所有前车最远、离当前车道最近的空档 */
  private pickFreeLane(ahead: { lane: number }[]): number {
    let best = this.lane;
    let bestScore = -Infinity;
    for (const lane of FREE_LANES) {
      let minGap = Infinity;
      for (const other of ahead) minGap = Math.min(minGap, Math.abs(other.lane - lane));
      const score = Math.min(minGap, 4) - Math.abs(lane - this.lane) * 0.25;
      if (score > bestScore) {
        bestScore = score;
        best = lane;
      }
    }
    return best;
  }

  /** 几何体拼装低模对手车，发射物用自发光材质区分 */
  private buildMesh(): void {
    const bodyMat = new THREE.MeshStandardMaterial({
      color: this.color,
      metalness: 0.7,
      roughness: 0.3,
      emissive: this.color,
      emissiveIntensity: 0.25,
      flatShading: true,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x0a1424,
      metalness: 0.9,
      roughness: 0.15,
    });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x11131e, roughness: 0.9 });

    const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.55, 3.6), bodyMat);
    chassis.position.y = 0.05;
    chassis.castShadow = true;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.45, 1.6), glassMat);
    cabin.position.set(0, 0.48, 0.15);
    const wing = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.09, 0.4), bodyMat);
    wing.position.set(0, 0.45, 1.62);

    const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.24, 10);
    for (const [x, z] of [[-1.0, -1.2], [1.0, -1.2], [-1.0, 1.2], [1.0, 1.2]]) {
      const wheel = new THREE.Mesh(wheelGeo, darkMat);
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(x, -0.22, z);
      this.mesh.add(wheel);
    }
    this.mesh.add(chassis, cabin, wing);
  }

  /** 回到起跑线：前后错位排布 + 各自偏好车道，开局就不是一坨 */
  reset(index: number): void {
    const cfg = GAME_CONFIG.ai;
    this.t = 0.02 * (index + 1);
    this.lap = 1;
    this.finished = false;
    this.lane = THREE.MathUtils.clamp(cfg.laneOffset * this.style.laneFactor, -LANE_LIMIT, LANE_LIMIT);
    this.phase = this.style.seed;
    this.speed = this.targetSpeed(1);
    this.syncMesh();
  }

  /**
   * 每帧推进：按性格波动速度 + 前瞻弯道减速 + 差异化超车/跟车 + 圈数递增。
   * rivalsProgress 是其它车（含玩家）的全局进度，用于避让判断。
   */
  update(dt: number, rivalsProgress: { progress: number; lane: number }[]): void {
    if (this.finished) return;

    const cfg = GAME_CONFIG.ai;
    const s = this.style;
    // 节奏各异：频率由 pace 决定，起点由 seed 错开，不再齐步走
    this.phase += dt * s.pace;

    const myProgress = (this.lap - 1) + this.t;
    const ahead = rivalsProgress
      .map((other) => ({ ...other, gap: (other.progress - myProgress) * this.track.length }))
      .filter((other) => other.gap > 1 && other.gap < cfg.avoidDistance);

    let wantLane = this.desiredLane();
    let target = this.targetSpeed(this.lap);

    if (ahead.length > 0) {
      const nearestGap = Math.min(...ahead.map((other) => other.gap));
      const close = 1 - nearestGap / cfg.avoidDistance;
      if (s.aggression >= 0.6) {
        // 激进车：主动找空档变道超车，不怎么收油
        wantLane = this.pickFreeLane(ahead);
      } else {
        // 保守车：倾向跟车，越近收油越明显
        target *= 1 - s.follow * close;
      }
    }

    this.lane += (wantLane - this.lane) * Math.min(1, dt * 3);
    this.speed += (target - this.speed) * Math.min(1, dt * s.response);

    // 速度换算成弧长增量：Δt = 速度 × 时间 / 赛道总长
    this.t += (this.speed * dt) / this.track.length;
    if (this.t >= 1) {
      this.t -= 1;
      this.lap += 1;
      if (this.lap > GAME_CONFIG.totalLaps) {
        this.lap = GAME_CONFIG.totalLaps;
        this.finished = true;
      }
    }
    this.syncMesh();
  }

  /** 把弧长进度与车道偏移换算成世界坐标与朝向，并同步物理碰撞体 */
  private syncMesh(): void {
    const { point, tangent } = this.track.getPointAt(this.t);
    const side = new THREE.Vector3().crossVectors(tangent, UP).normalize();
    const x = point.x + side.x * this.lane;
    const z = point.z + side.z * this.lane;
    const yaw = Math.atan2(-tangent.x, -tangent.z);

    this.mesh.position.set(x, GAME_CONFIG.vehicle.rideHeight, z);
    this.mesh.rotation.y = yaw;

    // 运动学刚体随网格移动：直接对齐位置/朝向，标记 AABB 需重算以保证碰撞检测生效
    this.body.position.set(x, GAME_CONFIG.vehicle.rideHeight, z);
    this.body.quaternion.setFromEuler(0, yaw, 0);
    this.body.aabbNeedsUpdate = true;
  }

  /** 全局进度 = 已完成圈数 + 当前圈弧长，用于名次排序 */
  get progress(): number {
    return (this.lap - 1) + this.t;
  }
}

/** AI 车队：统一管理生成、更新与进度收集 */
export class RivalField {
  readonly rivals: Rival[] = [];

  constructor(
    track: Track,
    scene: THREE.Scene,
    world: CANNON.World,
  ) {
    for (let i = 0; i < GAME_CONFIG.ai.count; i++) {
      const rival = new Rival(track, i, world);
      rival.reset(i);
      this.rivals.push(rival);
      scene.add(rival.mesh);
    }
  }

  reset(): void {
    this.rivals.forEach((rival, index) => rival.reset(index));
  }

  update(dt: number, playerProgress: { progress: number; lane: number }): void {
    const all = [
      ...this.rivals.map((r) => ({ progress: r.progress, lane: r.lane })),
      playerProgress,
    ];
    for (const rival of this.rivals) rival.update(dt, all);
  }
}
