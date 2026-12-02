import * as THREE from 'three';
import { GAME_CONFIG } from '../config/game';
import { AssetLoader, type ModelName } from '../core/AssetLoader';
import type { Track } from './Track';

const UP = new THREE.Vector3(0, 1, 0);

/**
 * 场景搭建：用 Kenney Racing Kit (CC0) 的低模素材替换原来的霓虹几何体。
 * 布局参照素材包 Sample.png：深色地面 + 沥青赛道 + 红白路缘 +
 * 弯道护栏 + 路边树/灯/看台/帐篷/广告牌 + 外圈远景。
 *
 * 只负责「视觉」，赛道曲线、检查点坐标、物理边界、圈数名次逻辑全部沿用 Track。
 *
 * 图形学考点：实例化渲染（InstancedMesh 铺草与护栏）、矩阵变换沿样条摆放、
 * 确定性伪随机（可复现的装饰分布）。
 */
export class Scenery {
  readonly group = new THREE.Group();
  private readonly track: Track;

  constructor(track: Track) {
    this.track = track;
    this.buildGround();
    this.buildRoadSurface();
    this.buildCurbs();
    this.buildBarriers();
    this.buildRoadside();
    this.buildDistant();
  }

  /** 赛道半宽 + 路面模型缩放参考（Kenney 路面原始宽 1 单位 → 缩放到赛道宽 14m） */
  private get halfWidth(): number {
    return GAME_CONFIG.track.width / 2;
  }

  /** 确定性伪随机：同一 seed 永远得到同一摆放，避免每次刷新场景变化 */
  private random(seed: number): number {
    const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  }

