import * as THREE from 'three';
import { GAME_CONFIG } from '../config/game';
import type { Track } from './Track';

const UP = new THREE.Vector3(0, 1, 0);

/** 加速带：横跨赛道一段路面，车经过时触发提速（视觉 + 判定都在此模块） */
interface BoostPad {
  t: number;
  mesh: THREE.Mesh;
  arrowMat: THREE.MeshBasicMaterial;
  flowStrip: THREE.Mesh;
  flash: number;
  usedByPlayer: boolean;
}

/** 氮气道具：每圈随机位置掉落，拾取后获得一次氮气 */
interface Pickup {
  t: number;
  lane: number;
  position: THREE.Vector3;
  mesh: THREE.Group;
  core: THREE.Mesh;
  ring: THREE.Mesh;
  halo: THREE.Mesh;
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
  private readonly boostGroup = new THREE.Group();
  private readonly boostPads: BoostPad[] = [];
  private readonly pickups: Pickup[] = [];
  /** 每圈最多一个道具，记录已为哪一圈生成过 */
  private spawnedForLap = new Set<number>();
  private time = 0;

  constructor(private readonly track: Track) {
    this.group.add(this.boostGroup);
    this.buildBoostPads();
    this.buildGeometry();
  }

  /** 按当前地图主题重建加速带（视觉位置与触发判定共用同一组 t） */
  rebuildBoostPads(): void {
    this.buildBoostPads();
  }

