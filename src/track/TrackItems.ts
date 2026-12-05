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
 * 赛道互动道具系统：加速带（青色发光带）+ 氮气道具（旋转发光罐）。
 * 只负责视觉生成与玩家位置判定；驾驶/圈数/名次逻辑完全在 Vehicle/Game 里，互不干扰。
 * 图形学考点：沿样条矩阵变换摆放、程序化发光材质、旋转动画。
 */
export class TrackItems {
  readonly group = new THREE.Group();
  private readonly boostPads: BoostPad[] = [];
  private readonly pickups: Pickup[] = [];
  /** 每圈最多一个道具，记录已为哪一圈生成过 */
  private spawnedForLap = new Set<number>();
  private time = 0;

  constructor(private readonly track: Track) {
    this.buildBoostPads();
    this.buildGeometry();
  }

  /** 沿赛道均匀放 6 条加速带，避开起跑线附近 */
  private buildBoostPads(): void {
    const positions = [0.14, 0.28, 0.42, 0.56, 0.70, 0.84];
    for (const t of positions) {
      const { point, tangent } = this.track.getPointAt(t);
      // 用 toneMapped:false 的自发光带，避免 ACES 把青色压成灰蓝补丁
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(GAME_CONFIG.track.width - 1.2, 0.04, 3.2),
        new THREE.MeshBasicMaterial({
          color: 0x18f0ff, transparent: true, opacity: 0.55, toneMapped: false,
          depthWrite: false,
        }),
      );
      mesh.position.set(point.x, 0.07, point.z);
      mesh.rotation.y = Math.atan2(-tangent.x, -tangent.z);
      this.group.add(mesh);
      this.boostPads.push({ t, mesh, usedByPlayer: false });
      // 三道亮白 V 形加速箭头（toneMapped:false 保持醒目，不随光照变暗）
      const arrowMat = new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0.95, toneMapped: false, depthWrite: false,
      });
      for (let k = -1; k <= 1; k++) {
        const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.65, 1.5, 3), arrowMat);
        arrow.rotation.x = -Math.PI / 2; // 锥尖朝 +Z = 赛道前进方向
        arrow.position.set(k * 2.6, 0.1, 0);
        mesh.add(arrow);
      }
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
        color: 0xff3a20, emissive: 0xff2a12, emissiveIntensity: 1.4,
        metalness: 0.3, roughness: 0.2,
      }),
    );
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.95, 0.08, 8, 24),
      new THREE.MeshBasicMaterial({ color: 0xffc21a }),
    );
    ring.rotation.x = Math.PI / 2;
    group.add(core, ring);
    group.position.copy(pos);
    this.group.add(group);
    this.pickups.push({ t, lane, position: pos, mesh: group, taken: false, spin: Math.random() * 6 });
  }

  /**
   * 每帧检测玩家与道具的交互。
   * @returns 事件：'boost' 加速带 / 'pickup' 拾取氮气
   */
  update(
    dt: number,
    playerPos: THREE.Vector3,
    playerT: number,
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
  | { type: 'pickup' };
