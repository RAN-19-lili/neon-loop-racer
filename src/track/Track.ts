import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import vertexShader from '../shaders/track.vert.glsl?raw';
import fragmentShader from '../shaders/track.frag.glsl?raw';
import { GAME_CONFIG } from '../config/game';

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
    uBaseColor: { value: new THREE.Color(0x141a2e) },
    uFlowColor: { value: new THREE.Color(0x00e5ff) },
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
    this.buildCurbs();
    this.buildCheckpoints();
    this.buildDecorations();
  }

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

      positions.push(
        sample.point.x - side.x * this.halfWidth, 0.02, sample.point.z - side.z * this.halfWidth,
      );
      positions.push(
        sample.point.x + side.x * this.halfWidth, 0.02, sample.point.z + side.z * this.halfWidth,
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

  /** 两侧霓虹路缘：用最基础的带状网格，后续可换成发光材质 */
  private buildCurbs(): void {
    this.buildRibbon(-this.halfWidth - 0.7, -this.halfWidth, 0.05, 0xff2d95);
    this.buildRibbon(this.halfWidth, this.halfWidth + 0.7, 0.05, 0x00e5ff);
  }

  private buildRibbon(from: number, to: number, y: number, color: number): void {
    const count = GAME_CONFIG.track.samples;
    const positions: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= count; i++) {
      const sample = this.samples[i % count];
      const side = new THREE.Vector3().crossVectors(sample.tangent, UP).normalize();
      positions.push(
        sample.point.x + side.x * from, y, sample.point.z + side.z * from,
        sample.point.x + side.x * to, y, sample.point.z + side.z * to,
      );
    }
    for (let i = 0; i < count; i++) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    const material = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
    this.group.add(new THREE.Mesh(geometry, material));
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

      const color = i % 2 === 0 ? 0x00e5ff : 0xff2d95;
      const material = new THREE.MeshBasicMaterial({ color });
      const postGeo = new THREE.BoxGeometry(0.25, 3.2, 0.25);
      const left = new THREE.Mesh(postGeo, material);
      left.position.set(-this.halfWidth, 1.6, 0);
      const right = new THREE.Mesh(postGeo, material);
      right.position.set(this.halfWidth, 1.6, 0);
      const bar = new THREE.Mesh(new THREE.BoxGeometry(this.halfWidth * 2, 0.18, 0.18), material);
      bar.position.y = 3.2;
      gate.add(left, right, bar);
      this.group.add(gate);
    }
  }

  /** 外侧低模石柱：纯装饰，给速度感提供参照物 */
  private buildDecorations(): void {
    const geo = new THREE.ConeGeometry(1.3, 5, 5);
    const material = new THREE.MeshStandardMaterial({
      color: 0x2b3a63,
      emissive: 0x101a33,
      flatShading: true,
    });
    const count = 36;
    const mesh = new THREE.InstancedMesh(geo, material, count);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      const sample = this.samples[Math.floor((i / count) * this.samples.length)];
      const side = new THREE.Vector3().crossVectors(sample.tangent, UP).normalize();
      const offset = this.halfWidth + 9 + (i % 3) * 3;
      dummy.position.set(
        sample.point.x + side.x * offset,
        2.2,
        sample.point.z + side.z * offset,
      );
      dummy.rotation.y = i * 0.7;
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.castShadow = true;
    this.group.add(mesh);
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
