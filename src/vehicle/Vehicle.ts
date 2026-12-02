import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { GAME_CONFIG } from '../config/game';
import carPaintVertex from '../shaders/carPaint.vert.glsl?raw';
import carPaintFragment from '../shaders/carPaint.frag.glsl?raw';

export interface DriveInput {
  throttle: number; // 0 ~ 1
  brake: number; // 0 ~ 1
  steer: number; // -1 右 ~ +1 左
  handbrake: boolean;
}

const IDLE_INPUT: DriveInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };

/**
 * 低模赛车：刚体 + 简化驾驶模型。
 * 用 linearFactor / angularFactor 锁住翻车与竖直位移，
 * 先保证「能开、能转、能漂移」，后续再升级为悬挂模型。
 * 图形学考点：几何体拼装、PBR 材质、实例化之外的层级变换。
 */
export class Vehicle {
  readonly body: CANNON.Body;
  readonly mesh = new THREE.Group();

  private input: DriveInput = { ...IDLE_INPUT };
  private readonly wheelPivots: THREE.Group[] = [];
  private readonly wheelSpinners: THREE.Group[] = [];
  // 车漆材质的 uTime 引用，每帧更新驱动扫光动画
  private readonly paintUniforms: THREE.IUniform[] = [];

  constructor(world: CANNON.World) {
    const cfg = GAME_CONFIG.vehicle;

    // 物理刚体：长方体碰撞盒，只允许水平移动与绕 Y 轴转向
    this.body = new CANNON.Body({
      mass: cfg.mass,
      shape: new CANNON.Box(new CANNON.Vec3(0.95, 0.3, 1.8)),
      linearDamping: 0.08,
      angularDamping: 0.35,
    });
    this.body.linearFactor.set(1, 0, 1);
    this.body.angularFactor.set(0, 1, 0);
    world.addBody(this.body);

    this.buildMesh();
  }

