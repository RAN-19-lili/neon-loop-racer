import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import vertexShader from '../shaders/track.vert.glsl?raw';
import fragmentShader from '../shaders/track.frag.glsl?raw';
import { GAME_CONFIG } from '../config/game';
import { AssetLoader } from '../core/AssetLoader';
import { Scenery } from './Scenery';

const UP = new THREE.Vector3(0, 1, 0);

export interface TrackSample {
  point: THREE.Vector3;
  tangent: THREE.Vector3;
}

/** 闭合环岛赛道：样条生成路面 + 检查点 + 脱界回正 */
export class Track {
  readonly group = new THREE.Group();
  readonly curve: THREE.CatmullRomCurve3;
  readonly samples: TrackSample[] = [];
  readonly checkpoints: THREE.Vector3[] = [];

  private readonly uniforms = {
    uTime: { value: 0 },
    uRepeat: { value: GAME_CONFIG.track.uvRepeat },
    // Kenney 沥青铺在上层，这里作为缝隙透出的低调能量底层，不再喧宾夺主
    uBaseColor: { value: new THREE.Color(0x0e1418) },
    uFlowColor: { value: new THREE.Color(0x0d2c33) },
  };

  private readonly halfWidth = GAME_CONFIG.track.width / 2;

  constructor() {
    // 控制点：直道 + 长弯 + 回头弯，闭合后自然形成环岛
    const controlPoints = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -55),
      new THREE.Vector3(20, 0, -100),
      new THREE.Vector3(70, 0, -120),
      new THREE.Vector3(120, 0, -95),
      new THREE.Vector3(140, 0, -40),
      new THREE.Vector3(125, 0, 20),
      new THREE.Vector3(85, 0, 50),
      new THREE.Vector3(35, 0, 45),
      new THREE.Vector3(5, 0, 30),
    ];
    this.curve = new THREE.CatmullRomCurve3(controlPoints, true, 'catmullrom', 0.5);

    this.buildSamples();
    this.buildRoad();
    this.buildCheckpoints();

    // 视觉层：用 Kenney 低模素材替换原来的霓虹路缘与石柱。
    // 样条、检查点坐标、物理边界等逻辑完全不受影响。
    this.scenery = new Scenery(this);
    this.group.add(this.scenery.group);
  }

  /** Kenney 低模场景（地面/路面/路缘/护栏/装饰/远景） */
  readonly scenery: Scenery;

  /** 按弧长均匀采样，供定位、回正与检查点使用 */
  private buildSamples(): void {
    const count = GAME_CONFIG.track.samples;
    for (let i = 0; i < count; i++) {
      const t = i / count;
      this.samples.push({
        point: this.curve.getPointAt(t),
        tangent: this.curve.getTangentAt(t).normalize(),
      });
    }
  }

  /** 路面网格：沿样条铺带状 BufferGeometry，并把 uv 传给 shader */
  private buildRoad(): void {
    const count = GAME_CONFIG.track.samples;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= count; i++) {
      const t = i / count;
      const sample = this.samples[i % count];
      const side = new THREE.Vector3().crossVectors(sample.tangent, UP).normalize();

      // 略沉到 Kenney 沥青路面之下：shader 保留作底层能量纹路（Q1 考点），
      // 视觉主体交给 Scenery 的沥青拼块，缝隙处会透出流光。
      positions.push(
        sample.point.x - side.x * this.halfWidth, -0.05, sample.point.z - side.z * this.halfWidth,
      );
      positions.push(
        sample.point.x + side.x * this.halfWidth, -0.05, sample.point.z + side.z * this.halfWidth,
      );
      uvs.push(0, t, 1, t);
    }

    for (let i = 0; i < count; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    const material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: this.uniforms,
      side: THREE.DoubleSide,
    });

    const road = new THREE.Mesh(geometry, material);
    road.receiveShadow = true;
    this.group.add(road);
  }

  /** 检查点门：按顺序通过才算有效圈 */
  private buildCheckpoints(): void {
    const count = GAME_CONFIG.track.checkpointCount;
    for (let i = 0; i < count; i++) {
      const sample = this.samples[Math.floor((i / count) * this.samples.length)];
      const point = sample.point;
      this.checkpoints.push(point.clone());

      const gate = new THREE.Group();
      gate.position.set(point.x, 0, point.z);
      gate.rotation.y = Math.atan2(-sample.tangent.x, -sample.tangent.z);

      // 门架视觉用 Kenney overhead 模型，与 Sample.png 的赛道门架风格统一。
      // 坐标判定仍用 checkpoints[]，车辆驾驶/圈数逻辑完全不变。
      const arch = AssetLoader.get('overhead');
      const archSize = AssetLoader.size('overhead');
      arch.scale.set((this.halfWidth * 2.2) / archSize.x, 1, 1);
      gate.add(arch);
      this.group.add(gate);
    }
  }

  /** 起跑位置与朝向：车头 -Z 对齐赛道切线 */
  getStartTransform(): { position: THREE.Vector3; yaw: number } {
    const start = this.samples[0];
    return {
      position: start.point.clone().setY(GAME_CONFIG.vehicle.rideHeight),
      yaw: Math.atan2(-start.tangent.x, -start.tangent.z),
    };
  }

  /** 赛道总弧长（米），AI 用它把速度换算成每秒推进的 t 增量 */
  get length(): number {
    return this.curve.getLength();
  }

  /** 按归一化弧长 t 取赛道上的位置与朝向，供 AI 沿中心线巡道 */
  getPointAt(t: number): { point: THREE.Vector3; tangent: THREE.Vector3 } {
    const wrapped = ((t % 1) + 1) % 1;
    return {
      point: this.curve.getPointAt(wrapped),
      tangent: this.curve.getTangentAt(wrapped).normalize(),
    };
  }

  /** 把世界坐标投影成最近的赛道弧长 t（0~1），名次排序用 */
  getProgress(point: THREE.Vector3): number {
    let bestDistance = Infinity;
    let bestIndex = 0;
    for (let i = 0; i < this.samples.length; i++) {
      const sample = this.samples[i];
      const dx = point.x - sample.point.x;
      const dz = point.z - sample.point.z;
      const distanceSq = dx * dx + dz * dz;
      if (distanceSq < bestDistance) {
        bestDistance = distanceSq;
        bestIndex = i;
      }
    }
    return bestIndex / this.samples.length;
  }

  /** 找最近的赛道采样点（脱界判定与回正都用它） */
  getNearestSample(point: THREE.Vector3): { distance: number; sample: TrackSample } {
    let bestDistance = Infinity;
    let bestSample = this.samples[0];
    for (const sample of this.samples) {
      const dx = point.x - sample.point.x;
      const dz = point.z - sample.point.z;
      const distanceSq = dx * dx + dz * dz;
      if (distanceSq < bestDistance) {
        bestDistance = distanceSq;
        bestSample = sample;
      }
    }
    return { distance: Math.sqrt(bestDistance), sample: bestSample };
  }

  /** 冲出边界后把车放回最近赛道点，速度清零 */
  resetBodyToTrack(body: CANNON.Body): void {
    const { sample } = this.getNearestSample(
      new THREE.Vector3(body.position.x, 0, body.position.z),
    );
    body.position.set(sample.point.x, GAME_CONFIG.vehicle.rideHeight, sample.point.z);
    body.quaternion.setFromEuler(0, Math.atan2(-sample.tangent.x, -sample.tangent.z), 0);
    body.velocity.set(0, 0, 0);
    body.angularVelocity.set(0, 0, 0);
  }

  /** 每帧推进 shader 时间，驱动流光动画 */
  update(dt: number): void {
    this.uniforms.uTime.value += dt;
  }
}
