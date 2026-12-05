import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { DIFFICULTIES, GAME_CONFIG, runtimeConfig, type AiDifficulty } from '../config/game';
import type { Track } from '../track/Track';

const UP = new THREE.Vector3(0, 1, 0);
/** 可切换的候选车道（赛道半宽 6.5m，车宽 1.9m，±4.5 仍留安全余量） */
const FREE_LANES = [-4.5, -2.2, 0, 2.2, 4.5];
/** 车道偏移上限，巡游+弯道内切叠加后也不能压到路缘 */
const LANE_LIMIT = 5.2;

/**
 * 单车驾驶性格：四辆车各有不同开法，彼此自然拉开、聚合、再拉开。
 * 参数会被难度档位缩放（职业档整体更快、更会攻弯）。
 */
interface DrivingStyle {
  skill: number;      // 直道能力档次
  pace: number;       // 速度波动频率（rad/s），各不相同
  wave: number;       // 速度波动幅度（m/s）
  brake: number;      // 入弯减速强度 0~1
  wander: number;     // 走线巡游幅度（m）
  apex: number;       // 弯道内切倾向（m）
  aggression: number; // 变道超车激进度
  follow: number;     // 跟车收油强度
  response: number;   // 速度响应快慢
  seed: number;       // 相位种子
  laneFactor: number; // 偏好车道系数
}

const STYLES: DrivingStyle[] = [
  // AI-1 激进领跑
  { skill: 1.00, pace: 0.85, wave: 1.70, brake: 0.10, wander: 0.50, apex: 1.80, aggression: 0.95, follow: 0.05, response: 2.4, seed: 0.0, laneFactor: 1.35 },
  // AI-2 稳健追赶
  { skill: 0.78, pace: 1.35, wave: 0.45, brake: 0.24, wander: 0.15, apex: 0.70, aggression: 0.50, follow: 0.20, response: 1.7, seed: 2.1, laneFactor: -1.10 },
  // AI-3 灵巧游走
  { skill: 0.62, pace: 2.15, wave: 1.15, brake: 0.18, wander: 1.10, apex: 1.20, aggression: 0.75, follow: 0.10, response: 2.0, seed: 4.3, laneFactor: 0.45 },
  // AI-4 保守收尾
  { skill: 0.48, pace: 0.60, wave: 0.70, brake: 0.34, wander: 0.25, apex: 0.40, aggression: 0.25, follow: 0.35, response: 1.2, seed: 5.7, laneFactor: -0.45 },
];

/** 当前难度档位（由 Game 在开始比赛前设置） */
let activeDifficulty: AiDifficulty = runtimeConfig.difficulty;

/**
 * AI 对手：沿赛道样条巡道，带运动学碰撞体。
 * 图形学考点：样条曲线求值、切线→朝向插值、多点前瞻曲率估计。
 * 玩法：不同难度决定速度与技术；AI 按弯道曲率自行选速与内外线，不再是人机式匀速。
 */
export class Rival {
  readonly mesh = new THREE.Group();
  readonly body: CANNON.Body;
  readonly name: string;
  readonly color: number;

  /** 归一化弧长进度：可为负（起跑线后方），0~1 为第一圈 */
  t = 0;
  lap = 0;
  finished = false;

  private speed = 0;
  private readonly style: DrivingStyle;
  lane: number;
  private phase = 0;