  /** 工厂：创建自定义车漆 ShaderMaterial，并把 uTime 引用收集起来统一更新 */
  private createPaint(params: {
    color: number;
    metalness: number;
    roughness: number;
    envTint: number;
    sweep: number;
    emissive: number;
  }): THREE.ShaderMaterial {
    const uniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uBaseColor: { value: new THREE.Color(params.color) },
      uMetalness: { value: params.metalness },
      uRoughness: { value: params.roughness },
      uEnvTint: { value: new THREE.Color(params.envTint) },
      uSweepStrength: { value: params.sweep },
      uEmissive: { value: params.emissive },
    };
    this.paintUniforms.push(uniforms.uTime);
    return new THREE.ShaderMaterial({
      vertexShader: carPaintVertex,
      fragmentShader: carPaintFragment,
      uniforms,
    });
  }

  /** 用基础几何体拼低模跑车，避免外部 glb 路径与版权问题 */
  private buildMesh(): void {
    // 车漆：自定义 GLSL，金属清漆 + 环境反射 + 扫光
    const paint = this.createPaint({
      color: 0xff2d95,
      metalness: 0.85,
      roughness: 0.22,
      envTint: 0xffffff,
      sweep: 0.9,
      emissive: 0.05,
    });
    // 座舱玻璃：深色低粗糙，反射更强
    const glass = this.createPaint({
      color: 0x0d1b33,
      metalness: 0.6,
      roughness: 0.1,
      envTint: 0x88bbff,
      sweep: 0.35,
      emissive: 0.0,
    });
    // 尾翼/车灯：自发光霓虹，车漆 shader 的 uEmissive 分支
    const neon = this.createPaint({
      color: 0x00e5ff,
      metalness: 0.4,
      roughness: 0.3,
      envTint: 0xffffff,
      sweep: 0.2,
      emissive: 1.2,
    });
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x11131e, roughness: 0.9 });

    const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.55, 3.6), paint);
    chassis.position.y = 0.05;
    chassis.castShadow = true;

    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.5, 1.7), glass);
    cabin.position.set(0, 0.48, 0.15);
    cabin.castShadow = true;

    const wing = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.1, 0.45), neon);
    wing.position.set(0, 0.45, 1.62);

    const headlightGeo = new THREE.BoxGeometry(0.42, 0.12, 0.08);
    const headLeft = new THREE.Mesh(headlightGeo, neon);
    headLeft.position.set(-0.55, 0.08, -1.83);
    const headRight = headLeft.clone();
    headRight.position.x = 0.55;

    const brakeMat = new THREE.MeshStandardMaterial({
      color: 0xff3b3b,
      emissive: 0xff2020,
      emissiveIntensity: 1.5,
    });
    const tailGeo = new THREE.BoxGeometry(0.4, 0.12, 0.08);
    const tailLeft = new THREE.Mesh(tailGeo, brakeMat);
    tailLeft.position.set(-0.55, 0.12, 1.83);
    const tailRight = tailLeft.clone();
    tailRight.position.x = 0.55;

    this.mesh.add(chassis, cabin, wing, headLeft, headRight, tailLeft, tailRight);

    // 四个轮子：pivot 负责转向，spinner 负责滚动
    const tireGeo = new THREE.CylinderGeometry(
      GAME_CONFIG.vehicle.wheelRadius,
      GAME_CONFIG.vehicle.wheelRadius,
      0.26,
      12,
    );
    const spokeGeo = new THREE.BoxGeometry(0.08, 0.46, 0.08);
    const wheelX = 1.02;
    const wheelZ = 1.18;
    const wheelY = -0.22;

    for (const [x, z] of [
      [-wheelX, -wheelZ],
      [wheelX, -wheelZ],
      [-wheelX, wheelZ],
      [wheelX, wheelZ],
    ]) {
      const pivot = new THREE.Group();
      pivot.position.set(x, wheelY, z);
      // spinner 绕 X 轴滚动；tire 自身绕 Z 轴转 90° 把圆柱轴摆成轮轴
      const spinner = new THREE.Group();
      const tire = new THREE.Mesh(tireGeo, tireMat);
      tire.rotation.z = Math.PI / 2;
      tire.castShadow = true;
      const spoke = new THREE.Mesh(spokeGeo, neon);
      spinner.add(tire, spoke);
      pivot.add(spinner);
      this.mesh.add(pivot);
      this.wheelPivots.push(pivot);
      this.wheelSpinners.push(spinner);
    }
  }

  setInput(input: DriveInput): void {
    this.input = { ...input };
  }

  clearInput(): void {
    this.input = { ...IDLE_INPUT };
  }

  /** 立即停车：结算/回菜单时清零速度与角速度，避免惯性滑行 */
  stop(): void {
    this.clearInput();
    this.body.velocity.setZero();
    this.body.angularVelocity.setZero();
  }

  get speed(): number {
    return Math.hypot(this.body.velocity.x, this.body.velocity.z);
  }

  /** 物理步进前调用：施加油门/刹车、转向角速度与侧向抓地力 */
  update(): void {
    const cfg = GAME_CONFIG.vehicle;
    const { throttle, brake, steer, handbrake } = this.input;

    // 车头 -Z / 车身右侧 +X，随刚体四元数旋转到世界空间
    const forward = this.body.quaternion.vmult(new CANNON.Vec3(0, 0, -1));
    const right = this.body.quaternion.vmult(new CANNON.Vec3(1, 0, 0));

    if (throttle > 0) this.body.applyForce(forward.scale(throttle * cfg.engineForce));
    if (brake > 0) this.body.applyForce(forward.scale(-brake * cfg.brakeForce));

    const speed = this.speed;
    const speedFactor = Math.min(1, speed / 8);
    this.body.angularVelocity.y =
      steer * cfg.steerRate * speedFactor * (handbrake ? 1.45 : 1);

    // 侧向抓地：抵消侧滑速度；手刹时抓地骤降形成漂移
    const lateralSpeed = this.body.velocity.dot(right);
    const grip = handbrake ? cfg.driftGripScale : 1;
    this.body.applyForce(right.scale(-lateralSpeed * cfg.gripForce * grip));

    // 限速，避免长直道无限加速
    if (speed > cfg.maxSpeed) {
      const ratio = cfg.maxSpeed / speed;
      this.body.velocity.x *= ratio;
      this.body.velocity.z *= ratio;
    }

  }

  /** 物理步进后调用：把刚体姿态同步给渲染网格，并驱动车轮动画 */
  syncMesh(dt: number): void {
    // 推进车漆 shader 时间，驱动扫过流光
    for (const uniform of this.paintUniforms) uniform.value += dt;

    this.mesh.position.set(this.body.position.x, this.body.position.y, this.body.position.z);
    this.mesh.quaternion.set(
      this.body.quaternion.x,
      this.body.quaternion.y,
      this.body.quaternion.z,
      this.body.quaternion.w,
    );

    const spin = (this.speed / GAME_CONFIG.vehicle.wheelRadius) * dt;
    for (const spinner of this.wheelSpinners) spinner.rotation.x += spin;
    const steer = this.input.steer;
    this.wheelPivots[0].rotation.y = steer * 0.38;
    this.wheelPivots[1].rotation.y = steer * 0.38;
  }

  /** 回到指定起跑点 */
  reset(position: THREE.Vector3, yaw: number): void {
    this.body.position.set(position.x, position.y, position.z);
    this.body.quaternion.setFromEuler(0, yaw, 0);
    this.body.velocity.setZero();
    this.body.angularVelocity.setZero();
    this.clearInput();
  }
}
