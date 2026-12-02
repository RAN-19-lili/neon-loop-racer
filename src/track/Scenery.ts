import * as THREE from 'three';
import vertexShader from '../shaders/ground.vert.glsl?raw';
import fragmentShader from '../shaders/ground.frag.glsl?raw';
import { GAME_CONFIG } from '../config/game';
import { AssetLoader, type ModelName } from '../core/AssetLoader';
import type { Track } from './Track';

const UP = new THREE.Vector3(0, 1, 0);

/**
 * 场景搭建：用 Kenney Racing Kit (CC0) 低模素材，按素材包 Sample.png 的
 * 等距场景图布局重建。Sample.png 的关键不是"随机撒模型"，而是功能分区：
 *   - 深墨绿点阵地台（不是草地）
 *   - 深灰沥青赛道 + 白绿边线，弯道外侧红白路缘 + 米黄沙地缓冲
 *   - 内场（赛道围合的中心）：连成片的白墙红顶维修站 + 红绿帐篷成组 + 弧形大看台
 *   - 外圈：成排直看台、树、灯柱、横幅塔、旗帜、广告牌
 *   - 起跑线用 roadStart
 *
 * 本类只负责「视觉」。赛道曲线、检查点坐标、物理边界、圈数名次、AI 巡道
 * 全部沿用 Track / Game / Rival，一行逻辑都没动。
 *
 * 图形学考点：实例化渲染（路面/路缘/点阵地台）、沿样条矩阵变换摆放、
 * 片元程序化点阵纹理（ground shader）、确定性伪随机（可复现分布）。
 */
export class Scenery {
  readonly group = new THREE.Group();
  private readonly track: Track;
  private readonly center = new THREE.Vector3(); // 赛道围合中心（内场锚点）
  private groundUniforms = {
    // ShaderMaterial 不走光照、直接输出线性色，再经 ACES tone mapping 会明显压暗，
    // 因此这里取值要比目标视觉色亮不少，才能呈现 Sample.png 的深墨绿地台。
    uBaseColor: { value: new THREE.Color(0x3f5c5c) },
    uDotColor: { value: new THREE.Color(0x6f9a94) },
    uSpacing: { value: 2.6 },
    uDotRadius: { value: 0.16 },
  };

  constructor(track: Track) {
    this.track = track;
    this.computeCenter();
    this.buildGround();
    this.buildRoadSurface();
    this.buildSandRunoff();
    this.buildCurbs();
    this.buildStartLine();
    this.buildInnerComplex(); // 内场：维修站 + 帐篷 + 弧形看台
    this.buildOuterStands(); // 外圈：成排直看台
    this.buildRoadside(); // 树 + 灯柱 + 广告 + 旗帜
    this.buildTunnel(); // 隧道拱门
  }

  private get halfWidth(): number {
    return GAME_CONFIG.track.width / 2;
  }

  /** 赛道采样点的几何中心，作为内场布局的锚点 */
  private computeCenter(): void {
    const c = new THREE.Vector3();
    for (const s of this.track.samples) c.add(s.point);
    this.center.copy(c.multiplyScalar(1 / this.track.samples.length));
  }

  /** 确定性伪随机：同一 seed 永远得到同一摆放 */
  private random(seed: number): number {
    const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  }

  /**
   * 统一摆放器：沿样条 t 处、相对中心线横向偏移 offset 米放一个模型。
   * offset 用「相对赛道中心」的绝对方向：正=朝赛道外侧，负=朝内场。
   * height 是目标高度（米），等比缩放到该高度。
   * faceTrack=true 时让模型正面朝向赛道中心线。
   */
  private place(
    name: ModelName,
    t: number,
    offset: number,
    height: number,
    opts: { faceTrack?: boolean; yawExtra?: number; y?: number } = {},
  ): THREE.Group {
    const { point, tangent } = this.track.getPointAt(t);
    const side = new THREE.Vector3().crossVectors(tangent, UP).normalize();
    // 判断 side 正方向是指向中心还是背离中心
    const toCenter = this.center.clone().sub(point).setY(0).normalize();
    const sign = side.dot(toCenter) > 0 ? -1 : 1; // 让 offset>0 始终朝外
    const actualSide = side.multiplyScalar(sign);

    const obj = AssetLoader.get(name);
    obj.position.set(
      point.x + actualSide.x * offset,
      opts.y ?? 0,
      point.z + actualSide.z * offset,
    );
    // 沿赛道朝向；正对赛道则再转 180°
    const yaw = Math.atan2(-tangent.x, -tangent.z);
    obj.rotation.y = yaw + (opts.faceTrack ? Math.PI : 0) + (opts.yawExtra ?? 0);
    const size = AssetLoader.size(name);
    const s = height / size.y;
    obj.scale.setScalar(s);
    this.group.add(obj);
    return obj;
  }