  /** 地面：深色草地实例铺满赛道周边，对应 Sample.png 的深色地台 */
  private buildGround(): void {
    const { geometry, material } = AssetLoader.instanced('grass');
    // 深色化草地材质，配合夜色而不是鲜绿
    const mat = (material as THREE.Material).clone();
    if ('color' in mat && mat.color instanceof THREE.Color) {
      mat.color = new THREE.Color(0x1b2b2f);
    }

    const tiles = 34;
    const tileSize = 22;
    const mesh = new THREE.InstancedMesh(geometry, mat, tiles * tiles);
    const dummy = new THREE.Object3D();
    let i = 0;
    for (let gx = 0; gx < tiles; gx++) {
      for (let gz = 0; gz < tiles; gz++) {
        dummy.position.set(
          (gx - tiles / 2) * tileSize,
          -0.02,
          (gz - tiles / 2) * tileSize,
        );
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(tileSize, 1, tileSize);
        dummy.updateMatrix();
        mesh.setMatrixAt(i++, dummy.matrix);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.receiveShadow = true;
    // 草地只是背景，不参与射线/碰撞
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  /**
   * 路面：沿样条每 2.4m 铺一块 roadStraight。
   * 原始模型 1×1 单位，缩放 x 到赛道宽、z 到 2.6m（略重叠避免缝隙）。
   */
  private buildRoadSurface(): void {
    const { geometry, material } = AssetLoader.instanced('roadStraight');
    const mat = (material as THREE.Material).clone();
    const count = Math.ceil(this.track.length / 2.4);
    const mesh = new THREE.InstancedMesh(geometry, mat, count);
    const dummy = new THREE.Object3D();

    for (let i = 0; i < count; i++) {
      const t = i / count;
      const { point, tangent } = this.track.getPointAt(t);
      const yaw = Math.atan2(-tangent.x, -tangent.z);
      dummy.position.set(point.x, 0.01, point.z);
      dummy.rotation.set(0, yaw, 0);
      // 模型原始 1 单位宽 × 1 单位长：X→赛道宽，Z→沿路长度
      dummy.scale.set(GAME_CONFIG.track.width, 1, 2.7);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  /** 红白路缘：两侧交替摆 barrierRed / barrierWhite，对应 Sample.png 的红白边缘 */
  private buildCurbs(): void {
    const curbLength = 1.6; // 每块路缘沿路长度（米）
    const count = Math.ceil(this.track.length / curbLength);

    for (const sideSign of [-1, 1]) {
      for (let i = 0; i < count; i++) {
        const t = (i + 0.5) / count;
        const { point, tangent } = this.track.getPointAt(t);
        const side = new THREE.Vector3().crossVectors(tangent, UP).normalize();
        const name: ModelName = i % 2 === 0 ? 'barrierRed' : 'barrierWhite';

        const curb = AssetLoader.get(name);
        const offset = sideSign * (this.halfWidth + 0.35);
        curb.position.set(
          point.x + side.x * offset,
          0.02,
          point.z + side.z * offset,
        );
        curb.rotation.y = Math.atan2(-tangent.x, -tangent.z);
        // 原始 0.25×0.12 单位，拉伸到 0.7m 宽 × 1.6m 长
        const size = AssetLoader.size(name);
        curb.scale.set(0.7 / size.x, 0.55 / size.y, curbLength / size.z);
        this.group.add(curb);
      }
    }
  }

  /**
   * 护栏：弯道曲率大的地方外侧放 barrierWall，直道偶尔放 rail，
   * 借鉴 Sample.png 在弯角外侧布置红白护栏的做法。
   */
  private buildBarriers(): void {
    const step = 4.2; // 米
    const count = Math.floor(this.track.length / step);
    const tanAhead = new THREE.Vector3();
    const tanHere = new THREE.Vector3();

    for (let i = 0; i < count; i++) {
      const t = i / count;
      const here = this.track.getPointAt(t);
      const ahead = this.track.getPointAt((t + 1 / count) % 1);
      tanHere.copy(here.tangent);
      tanAhead.copy(ahead.tangent);
      // 切线夹角近似弯道曲率：夹角大 = 急弯
      const turn = Math.acos(THREE.MathUtils.clamp(tanHere.dot(tanAhead), -1, 1));

      // 只在约一半的位置放护栏，避免过密；急弯优先外侧
      if (this.random(i + 7) < 0.42) continue;
      const sideSign = tanHere.x * tanAhead.z - tanHere.z * tanAhead.x > 0 ? 1 : -1;
      // 左转放外侧（右），右转放外侧（左）——这里取弯道外沿
      const outer = turn > 0.02 ? -sideSign : (this.random(i + 3) > 0.5 ? 1 : -1);
      const side = new THREE.Vector3().crossVectors(tanHere, UP).normalize();
      const offset = outer * (this.halfWidth + 1.6);

      const name: ModelName = turn > 0.02 ? 'barrierWall' : 'rail';
      const barrier = AssetLoader.get(name);
      barrier.position.set(
        here.point.x + side.x * offset,
        0.02,
        here.point.z + side.z * offset,
      );
      barrier.rotation.y = Math.atan2(-tanHere.x, -tanHere.z);
      const size = AssetLoader.size(name);
      // barrierWall 原始 1 单位长 → 3m；rail 原始 1 单位长 → 3m
      barrier.scale.set(3 / size.x, 1, 3 / size.z);
      this.group.add(barrier);
    }
  }

  /** 路边装饰：树、路灯、看台、帐篷、广告牌、旗塔，沿赛道外侧间隔摆放 */
  private buildRoadside(): void {
    const step = 11; // 米
    const count = Math.floor(this.track.length / step);

    for (let i = 0; i < count; i++) {
      const t = i / count;
      const { point, tangent } = this.track.getPointAt(t);
      const side = new THREE.Vector3().crossVectors(tangent, UP).normalize();
      const yaw = Math.atan2(-tangent.x, -tangent.z);
      const r = this.random(i + 101);

      // 大部分位置放树（Sample.png 里树很多），左右交替
      if (r < 0.55) {
        const name: ModelName = this.random(i + 55) > 0.5 ? 'treeLarge' : 'treeSmall';
        const tree = AssetLoader.get(name);
        const sign = this.random(i + 9) > 0.5 ? 1 : -1;
        const offset = sign * (this.halfWidth + 4 + this.random(i + 21) * 5);
        tree.position.set(point.x + side.x * offset, 0, point.z + side.z * offset);
        tree.rotation.y = this.random(i + 33) * Math.PI * 2;
        const targetHeight = name === 'treeLarge' ? 7 : 4.5;
        tree.scale.setScalar(targetHeight / AssetLoader.size(name).y);
        this.group.add(tree);
        continue;
      }

      // 路灯穿插在树之间
      if (r < 0.68) {
        const lamp = AssetLoader.get('lightPostModern');
        const sign = this.random(i + 41) > 0.5 ? 1 : -1;
        const offset = sign * (this.halfWidth + 2.2);
        lamp.position.set(point.x + side.x * offset, 0, point.z + side.z * offset);
        lamp.rotation.y = yaw;
        lamp.scale.setScalar(6 / AssetLoader.size('lightPostModern').y);
        this.group.add(lamp);
        continue;
      }

      // 中频：广告牌 / 帐篷 / 看台，放在离赛道稍远处
      if (r < 0.8) {
        const roll = this.random(i + 77);
        let name: ModelName;
        let targetHeight: number;
        if (roll < 0.4) {
          name = 'billboard';
          targetHeight = 4;
        } else if (roll < 0.75) {
          name = 'tent';
          targetHeight = 5;
        } else {
          name = 'grandStand';
          targetHeight = 6;
        }
        const prop = AssetLoader.get(name);
        const sign = this.random(i + 63) > 0.5 ? 1 : -1;
        const offset = sign * (this.halfWidth + 9 + this.random(i + 88) * 6);
        prop.position.set(point.x + side.x * offset, 0, point.z + side.z * offset);
        // 看台/帐篷面向赛道：模型正面朝 -Z，旋转到指向中心线
        prop.rotation.y = yaw + (sign > 0 ? Math.PI : 0);
        prop.scale.setScalar(targetHeight / AssetLoader.size(name).y);
        this.group.add(prop);
      }
    }
  }

  /** 远景：外圈看台、塔旗、维修站、雷达，营造 Sample.png 的赛场氛围 */
  private buildDistant(): void {
    const far = this.halfWidth + 26;
    const anchors: {
      name: ModelName;
      t: number;
      side: number;
      height: number;
      faceTrack: boolean;
    }[] = [
      { name: 'grandStandCovered', t: 0.12, side: 1, height: 9, faceTrack: true },
      { name: 'grandStandCovered', t: 0.55, side: -1, height: 9, faceTrack: true },
      { name: 'grandStand', t: 0.78, side: 1, height: 8, faceTrack: true },
      { name: 'pitsGarage', t: 0.02, side: -1, height: 7, faceTrack: true },
      { name: 'pitsOffice', t: 0.05, side: -1, height: 7, faceTrack: true },
      { name: 'bannerTowerRed', t: 0.2, side: 1, height: 11, faceTrack: false },
      { name: 'bannerTowerGreen', t: 0.62, side: -1, height: 11, faceTrack: false },
      { name: 'radarEquipment', t: 0.4, side: 1, height: 8, faceTrack: false },
    ];

    for (const anchor of anchors) {
      const { point, tangent } = this.track.getPointAt(anchor.t);
      const side = new THREE.Vector3().crossVectors(tangent, UP).normalize();
      const yaw = Math.atan2(-tangent.x, -tangent.z);
      const prop = AssetLoader.get(anchor.name);
      prop.position.set(
        point.x + side.x * far * anchor.side,
        0,
        point.z + side.z * far * anchor.side,
      );
      prop.rotation.y = yaw + (anchor.faceTrack && anchor.side > 0 ? Math.PI : 0);
      prop.scale.setScalar(anchor.height / AssetLoader.size(anchor.name).y);
      this.group.add(prop);
    }
  }
}
