import * as THREE from 'three';
import { GAME_CONFIG } from '../config/game';
import type { Track } from './Track';

const UP = new THREE.Vector3(0, 1, 0);

/** 加速带：横跨赛道一段路面，车经过时触发提速（视觉 + 判定都在此模块） */
interface BoostPad {
  t: number;
  mesh: THREE.Mesh;
  usedByPlayer: boolean;
}

/** 路障：赛道边缘/弯道外侧的实体障碍，碰到车产生反弹 */
interface Barrier {
  t: number;
  lane: number;
  position: THREE.Vector3;
  radius: number;
  mesh: THREE.Object3D;
}

/** 氮气道具：每圈随机位置掉落，拾取后获得一次氮气 */
interface Pickup {
  t: number;
  lane: number;
  position: THREE.Vector3;
  mesh: THREE.Group;
  taken: boolean;
  spin: number;
}

/**
 * 赛道互动道具系统：加速带（青色发光带）+ 路障（红白障碍）+ 氮气道具（旋转发光罐）。
 * 只负责视觉生成与玩家位置判定；驾驶/圈数/名次逻辑完全在 Vehicle/Game 里，互不干扰。
 * 图形学考点：沿样条矩阵变换摆放、程序化发光材质、旋转动画。
 */
export class TrackItems {
  readonly group = new THREE.Group();
  private readonly boostPads: BoostPad[] = [];
  private readonly barriers: Barrier[] = [];
  private readonly pickups: Pickup[] = [];
  /** 每圈最多一个道具，记录已为哪一圈生成过 */
  private spawnedForLap = new Set<number>();
  private time = 0;

  constructor(private readonly track: Track) {
    this.buildBoostPads();
    this.buildBarriers();
    this.buildGeometry();
  }

