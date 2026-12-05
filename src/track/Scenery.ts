import * as THREE from 'three';
import vertexShader from '../shaders/ground.vert.glsl?raw';
import fragmentShader from '../shaders/ground.frag.glsl?raw';
import grassVertex from '../shaders/grass.vert.glsl?raw';
import grassFragment from '../shaders/grass.frag.glsl?raw';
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
  private readonly flags: THREE.Group[] = [];
  private time = 0;
  private groundUniforms = {
    // 白天草地：饱和青绿底 + 更亮的点阵，经 ACES 后保持明快但不发白（旧值 0x6f9e78 / 0x9cc4a5）
    uBaseColor: { value: new THREE.Color(0x57a35f) },
    uDotColor: { value: new THREE.Color(0xaed8a6) },
    uSpacing: { value: 2.6 },
    uDotRadius: { value: 0.16 },
  };

  private grassUniforms = {
    uTime: { value: 0 },
    uWind: { value: 0.26 },
    uRootColor: { value: new THREE.Color(0x256b2e) }, // 旧值 0x2f6b32
    uTipColor: { value: new THREE.Color(0x6fc24a) }, // 旧值 0x76b455
    uFogColor: { value: new THREE.Color(0xaecbd8) }, // 与 Scene 雾同步，旧值 0xbdd8e6
    uFogDensity: { value: 0.0016 }, // 与 Scene 雾同步，旧值 0.0022
  };

  constructor(track: Track) {
    this.track = track;
    this.computeCenter();
    this.buildGround();
    this.buildGrass(); // 程序化草叶层（点阵地台之上）
    this.buildRoadSurface();
    this.buildSandRunoff();
    this.buildCurbs();
    this.buildStartLine();
    this.buildInnerComplex(); // 内场：维修站 + 帐篷 + 弧形看台
    this.buildOuterStands(); // 外圈：成排直看台
    this.buildRoadside(); // 树 + 灯柱 + 广告 + 旗帜
    // 用户要求移除横跨赛道的灰色拱门，已删除隧道拱门
  }

  /** 每帧推进草叶风与旗帜摆动（由 Track.update 调用，不碰 Game 玩法逻辑） */
  update(dt: number): void {
    this.time += dt;
    this.grassUniforms.uTime.value += dt;
    for (let i = 0; i < this.flags.length; i++) {
      this.flags[i].rotation.z = Math.sin(this.time * 2.2 + i * 0.7) * 0.06;
    }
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
   * 给单个摆件提饱和：只改克隆出来的材质，不改共享模板与摆放位置。
   * mode='green' 只染绿色系（树叶），'warm' 只染红橙色系（横幅/座席/帐篷）。
   */
  private tint(
    group: THREE.Group,
    color: number,
    mode: 'green' | 'warm',
    emissive = 0x000000,
    emissiveIntensity = 0.22,
  ): void {
    group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const cloneMaterial = (mat: THREE.Material): THREE.Material => {
        const c = (mat as THREE.MeshStandardMaterial).clone();
        if (c instanceof THREE.MeshStandardMaterial) {
          const base = c.color;
          const isGreen = base.g > base.r * 1.08 && base.g > base.b * 1.08;
          const isWarm = base.r > base.g * 1.08 && base.r > base.b * 1.08;
          if ((mode === 'green' && isGreen) || (mode === 'warm' && isWarm)) {
            c.color.setHex(color);
            if (emissive !== 0x000000) {
              c.emissive.setHex(emissive);
              c.emissiveIntensity = emissiveIntensity;
            }
          }
        }
        return c;
      };
      obj.material = Array.isArray(obj.material)
        ? obj.material.map(cloneMaterial)
        : cloneMaterial(obj.material);
    });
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
   * 程序化草叶：借鉴 threejsdemos.com 草地 demo 的通用思路自行实现，
   * 用 InstancedMesh 批量渲染，草叶沿赛道两侧与内场成片分布。
   * 点阵地台底层保留（Q1 考点），草叶叠加其上增加真实感。
   */
  private buildGrass(): void {
    const geometry = new THREE.PlaneGeometry(0.075, 0.75, 1, 4);
    geometry.translate(0, 0.375, 0); // 底边落在 y=0

    // 每株草：随机位置由实例矩阵给出；相位/振幅/色相作为实例属性
    const spacing = 0.8;
    const rows = 9;
    const count = Math.floor(this.track.length / spacing) * rows * 2;
    const phases = new Float32Array(count);
    const amplitudes = new Float32Array(count);
    const hues = new Float32Array(count);

    const material = new THREE.ShaderMaterial({
      vertexShader: grassVertex,
      fragmentShader: grassFragment,
      uniforms: this.grassUniforms,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    const dummy = new THREE.Object3D();
    let i = 0;
    const samples = Math.floor(this.track.length / spacing);

    for (let s = 0; s < samples; s++) {
      const t = s / samples;
      const { point, tangent } = this.track.getPointAt(t);
      const side = new THREE.Vector3().crossVectors(tangent, UP).normalize();
      const toCenter = this.center.clone().sub(point).setY(0).normalize();
      const sign = side.dot(toCenter) > 0 ? -1 : 1;
      const outward = side.clone().multiplyScalar(sign);

      for (const dir of [1, -1]) {
        for (let r = 0; r < rows; r++) {
          if (i >= count) break;
          const seed = s * 37 + r * 11 + (dir > 0 ? 3 : 71);
          const jitter = (this.random(seed) - 0.5) * spacing;
          // 内侧贴沙地缓冲边缘起铺，外侧稍远，避免草叶长到赛道上
          const offset = this.halfWidth + 5.2 + r * 1.02 + jitter;
          const x = point.x + outward.x * offset * dir + tangent.x * jitter * 0.5;
          const z = point.z + outward.z * offset * dir + tangent.z * jitter * 0.5;

          dummy.position.set(x, -0.04, z);
          dummy.rotation.set(0, this.random(seed + 9) * Math.PI * 2, 0);
          const scale = 0.75 + this.random(seed + 5) * 0.7;
          dummy.scale.set(1, scale, 1);
          dummy.updateMatrix();
          mesh.setMatrixAt(i, dummy.matrix);
          phases[i] = this.random(seed + 13) * Math.PI * 2;
          amplitudes[i] = 0.6 + this.random(seed + 17) * 0.8;
          hues[i] = this.random(seed + 23);
          i++;
        }
      }
    }
    mesh.count = i;
    mesh.instanceMatrix.needsUpdate = true;
    geometry.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
    geometry.setAttribute('aAmplitude', new THREE.InstancedBufferAttribute(amplitudes, 1));
    geometry.setAttribute('aHue', new THREE.InstancedBufferAttribute(hues, 1));
    mesh.frustumCulled = false;
    this.group.add(mesh);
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
    // 关键修复：每块长度精确等于相邻块间距，既不重叠（z-fighting 闪烁）
    // 也不留缝（缝隙会透出底层深色 shader 路面形成黑横线）。
    const blockLength = this.track.length / count;

    for (let i = 0; i < count; i++) {
      const t = i / count;
      const { point, tangent } = this.track.getPointAt(t);
      const yaw = Math.atan2(-tangent.x, -tangent.z);
      dummy.position.set(point.x, 0.01, point.z);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(GAME_CONFIG.track.width, 1, blockLength);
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
      // 往外挪并压低，避免沙地盖到路面边缘造成 z-fighting 闪烁
      sand.position.set(
        here.point.x + outward.x * (this.halfWidth + 4.2),
        -0.02,
        here.point.z + outward.z * (this.halfWidth + 4.2),
      );
      sand.rotation.y = Math.atan2(-here.tangent.x, -here.tangent.z);
      // 模型原始 1×1，铺成 6m 宽 × 6m 长
      const size = AssetLoader.size('roadCornerLargeSandInner');
      sand.scale.set(6 / size.x, 1, 6 / size.z);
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
    // 克隆材质提亮红白对比（不影响共享模板，避免改到别的 Kenney 摆件）
    const brighten = (mat: THREE.Material | THREE.Material[], color: number, emissive: number) => {
      const list = Array.isArray(mat) ? mat : [mat];
      return list.map((m) => {
        const c = (m as THREE.MeshStandardMaterial).clone();
        if (c instanceof THREE.MeshStandardMaterial) {
          c.color.setHex(color);
          c.emissive.setHex(emissive);
          c.emissiveIntensity = 0.35;
          c.roughness = 0.6;
        }
        return c;
      });
    };
    const redMat = brighten(redTemplate.material, 0xe8453c, 0x5a1008);
    const whiteMat = brighten(whiteTemplate.material, 0xf5f7f8, 0x203038);
    const redMesh = new THREE.InstancedMesh(
      redTemplate.geometry, redMat.length === 1 ? redMat[0] : redMat, redCount,
    );
    const whiteMesh = new THREE.InstancedMesh(
      whiteTemplate.geometry, whiteMat.length === 1 ? whiteMat[0] : whiteMat, whiteCount,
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
      color: 0x00b8d4,
      emissive: 0x00b8d4,
      emissiveIntensity: 0.9,
      roughness: 0.35,
      metalness: 0.25,
    });
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xffb429,
      emissive: 0xff8c00,
      emissiveIntensity: 0.7,
      roughness: 0.45,
    });
    // 立柱精确落在赛道两侧边缘（本地 X = ±半宽），门架平面与起跑线同一法向，
    // 保证横跨位置不歪、不偏。用户反馈的"位置不对"多由旧版发光地面带与黑白格错位造成。
    const halfW = GAME_CONFIG.track.width / 2;
    const poleH = 7.5;
    for (const side of [-1, 1]) {
      const pole = new THREE.Mesh(new THREE.BoxGeometry(0.42, poleH, 0.42), neonMat);
      pole.position.set(side * (halfW + 0.2), poleH / 2, 0);
      gate.add(pole);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(halfW * 2 + 1.0, 0.85, 0.55), goldMat);
    beam.position.y = poleH;
    gate.add(beam);
    // 不再放贯穿赛道的发光地面带（白天里像一条错位青线）——起跑线用 roadStart 黑白格即可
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
      const tent = this.placeAt(t.name, c.x + t.x, c.z + t.z, t.h, complexYaw + this.random(t.x) * 0.3);
      const isGreen = t.name === 'tentRoof';
      this.tint(tent, isGreen ? 0x46c25a : 0xf2543f, isGreen ? 'green' : 'warm');
    }

    // 弧形大看台：内场一侧，正对赛道
    const stand = AssetLoader.get('grandStandCoveredRound');
    stand.position.set(c.x - 2, 0, c.z + 42);
    // 朝向赛道围合中心，避免弧形看台背对赛道
    stand.rotation.y = Math.atan2(-(c.x - stand.position.x), -(c.z - stand.position.z));
    stand.scale.setScalar(16 / AssetLoader.size('grandStandCoveredRound').y);
    this.tint(stand, 0xe8453c, 'warm', 0x3a0804, 0.35);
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
      const stand = this.place(a.name, a.t, this.halfWidth + 13, a.h, { faceTrack: true });
      this.tint(stand, 0xe8453c, 'warm', 0x3a0804, 0.35);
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

      // 树：外圈约 54% 位置，留出更明显的疏密与空白
      if (r < 0.54) {
        const name: ModelName = this.random(i + 55) > 0.45 ? 'treeLarge' : 'treeSmall';
        const height = name === 'treeLarge' ? 7.5 : 5;
        const tree = this.place(name, t, this.halfWidth + 5 + this.random(i + 21) * 4, height, {
          yawExtra: this.random(i + 33) * Math.PI * 2,
        });
        this.tint(tree, this.random(i + 91) > 0.5 ? 0x2e8f3c : 0x3aa84a, 'green');
        continue;
      }

      // 灯柱：贴路外侧，柱顶加自发光灯泡；少量灯柱补真实点光，控制光源数量
      if (r < 0.78) {
        const post = this.place('lightPostModern', t, this.halfWidth + 2.4, 7, { faceTrack: true });
        const lampY = AssetLoader.size('lightPostModern').y;
        const bulb = new THREE.Mesh(
          new THREE.SphereGeometry(0.12, 8, 6),
          new THREE.MeshBasicMaterial({ color: 0xe8f6ff, toneMapped: false }),
        );
        // post 被整体缩放到 7m，灯泡要反向缩放，保持世界半径约 0.12m
        bulb.scale.setScalar(1 / post.scale.x);
        bulb.position.y = lampY;
        post.add(bulb);
        if (i % 6 === 0) {
          const lamp = new THREE.PointLight(0xffd9a0, 0.45, 18, 2);
          lamp.position.y = lampY - 0.2;
          post.add(lamp);
        }
        continue;
      }

      // 横幅塔 / 旗帜 / 广告牌：低频点缀
      const roll = this.random(i + 77);
      if (roll < 0.4) {
        const banner = this.place('bannerTowerRed', t, this.halfWidth + 4, 12, { faceTrack: true });
        this.tint(banner, 0xff3b30, 'warm', 0x3a0804);
      } else if (roll < 0.7) {
        const flag = this.place('flagRed', t, this.halfWidth + 3.2, 8, { faceTrack: true });
        this.tint(flag, 0xff7a1f, 'warm', 0x3a0804);
        this.flags.push(flag);
      } else {
        const billboard = this.place('billboard', t, this.halfWidth + 6, 5, { faceTrack: true });
        const palette = [0xff4d6d, 0xffb429, 0xff7a1f];
        this.tint(billboard, palette[i % palette.length], 'warm');
      }
    }
  }

}