  /** 沿赛道按主题 boostT 放置加速带，避开起跑线附近 */
  private buildBoostPads(): void {
    for (const child of [...this.boostGroup.children]) {
      this.boostGroup.remove(child);
      child.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) material.dispose();
      });
    }
    this.boostPads.length = 0;

    const positions = this.track.theme.boostT.length
      ? this.track.theme.boostT
      : [0.14, 0.42, 0.70];
    const roadWidth = this.track.width;
    for (const t of positions) {
      const { point, tangent } = this.track.getPointAt(t);
      // 用 toneMapped:false 的自发光带，避免 ACES 把青色压成灰蓝补丁
      const padMat = new THREE.MeshBasicMaterial({
        color: 0x18f0ff, transparent: true, opacity: 0.55, toneMapped: false,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(roadWidth - 1.2, 0.04, 3.2),
        padMat,
      );
      mesh.position.set(point.x, 0.07, point.z);
      mesh.rotation.y = Math.atan2(-tangent.x, -tangent.z);
      this.boostGroup.add(mesh);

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

      // 沿 +Z 往复的流向光片：指示加速方向，触发瞬间由 flash 提亮
      const flowStrip = new THREE.Mesh(
        new THREE.PlaneGeometry(roadWidth - 2.4, 0.45),
        new THREE.MeshBasicMaterial({
          color: 0xd8ffff, transparent: true, opacity: 0.2, toneMapped: false,
          blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
        }),
      );
      flowStrip.rotation.x = -Math.PI / 2;
      flowStrip.position.y = 0.055;
      mesh.add(flowStrip);

      this.boostPads.push({ t, mesh, arrowMat, flowStrip, flash: 0, usedByPlayer: false });
    }
  }

  /** 共享几何体：氮气罐（八面体 + 发光环） */
  private buildGeometry(): void {
    // 预留接口：未来可加更多共享几何体，当前道具在 spawnPickup 里即时创建
  }

  /** 每圈生成多个氮气道具：分段均分 + 抖动，车道左右随机，避开起跑线前后 */
  spawnPickupForLap(lap: number): void {
    if (this.spawnedForLap.has(lap)) return;
    this.spawnedForLap.add(lap);
    const { startT, endT, perLap } = GAME_CONFIG.pickup;
    const span = endT - startT;

    for (let i = 0; i < perLap; i++) {
      // 三段均分，段内留 15% 边距再抖动，三个罐不会挤到一起
      const segStart = startT + (span * i) / perLap;
      const segEnd = startT + (span * (i + 1)) / perLap;
      const segLen = segEnd - segStart;
      const tr = Math.abs(Math.sin(lap * 91.7 + i * 37.3 + 13.3)) % 1;
      const t = segStart + (0.15 + tr * 0.7) * segLen;
      const lane = (Math.abs(Math.sin(lap * 37.1 + i * 19.7)) - 0.5) * 8; // [-4, 4]

      const { point, tangent } = this.track.getPointAt(t);
      const side = new THREE.Vector3().crossVectors(tangent, UP).normalize();
      const pos = point.clone().addScaledVector(side, lane);
      pos.y = 1.1;

      const group = new THREE.Group();
      const core = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.65),
        new THREE.MeshStandardMaterial({
          color: 0xff3a20, emissive: 0xff2a12, emissiveIntensity: 1.8,
          metalness: 0.3, roughness: 0.2,
        }),
      );
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.95, 0.08, 8, 24),
        new THREE.MeshBasicMaterial({ color: 0xffc21a, toneMapped: false }),
      );
      ring.rotation.x = Math.PI / 2;
      // 外圈脉动光环：拾取点更醒目，仍保持低模轻量
      const halo = new THREE.Mesh(
        new THREE.TorusGeometry(1.25, 0.04, 8, 24),
        new THREE.MeshBasicMaterial({
          color: 0x6ff5ff, transparent: true, opacity: 0.45, toneMapped: false,
          blending: THREE.AdditiveBlending, depthWrite: false,
        }),
      );
      halo.rotation.x = Math.PI / 2;
      group.add(core, ring, halo);
      group.position.copy(pos);
      this.group.add(group);
      this.pickups.push({
        t, lane, position: pos, mesh: group, core, ring, halo,
        taken: false, spin: Math.random() * 6,
      });
    }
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
      pad.flash = Math.max(0, pad.flash - dt * 1.8);

      // 呼吸脉冲 + 往复流光；触发瞬间由 flash 拉亮，0.25s 内淡出
      const breath = Math.sin(this.time * 4 + pad.t * 30);
      const padMat = pad.mesh.material as THREE.MeshBasicMaterial;
      const flowMat = pad.flowStrip.material as THREE.MeshBasicMaterial;
      padMat.opacity = THREE.MathUtils.clamp(0.48 + breath * 0.10 + pad.flash * 0.4, 0, 0.95);
      pad.arrowMat.opacity = THREE.MathUtils.clamp(0.82 + breath * 0.12 + pad.flash * 0.12, 0, 1);
      flowMat.opacity = 0.18 + pad.flash * 0.5;
      pad.flowStrip.position.z = (((this.time * 0.55 + pad.t * 3) % 1) - 0.5) * 3.2;

      if (!pad.usedByPlayer && meters < 2.5) {
        pad.usedByPlayer = true;
        pad.flash = 0.45;
        events.push({ type: 'boost', position: pad.mesh.position.clone() });
      }
      // 离开后重新允许触发（下一圈可再用）
      if (meters > 8) pad.usedByPlayer = false;
    }

    // 氮气道具：拾取判定 + 旋转动画 + 自发光脉动
    for (const p of this.pickups) {
      if (p.taken) continue;
      p.spin += dt * 2;
      const pulse = Math.sin(this.time * 5 + p.spin);
      p.mesh.rotation.y = p.spin;
      p.mesh.position.y = p.position.y + Math.sin(this.time * 3 + p.spin) * 0.18;
      p.mesh.scale.setScalar(1 + pulse * 0.04);
      (p.core.material as THREE.MeshStandardMaterial).emissiveIntensity = 1.8 + pulse * 0.25;
      p.ring.scale.setScalar(1 + pulse * 0.08);
      p.halo.scale.setScalar(1 + pulse * 0.09);
      (p.halo.material as THREE.MeshBasicMaterial).opacity = 0.35 + (pulse + 1) * 0.12;

      const dx = playerPos.x - p.position.x;
      const dz = playerPos.z - p.position.z;
      if (Math.hypot(dx, dz) < GAME_CONFIG.pickup.radius) {
        p.taken = true;
        this.group.remove(p.mesh);
        events.push({ type: 'pickup', position: p.position.clone() });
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
    for (const pad of this.boostPads) {
      pad.usedByPlayer = false;
      pad.flash = 0;
    }
  }
}

export type TrackItemEvent =
  | { type: 'boost'; position: THREE.Vector3 }
  | { type: 'pickup'; position: THREE.Vector3 };