  /** 在世界坐标 (x,z) 直接放一个模型，指定高度与朝向 */
  private placeAt(
    name: ModelName,
    x: number,
    z: number,
    height: number,
    yaw: number,
    y = 0,
  ): THREE.Group {
    const obj = AssetLoader.get(name);
    obj.position.set(x, y, z);
    obj.rotation.y = yaw;
    const s = height / AssetLoader.size(name).y;
    obj.scale.setScalar(s);
    this.group.add(obj);
    return obj;
  }

  /**
   * 地面：深墨绿底 + 细点阵，对应 Sample.png。用自写 ShaderMaterial 画程序化点阵，
   * 不再用 grass 草地实例。这是 Q1「片元程序化纹理 + smoothstep 抗锯齿」考点。
   */
  private buildGround(): void {
    const geometry = new THREE.PlaneGeometry(900, 900);
    geometry.rotateX(-Math.PI / 2); // 平面躺到 xz
    const material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: this.groundUniforms,
    });
    const ground = new THREE.Mesh(geometry, material);
    ground.position.y = -0.08;
    ground.receiveShadow = true;
    this.group.add(ground);
  }

  /**
   * 路面：沿样条每 2.4m 铺一块 roadStraight，X→赛道宽、Z→沿路长度。
   * 深灰沥青 + 白绿边线正是 Kenney roadStraight 的贴图。
   */
  private buildRoadSurface(): void {
    const { geometry, material } = AssetLoader.instanced('roadStraight');
    // roadStraight 带 3 种材质（草边/灰边/深灰路面），必须整组传入才能正确分色
    const count = Math.ceil(this.track.length / 2.4);
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    const dummy = new THREE.Object3D();

    for (let i = 0; i < count; i++) {
      const t = i / count;
      const { point, tangent } = this.track.getPointAt(t);
      const yaw = Math.atan2(-tangent.x, -tangent.z);
      dummy.position.set(point.x, 0.01, point.z);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(GAME_CONFIG.track.width, 1, 2.7);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  /** 弯道外侧米黄沙地缓冲：Sample.png 弯角处那块米黄色地块 */
  private buildSandRunoff(): void {
    const step = 6;
    const count = Math.floor(this.track.length / step);
    for (let i = 0; i < count; i++) {
      const t = i / count;
      const here = this.track.getPointAt(t);
      const ahead = this.track.getPointAt((t + 1 / count) % 1);
      const turn = Math.acos(
        THREE.MathUtils.clamp(here.tangent.dot(ahead.tangent), -1, 1),
      );
      if (turn < 0.035) continue; // 只在明显弯道放沙地
      const side = new THREE.Vector3().crossVectors(here.tangent, UP).normalize();
      const toCenter = this.center.clone().sub(here.point).setY(0).normalize();
      const sign = side.dot(toCenter) > 0 ? -1 : 1;
      const outward = side.multiplyScalar(sign);
      const sand = AssetLoader.get('roadCornerLargeSandInner');
      sand.position.set(
        here.point.x + outward.x * (this.halfWidth + 2.6),
        0.015,
        here.point.z + outward.z * (this.halfWidth + 2.6),
      );
      sand.rotation.y = Math.atan2(-here.tangent.x, -here.tangent.z);
      // 模型原始 1×1，铺成 7m 宽 × 7m 长
      const size = AssetLoader.size('roadCornerLargeSandInner');
      sand.scale.set(7 / size.x, 1, 7 / size.z);
      this.group.add(sand);
    }
  }

  /**
   * 红白路缘：两侧交替摆 barrierRed / barrierWhite，紧贴沥青边缘。
   * 2400m 赛道需要约 3000 个路缘块，逐个 Group 会严重掉帧，
   * 因此改用 InstancedMesh 批量渲染（图形学考点：实例化渲染）。
   */
  private buildCurbs(): void {
    const curbLength = 1.6;
    const count = Math.ceil(this.track.length / curbLength);
    const total = count * 2;

    // 红白各一个 InstancedMesh；先统计各自数量
    const redTemplate = AssetLoader.instanced('barrierRed');
    const whiteTemplate = AssetLoader.instanced('barrierWhite');
    // 每个 side 独立按 i 奇偶交替，奇数 count 时红色比白色多一个
    const redCount = 2 * Math.ceil(count / 2);
    const whiteCount = 2 * Math.floor(count / 2);
    const redMesh = new THREE.InstancedMesh(
      redTemplate.geometry, redTemplate.material, redCount,
    );
    const whiteMesh = new THREE.InstancedMesh(
      whiteTemplate.geometry, whiteTemplate.material, whiteCount,
    );
    const dummy = new THREE.Object3D();
    let ri = 0;
    let wi = 0;

    for (let sideIndex = 0; sideIndex < 2; sideIndex++) {
      const sideSign = sideIndex === 0 ? -1 : 1;
      for (let i = 0; i < count; i++) {
        const t = (i + 0.5) / count;
        const { point, tangent } = this.track.getPointAt(t);
        const side = new THREE.Vector3().crossVectors(tangent, UP).normalize();
        const offset = sideSign * (this.halfWidth + 0.35);
        dummy.position.set(
          point.x + side.x * offset,
          0.02,
          point.z + side.z * offset,
        );
        dummy.rotation.set(0, Math.atan2(-tangent.x, -tangent.z), 0);
        // 实例化几何体保留模型原始尺寸，需按原始 size 归一到目标世界尺寸
        const isRed = i % 2 === 0;
        const tpl = isRed ? redTemplate : whiteTemplate;
        dummy.scale.set(0.7 / tpl.size.x, 0.55 / tpl.size.y, curbLength / tpl.size.z);
        dummy.updateMatrix();
        if (isRed) redMesh.setMatrixAt(ri++, dummy.matrix);
        else whiteMesh.setMatrixAt(wi++, dummy.matrix);
      }
    }
    redMesh.count = ri;
    whiteMesh.count = wi;
    redMesh.instanceMatrix.needsUpdate = true;
    whiteMesh.instanceMatrix.needsUpdate = true;
    redMesh.frustumCulled = false;
    whiteMesh.frustumCulled = false;
    this.group.add(redMesh, whiteMesh);
  }

  /** 起跑线：roadStart 黑白格 + 醒目的霓虹门架，作为「过起点计圈」的视觉锚点 */
  private buildStartLine(): void {
    const { point, tangent } = this.track.getPointAt(0);
    const yaw = Math.atan2(-tangent.x, -tangent.z);
    const start = AssetLoader.get('roadStart');
    start.position.set(point.x, 0.03, point.z);
    start.rotation.y = yaw;
    const size = AssetLoader.size('roadStart');
    start.scale.set(GAME_CONFIG.track.width / size.x, 1, 6 / size.z);
    this.group.add(start);

    // 起点霓虹门架：两根发光立柱 + 顶部横幅，深蓝夜色里一眼可辨
    const gate = new THREE.Group();
    gate.position.set(point.x, 0, point.z);
    gate.rotation.y = yaw;
    const neonMat = new THREE.MeshStandardMaterial({
      color: 0x00e5ff,
      emissive: 0x00e5ff,
      emissiveIntensity: 2.2,
      roughness: 0.3,
      metalness: 0.2,
    });
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xffd166,
      emissive: 0xffb429,
      emissiveIntensity: 1.8,
      roughness: 0.4,
    });
    const halfW = GAME_CONFIG.track.width / 2 + 0.8;
    const poleH = 7.5;
    for (const side of [-1, 1]) {
      const pole = new THREE.Mesh(new THREE.BoxGeometry(0.5, poleH, 0.5), neonMat);
      pole.position.set(side * halfW, poleH / 2, 0);
      gate.add(pole);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(halfW * 2 + 0.5, 0.9, 0.6), goldMat);
    beam.position.y = poleH;
    gate.add(beam);
    // 横幅下方的发光地面带，强化"门"的存在感
    const strip = new THREE.Mesh(
      new THREE.BoxGeometry(GAME_CONFIG.track.width, 0.04, 0.6),
      neonMat,
    );
    strip.position.y = 0.05;
    gate.add(strip);
    this.group.add(gate);
  }

  /**
   * 内场建筑群（Sample.png 核心）：赛道围合中心连成片的白墙红顶维修站/办公楼，
   * 前方红绿帐篷成组，配一个大弧形看台。用中心点 + 样条内侧偏移布局。
   */
  private buildInnerComplex(): void {
    const c = this.center;

    // 维修站建筑群：沿一条轴线连成片（车库 + 转角 + 办公楼 + 转角）
    const complexYaw = 0.35;
    const buildings: { name: ModelName; x: number; z: number; h: number }[] = [
      { name: 'pitsGarage', x: -14, z: 6, h: 9 },
      { name: 'pitsGarageCorner', x: -6, z: 6, h: 9 },
      { name: 'pitsGarage', x: 2, z: 6, h: 9 },
      { name: 'pitsGarageCorner', x: 10, z: 6, h: 9 },
      { name: 'pitsOffice', x: -10, z: -3, h: 8 },
      { name: 'pitsOfficeCorner', x: -2, z: -3, h: 8 },
      { name: 'pitsOffice', x: 6, z: -3, h: 8 },
    ];
    for (const b of buildings) {
      this.placeAt(b.name, c.x + b.x, c.z + b.z, b.h, complexYaw, 0);
    }

    // 帐篷成组：红 tent / tentLong + 绿 tentRoof，散在建筑群前方
    const tents: { name: ModelName; x: number; z: number; h: number }[] = [
      { name: 'tent', x: -18, z: 20, h: 7 },
      { name: 'tentLong', x: -8, z: 22, h: 7 },
      { name: 'tent', x: 4, z: 21, h: 7 },
      { name: 'tentRoof', x: 14, z: 23, h: 6 },
      { name: 'tentLong', x: -2, z: 30, h: 7 },
      { name: 'tent', x: 10, z: 32, h: 7 },
    ];
    for (const t of tents) {
      this.placeAt(t.name, c.x + t.x, c.z + t.z, t.h, complexYaw + this.random(t.x) * 0.3);
    }

    // 弧形大看台：内场一侧，正对赛道
    const stand = AssetLoader.get('grandStandCoveredRound');
    stand.position.set(c.x - 2, 0, c.z + 42);
    stand.rotation.y = Math.PI + complexYaw;
    stand.scale.setScalar(16 / AssetLoader.size('grandStandCoveredRound').y);
    this.group.add(stand);
  }

  /** 外圈成排直看台：Sample.png 里几个红色座位的直排看台 */
  private buildOuterStands(): void {
    // 三个看台连成一排，放在外圈一段直道外侧
    const anchors = [
      { t: 0.30, name: 'grandStand' as ModelName, h: 11 },
      { t: 0.34, name: 'grandStandAwning' as ModelName, h: 12 },
      { t: 0.38, name: 'grandStandCovered' as ModelName, h: 12 },
      { t: 0.70, name: 'grandStand' as ModelName, h: 11 },
      { t: 0.74, name: 'grandStandAwning' as ModelName, h: 12 },
    ];
    for (const a of anchors) {
      this.place(a.name, a.t, this.halfWidth + 13, a.h, { faceTrack: true });
    }
  }

  /**
   * 路边装饰：Sample.png 的树沿外圈成排、灯柱贴路、横幅塔/旗帜/广告牌点缀。
   * 按样条均分，用确定性伪随机分配种类，保证每局布局一致。
   */
  private buildRoadside(): void {
    const step = 9;
    const count = Math.floor(this.track.length / step);

    for (let i = 0; i < count; i++) {
      const t = i / count;
      const r = this.random(i + 101);

      // 树：外圈约 60% 位置，左右交替，成排感
      if (r < 0.6) {
        const name: ModelName = this.random(i + 55) > 0.45 ? 'treeLarge' : 'treeSmall';
        const height = name === 'treeLarge' ? 7.5 : 5;
        this.place(name, t, this.halfWidth + 5 + this.random(i + 21) * 4, height, {
          yawExtra: this.random(i + 33) * Math.PI * 2,
        });
        continue;
      }

      // 灯柱：贴路外侧
      if (r < 0.78) {
        this.place('lightPostModern', t, this.halfWidth + 2.4, 7, { faceTrack: true });
        continue;
      }

      // 横幅塔 / 旗帜 / 广告牌：低频点缀
      const roll = this.random(i + 77);
      if (roll < 0.4) {
        this.place('bannerTowerRed', t, this.halfWidth + 4, 12, { faceTrack: true });
      } else if (roll < 0.7) {
        this.place('flagRed', t, this.halfWidth + 3.2, 8, { faceTrack: true });
      } else {
        this.place('billboard', t, this.halfWidth + 6, 5, { faceTrack: true });
      }
    }
  }

  /** 隧道拱门：跨越赛道的一座桥/隧道，对应 Sample.png 下方的拱形隧道 */
  private buildTunnel(): void {
    const t = 0.86;
    const { point, tangent } = this.track.getPointAt(t);
    const arch = AssetLoader.get('overheadRound');
    arch.position.set(point.x, 0, point.z);
    arch.rotation.y = Math.atan2(-tangent.x, -tangent.z);
    const size = AssetLoader.size('overheadRound');
    arch.scale.set((GAME_CONFIG.track.width + 4) / size.x, 9 / size.y, 1);
    this.group.add(arch);
  }
}