  constructor(
    private readonly track: Track,
    private readonly index: number,
    world: CANNON.World,
  ) {
    this.style = STYLES[index % STYLES.length];
    this.color = [0x00e5ff, 0xffd166, 0x06d6a0, 0xef476f, 0xb388ff][index % 5];
    this.name = `AI-${index + 1}`;
    this.lane = THREE.MathUtils.clamp(
      GAME_CONFIG.ai.laneOffset * this.style.laneFactor, -LANE_LIMIT, LANE_LIMIT,
    );

    this.body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      shape: new CANNON.Box(new CANNON.Vec3(0.95, 0.3, 1.8)),
    });
    world.addBody(this.body);
    this.buildMesh();
  }

  /** 难度档位预设 */
  private get preset() {
    return DIFFICULTIES[activeDifficulty];
  }

  /**
   * 多点前瞻曲率：对前方 4 段（约 10/20/30/40m）采样切线夹角，
   * 取最大夹角作为"最急弯"，让 AI 提前减速而不是到弯心才反应。
   */
  private curvatureAt(t: number): { amount: number; sign: number } {
    const samples = this.track.samples;
    const n = samples.length;
    const wrapped = ((t % 1) + 1) % 1;
    const i = Math.floor(wrapped * n) % n;
    const a = samples[i].tangent;
    let worst = 0;
    let sign = 1;
    for (const step of [5, 10, 18, 26]) {
      const b = samples[(i + step) % n].tangent;
      const dot = THREE.MathUtils.clamp(a.x * b.x + a.z * b.z, -1, 1);
      const angle = Math.acos(dot);
      if (angle > worst) {
        worst = angle;
        const crossY = a.z * b.x - a.x * b.z;
        sign = Math.sign(crossY) || 1;
      }
    }
    return { amount: Math.min(1, worst / 0.85), sign };
  }

  /** 按难度、性格、圈数与前方弯道计算目标速度 */
  private targetSpeed(): number {
    const s = this.style;
    const p = this.preset;
    // 难度基准 × 该车档次（skillSpread 决定四车间差距）
    const base = p.baseSpeed * (1 - p.skillSpread + s.skill * p.skillSpread);
    const lapUp = Math.max(0, this.lap) * p.lapSpeedUp;
    const curve = this.curvatureAt(this.t);
    // 弯道减速由难度的 cornerPenalty 主导（低难度减得多），性格只做微调。
    // 这样三档难度的实际均速才与标称值一致，不会出现"职业档也慢吞吞"。
    const brake = (p.cornerPenalty + s.brake * 0.08) * curve.amount * base;
    const jitter = Math.sin(this.phase) * s.wave * (1 - s.skill * 0.35);
    // 直道 floor：保证难度标称速度能真正跑出来
    return Math.max(p.baseSpeed * 0.5, base + lapUp + jitter - brake);
  }

  /** 每辆车不同的走线：偏好车道 + 巡游 + 弯道内外切（会攻弯的车切得更准） */
  private desiredLane(): number {
    const s = this.style;
    const p = this.preset;
    const wander = Math.sin(this.phase * 0.53 + s.seed) * s.wander;
    const curve = this.curvatureAt(this.t);
    const apex = -curve.sign * s.apex * curve.amount * p.cornerSkill;
    return THREE.MathUtils.clamp(
      GAME_CONFIG.ai.laneOffset * s.laneFactor + wander + apex,
      -LANE_LIMIT, LANE_LIMIT,
    );
  }

  /** 从候选车道挑一条离前车最远、离当前车道最近的空档 */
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

  private buildMesh(): void {
    const bodyMat = new THREE.MeshStandardMaterial({
      color: this.color, metalness: 0.65, roughness: 0.32,
      emissive: this.color, emissiveIntensity: 0.18, flatShading: true,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x1a2838, metalness: 0.8, roughness: 0.18,
    });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x101216, roughness: 0.9 });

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

  /**
   * 回到起跑线后方发车格：沿赛道反方向退 12/24/36/48 米，
   * 并左右错开到各自偏好车道，保证 AI 全部在玩家（t=0 起跑线）之后。
   */
  reset(index: number): void {
    // 发车格全部在玩家（t=0）后方，前后间距拉大；左右车道交替错开
    this.t = -(16 + index * 14) / this.track.length;
    this.lap = 0; // 尚未过起跑线，进度为负
    this.finished = false;
    this.body.collisionResponse = true;
    // 只改发车摆位，不改巡道选速/性格
    this.lane = [-3.6, 3.6, -1.8, 1.8][index % 4];
    this.phase = this.style.seed;
    this.speed = this.targetSpeed();
    this.syncMesh();
  }

  /** 每帧推进：按曲率选速 + 差异化超车/跟车 + 圈数递增 */
  update(dt: number, rivalsProgress: { progress: number; lane: number }[]): void {
    if (this.finished) return;

    const s = this.style;
    const p = this.preset;
    this.phase += dt * s.pace;

    const myProgress = this.progress;
    const ahead = rivalsProgress
      .map((other) => ({ ...other, gap: (other.progress - myProgress) * this.track.length }))
      .filter((other) => other.gap > 1 && other.gap < GAME_CONFIG.ai.avoidDistance);

    let wantLane = this.desiredLane();
    let target = this.targetSpeed();

    if (ahead.length > 0) {
      const nearestGap = Math.min(...ahead.map((other) => other.gap));
      const close = 1 - nearestGap / GAME_CONFIG.ai.avoidDistance;
      if (s.aggression >= 0.6) {
        wantLane = this.pickFreeLane(ahead);
      } else {
        target *= 1 - s.follow * close;
      }
    }

    const reaction = p.reaction;
    this.lane += (wantLane - this.lane) * Math.min(1, dt * 3 * reaction);
    this.speed += (target - this.speed) * Math.min(1, dt * s.response * reaction);

    this.t += (this.speed * dt) / this.track.length;
    // 过起跑线：t 从负跨到 0 时进入第 1 圈；每跨过 1 圈数+1
    if (this.t >= 0 && this.lap === 0) this.lap = 1;
    while (this.t >= 1) {
      this.t -= 1;
      this.lap += 1;
      if (this.lap > GAME_CONFIG.totalLaps) {
        this.lap = GAME_CONFIG.totalLaps;
        this.finished = true;
        // 完赛后只保留显示与名次：关闭碰撞响应，避免停在终点线挡住玩家冲线
        this.body.collisionResponse = false;
      }
    }
    this.syncMesh();
  }

  private syncMesh(): void {
    const { point, tangent } = this.track.getPointAt(this.t);
    const side = new THREE.Vector3().crossVectors(tangent, UP).normalize();
    const x = point.x + side.x * this.lane;
    const z = point.z + side.z * this.lane;
    const yaw = Math.atan2(-tangent.x, -tangent.z);

    this.mesh.position.set(x, GAME_CONFIG.vehicle.rideHeight, z);
    this.mesh.rotation.y = yaw;
    this.body.position.set(x, GAME_CONFIG.vehicle.rideHeight, z);
    this.body.quaternion.setFromEuler(0, yaw, 0);
    this.body.aabbNeedsUpdate = true;
  }

  /**
   * 全局进度：与玩家保持同一基准 —— (已完成圈数) + 当前圈弧长。
   * 玩家起跑 progress=0（lap=1,t=0），AI 起跑在起跑线后 progress<0（lap=0,t<0），
   * 首次过线 lap=1,t≈0 → progress≈0，与玩家对齐。
   * 旧写法 `lap + t` 会在 AI 首次过线时跳到 ≈1，凭空多算一圈，导致名次错乱。
   */
  get progress(): number {
    if (this.lap === 0) return this.t; // 尚未过线：负值
    return (this.lap - 1) + this.t;
  }
}

/** AI 车队：统一管理生成、更新、难度切换与进度收集 */
export class RivalField {
  readonly rivals: Rival[] = [];

  constructor(track: Track, scene: THREE.Scene, world: CANNON.World) {
    for (let i = 0; i < GAME_CONFIG.ai.count; i++) {
      const rival = new Rival(track, i, world);
      rival.reset(i);
      this.rivals.push(rival);
      scene.add(rival.mesh);
    }
  }

  /** 设置 AI 难度（主菜单切换时调用） */
  setDifficulty(difficulty: AiDifficulty): void {
    activeDifficulty = difficulty;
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
