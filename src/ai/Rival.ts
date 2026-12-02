import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { GAME_CONFIG } from '../config/game';
import type { Track } from '../track/Track';

const UP = new THREE.Vector3(0, 1, 0);

/**
 * AI 对手：沿赛道中心线巡航，不做物理刚体。
 * 设计借鉴 HexGL 的样条巡道与 LibreCorsa 的对手分级思路，
 * 但代码完全独立实现（两个参考项目均非可直接复制的许可）。
 * 图形学考点：样条曲线求值、朝向插值（切线 → 旋转）。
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
  private readonly skill: number; // 0~1 能力等级，决定基准速度
  lane: number; // 当前车道偏移（避让时平滑变化）
  private readonly baseLane: number; // 巡航车道
  private phase = 0; // 速度波动相位，让各车节奏不同

  constructor(
    private readonly track: Track,
    index: number,
    world: CANNON.World,
  ) {
    const cfg = GAME_CONFIG.ai;
    // 交错排布 Skill：第一辆最强，之后递减，形成档次
    this.skill = 1 - index * (0.75 / Math.max(1, cfg.count - 1));
    this.color = [0x00e5ff, 0xffd166, 0x06d6a0, 0xef476f, 0xb388ff][index % 5];
    this.name = `AI-${index + 1}`;
    this.baseLane = (index % 2 === 0 ? 1 : -1) * cfg.laneOffset;
    this.lane = this.baseLane;
    this.speed = this.targetSpeed(1);

    // 碰撞体：与玩家车同尺寸的运动学盒体，能挡住玩家但不受玩家撞击偏离路线
    this.body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      shape: new CANNON.Box(new CANNON.Vec3(0.95, 0.3, 1.8)),
    });
    world.addBody(this.body);

    this.buildMesh();
  }

  /** 按等级与圈数计算目标速度，叠加正弦波动 */
  private targetSpeed(lap: number): number {
    const cfg = GAME_CONFIG.ai;
    const base = cfg.baseSpeed * (1 - cfg.skillSpread + this.skill * cfg.skillSpread);
    const lapUp = (lap - 1) * cfg.lapSpeedUp;
    const jitter = Math.sin(this.phase) * cfg.speedJitter * (1 - this.skill * 0.5);
    return base + lapUp + jitter;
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

  /** 回到起跑线，排位在玩家前方，让玩家从后排发车、开局即可看到对手 */
  reset(index: number): void {
    this.t = 0.015 * (index + 1);
    this.lap = 1;
    this.finished = false;
    this.lane = this.baseLane;
    this.phase = index * 1.7;
    this.speed = this.targetSpeed(1);
    this.syncMesh();
  }

  /**
   * 每帧推进：沿样条前进 + 避让前车 + 圈数递增。
   * rivalsProgress 是其它车（含玩家）的全局进度，用于避让判断。
   */
  update(dt: number, rivalsProgress: { progress: number; lane: number }[]): void {
    if (this.finished) return;

    this.phase += dt * (1.2 + this.skill);
    const target = this.targetSpeed(this.lap);
    this.speed += (target - this.speed) * Math.min(1, dt * 2);

    // 简单避让：前方近距离有车则平滑挪到另一侧车道
    const myProgress = (this.lap - 1) + this.t;
    let wantLane = this.baseLane;
    for (const other of rivalsProgress) {
      const gap = other.progress - myProgress;
      if (gap > 0 && gap * this.track.length < GAME_CONFIG.ai.avoidDistance) {
        wantLane = other.lane >= 0 ? -GAME_CONFIG.ai.laneOffset : GAME_CONFIG.ai.laneOffset;
        break;
      }
    }
    this.lane += (wantLane - this.lane) * Math.min(1, dt * 3);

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