  /** 沿赛道均匀放 6 条加速带，避开起跑线附近 */
  private buildBoostPads(): void {
    const positions = [0.14, 0.28, 0.42, 0.56, 0.70, 0.84];
    for (const t of positions) {
      const { point, tangent } = this.track.getPointAt(t);
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(GAME_CONFIG.track.width - 1.2, 0.05, 3.2),
        new THREE.MeshStandardMaterial({
          color: 0x00e5ff, emissive: 0x00c8e0, emissiveIntensity: 1.1,
          roughness: 0.3, transparent: true, opacity: 0.92,
        }),
      );
      mesh.position.set(point.x, 0.06, point.z);
      mesh.rotation.y = Math.atan2(-tangent.x, -tangent.z);
      this.group.add(mesh);
      this.boostPads.push({ t, mesh, usedByPlayer: false });
      // 加速带上的箭头纹路，强化"加速"语义
      const arrowMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75 });
      for (let k = -1; k <= 1; k++) {
        const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.4, 3), arrowMat);
        arrow.rotation.x = -Math.PI / 2;
        arrow.position.set(k * 2.6, 0.1, 0);
        mesh.add(arrow);
      }
    }
  }

  /** 路障：用玩家提供的 barrierWall_NW.png 贴图，摆在弯道外侧 */
  private buildBarriers(): void {
    const positions = [0.18, 0.33, 0.47, 0.61, 0.76, 0.90];
    const texture = new THREE.TextureLoader().load('/models/barrierWall_NW.png');
    texture.colorSpace = THREE.SRGBColorSpace;
    const barrierMat = new THREE.MeshStandardMaterial({
      map: texture, transparent: true, alphaTest: 0.35,
      side: THREE.DoubleSide, roughness: 0.75, metalness: 0.05,
    });
    for (let i = 0; i < positions.length; i++) {
      const t = positions[i];
      const { point, tangent } = this.track.getPointAt(t);
      const side = new THREE.Vector3().crossVectors(tangent, UP).normalize();
      // 交替左右，避免全挤在一侧
      const lane = (i % 2 === 0 ? 1 : -1) * (GAME_CONFIG.track.width / 2 - 0.9);
      const pos = point.clone().addScaledVector(side, lane);
      pos.y = 0.6;
      // 图片是等距斜向路障条：用竖直平面贴图，正对赛道来车方向
      const panel = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.4), barrierMat);
      panel.rotation.y = Math.atan2(-tangent.x, -tangent.z) + Math.PI / 2;
      panel.castShadow = true;
      const group = new THREE.Group();
      group.add(panel);
      group.position.copy(pos);
      this.group.add(group);
      this.barriers.push({ t, lane, position: pos, radius: 1.9, mesh: group });
    }
  }

  /** 共享几何体：氮气罐（八面体 + 发光环） */
  private buildGeometry(): void {
    // 预留接口：未来可加更多共享几何体，当前道具在 spawnPickup 里即时创建
  }

  /** 每圈生成一个氮气道具（在赛道的随机位置，避开起跑线前后） */
  spawnPickupForLap(lap: number): void {
    if (this.spawnedForLap.has(lap)) return;
    this.spawnedForLap.add(lap);
    const { startT, endT } = GAME_CONFIG.pickup;
    // 确定性伪随机：同一圈位置固定，便于复现与答辩展示
    const r = Math.abs(Math.sin(lap * 91.7 + 13.3)) % 1;
    const t = startT + r * (endT - startT);
    const lane = (Math.abs(Math.sin(lap * 37.1)) - 0.5) * 5;
    const { point, tangent } = this.track.getPointAt(t);
    const side = new THREE.Vector3().crossVectors(tangent, UP).normalize();
    const pos = point.clone().addScaledVector(side, lane);
    pos.y = 1.1;

    const group = new THREE.Group();
    const core = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.65),
      new THREE.MeshStandardMaterial({
        color: 0x00e5ff, emissive: 0x00e5ff, emissiveIntensity: 1.4,
        metalness: 0.3, roughness: 0.2,
      }),
    );
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.95, 0.08, 8, 24),
      new THREE.MeshBasicMaterial({ color: 0xffd166 }),
    );
    ring.rotation.x = Math.PI / 2;
    group.add(core, ring);
    group.position.copy(pos);
    this.group.add(group);
    this.pickups.push({ t, lane, position: pos, mesh: group, taken: false, spin: Math.random() * 6 });
  }

  /**
   * 每帧检测玩家与道具的交互。
   * @returns 事件：'boost' 加速带 / 'barrier' 撞路障 / 'pickup' 拾取氮气
   */
  update(
    dt: number,
    playerPos: THREE.Vector3,
    playerT: number,
    playerVel?: THREE.Vector3,
  ): TrackItemEvent[] {
    this.time += dt;
    const events: TrackItemEvent[] = [];

    // 加速带：玩家进度跨过该 t 时触发（用弧长差判定，避免高速漏检）
    for (const pad of this.boostPads) {
      const diff = Math.abs(this.wrapDelta(playerT - pad.t));
      const meters = diff * this.track.length;
      if (!pad.usedByPlayer && meters < 2.5) {
        pad.usedByPlayer = true;
        events.push({ type: 'boost' });
      }
      // 离开后重新允许触发（下一圈可再用）
      if (meters > 8) pad.usedByPlayer = false;
    }

    // 路障：车在范围内且仍在朝路障靠近时才减速；不推动、不回正。
    // 玩家倒车（速度背离路障）时不再减速，可自行倒车/转向脱困。
    for (const b of this.barriers) {
      const dx = playerPos.x - b.position.x;
      const dz = playerPos.z - b.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist >= b.radius) continue;
      const approaching = playerVel
        ? (playerVel.x * -dx + playerVel.z * -dz) > 0
        : true;
      if (approaching) events.push({ type: 'barrier' });
    }

    // 氮气道具：拾取判定 + 旋转动画
    for (const p of this.pickups) {
      if (p.taken) continue;
      p.spin += dt * 2;
      p.mesh.rotation.y = p.spin;
      p.mesh.position.y = p.position.y + Math.sin(this.time * 3 + p.spin) * 0.18;
      const dx = playerPos.x - p.position.x;
      const dz = playerPos.z - p.position.z;
      if (Math.hypot(dx, dz) < GAME_CONFIG.pickup.radius) {
        p.taken = true;
        this.group.remove(p.mesh);
        events.push({ type: 'pickup' });
      }
    }

    return events;
  }

  /** 环抱回到 [-0.5, 0.5] 的进度差 */
  private wrapDelta(d: number): number {
    let x = d;
    while (x > 0.5) x -= 1;
    while (x < -0.5) x += 1;
    return x;
  }

  /** 重开比赛：清除所有道具与触发状态 */
  reset(): void {
    for (const p of this.pickups) this.group.remove(p.mesh);
    this.pickups.length = 0;
    this.spawnedForLap.clear();
    for (const pad of this.boostPads) pad.usedByPlayer = false;
  }
}

export type TrackItemEvent =
  | { type: 'boost' }
  | { type: 'barrier' }
  | { type: 'pickup' };
