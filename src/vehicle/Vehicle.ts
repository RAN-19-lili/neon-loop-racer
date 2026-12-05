import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { GAME_CONFIG } from '../config/game';
import carPaintVertex from '../shaders/carPaint.vert.glsl?raw';
import carPaintFragment from '../shaders/carPaint.frag.glsl?raw';
import flameVertex from '../shaders/flame.vert.glsl?raw';
import flameFragment from '../shaders/flame.frag.glsl?raw';
import { AssetLoader, PLAYER_CAR } from '../core/AssetLoader';
import { EnvCapture } from '../core/EnvCapture';

export interface DriveInput {
  throttle: number; // 0 ~ 1
  brake: number; // 0 ~ 1
  steer: number; // -1 右 ~ +1 左
  handbrake: boolean;
  nitro: boolean; // 空格：释放氮气（有存量时生效）
}

const IDLE_INPUT: DriveInput = {
  throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false,
};

// 青蓝科技焰配色：氮气强焰偏青蓝，加速带弱焰偏青绿；与车身霓虹 0x00e5ff 同色系
const FLAME_COLORS = {
  nitro: {
    inner: new THREE.Color(0xd9ffff),
    mid: new THREE.Color(0x00d9ff),
    outer: new THREE.Color(0x5940e6),
  },
  boost: {
    inner: new THREE.Color(0xd9fff2),
    mid: new THREE.Color(0x1affa8),
    outer: new THREE.Color(0x3380ff),
  },
};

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

  // 渲染平滑：物理刚体每帧步进会有微小数值抖动，直接同步给网格会让车身"发抖"。
  // 这里把网格的位置/朝向做指数平滑跟随，视觉稳、物理判定仍用刚体真值。
  private readonly smoothPos = new THREE.Vector3();
  private readonly smoothQuat = new THREE.Quaternion();
  private meshInitialized = false;
  private lastSteer = 0;

  // 氮气 / 加速带状态
  nitroCharges = 0;
  nitroTime = 0; // >0 表示氮气生效中
  boostTime = 0; // >0 表示加速带生效中
  private nitroLatch = false; // 空格按住只触发一次，避免瞬间耗光存量

  // 氮气尾部火焰：两团锥形焰，氮气激活时显现并随机跳动
  private readonly flames: THREE.Mesh[] = [];
  private flameTime = 0;

  // 胎痕：漂移/急转时后轮在地面留下深色痕迹，环形缓冲复用最多 240 段
  private readonly skidMarks: THREE.Mesh[] = [];
  private skidIndex = 0;
  private readonly skidGeometry = new THREE.PlaneGeometry(0.24, 0.9);
  private skidAccum = 0; // 距离节流：每隔一段距离落一个胎痕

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
      uEnvMap: { value: EnvCapture.texture },
    };
    this.paintUniforms.push(uniforms.uTime);
    return new THREE.ShaderMaterial({
      vertexShader: carPaintVertex,
      fragmentShader: carPaintFragment,
      uniforms,
    });
  }

  /** 用 Kenney raceCarRed GLB 替换程序化车身，保留车漆 shader 与轮子动画 */
  private buildMesh(): void {
    // 红漆：自定义 GLSL（Q1 图形学考点）——金属清漆 + 环境反射 + 扫光。
    // 基准色取模型自带红漆 0xe85553，让成品车仍是 Kenney 赛车外观。
    const paint = this.createPaint({
      color: 0xe85553,
      metalness: 0.85,
      roughness: 0.22,
      envTint: 0xffffff,
      sweep: 0.9,
      emissive: 0.04,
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
    // 霓虹标识：青色自发光条，避免红车与红色 AI 撞色，也是玩家车辨识色
    const neon = this.createPaint({
      color: 0x00e5ff,
      metalness: 0.4,
      roughness: 0.3,
      envTint: 0xffffff,
      sweep: 0.2,
      emissive: 1.2,
    });

    // 车身：按 GLB 材质名把车漆/玻璃替换为自定义 shader，其余保留原材质。
    // Kenney 原车漆材质名 'red'；zuujis 六辆为 'paint'，两者都套用 carPaint 考点。
    const car = AssetLoader.getCar(PLAYER_CAR);
    for (const part of car.body) {
      const mat = part.material as THREE.MeshStandardMaterial;
      if (mat.name === 'red' || mat.name === 'paint') part.material = paint;
      else if (mat.name === 'glass') part.material = glass;
      this.mesh.add(part);
    }

    // 车尾霓虹识别条：保留玩家青色标识 + uEmissive 考点，位置随车型微调
    const isZuujis = PLAYER_CAR !== 'raceCarRed';
    const strip = new THREE.Mesh(new THREE.BoxGeometry(isZuujis ? 1.5 : 1.35, 0.07, 0.12), neon);
    strip.position.set(0, isZuujis ? 0.55 : 0.32, isZuujis ? 1.8 : 1.72);
    this.mesh.add(strip);

    // 车底接触暗部：半透明软圆片贴地，增强接地感（纯视觉，不参与物理）
    const ao = new THREE.Mesh(
      new THREE.CircleGeometry(1.7, 24),
      new THREE.MeshBasicMaterial({
        color: 0x0a1018, transparent: true, opacity: 0.34,
        depthWrite: false, side: THREE.DoubleSide,
      }),
    );
    ao.rotation.x = -Math.PI / 2;
    ao.position.y = -GAME_CONFIG.vehicle.rideHeight + 0.02;
    this.mesh.add(ao);

    // 四个轮子：pivot 负责转向（前两轮），spinner 负责滚动。
    // GLB 轮子几何体已按轮心归零，直接挂到 spinner 下即可原地滚动。
    const order = ['frontLeft', 'frontRight', 'backLeft', 'backRight'] as const;
    for (const key of order) {
      const wheel = car.wheels[key];
      const pivot = new THREE.Group();
      pivot.position.copy(wheel.center);
      const spinner = new THREE.Group();
      spinner.add(wheel.group);
      pivot.add(spinner);
      this.mesh.add(pivot);
      this.wheelPivots.push(pivot);
      this.wheelSpinners.push(spinner);
    }

    // 氮气尾焰：车尾 +Z 方向两团锥体，尖端朝后，默认隐藏。
    // 自写火焰 shader：噪声火舌 + 白青芯→中青→蓝紫外焰（图形学考点），
    // 外焰 uHot=0、内芯 uHot=1；uPower 区分氮气强焰/加速带弱焰。
    const makeFlame = (radius: number, length: number, hot: number) => {
      const uniforms = {
        uTime: { value: 0 },
        uStretch: { value: 1 },
        uHot: { value: hot },
        uPower: { value: 1 },
        uInnerColor: { value: FLAME_COLORS.nitro.inner.clone() },
        uMidColor: { value: FLAME_COLORS.nitro.mid.clone() },
        uOuterColor: { value: FLAME_COLORS.nitro.outer.clone() },
      };
      const mat = new THREE.ShaderMaterial({
        vertexShader: flameVertex,
        fragmentShader: flameFragment,
        uniforms,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(new THREE.ConeGeometry(radius, length, 10, 6), mat);
      mesh.rotation.x = -Math.PI / 2; // 锥尖朝 +Z（车尾方向）
      mesh.visible = false;
      this.flames.push(mesh);
      return mesh;
    };
    for (const x of [-0.42, 0.42]) {
      const outer = makeFlame(0.24, 1.6, 0);
      outer.position.set(x, 0.16, 2.35);
      const core = makeFlame(0.11, 1.05, 1);
      core.position.set(x, 0.16, 2.1);
      this.mesh.add(outer, core);
    }
  }

  /**
   * 胎痕对象池由外部场景注入（Game 持有 scene 引用）。
   * 用暗色半透明平面贴在 y≈0.03，环形复用避免每帧新建几何体。
   */
  attachSkidMarks(scene: THREE.Scene): void {
    const mat = new THREE.MeshBasicMaterial({
      color: 0x121417, transparent: true, opacity: 0.55, depthWrite: false,
      side: THREE.DoubleSide,
    });
    for (let i = 0; i < 240; i++) {
      const mark = new THREE.Mesh(this.skidGeometry, mat);
      mark.rotation.x = -Math.PI / 2;
      mark.visible = false;
      scene.add(mark);
      this.skidMarks.push(mark);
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

  /** 物理步进前调用：施加油门/刹车、转向、抓地力与氮气 */
  update(dt = 1 / 60): void {
    const cfg = GAME_CONFIG.vehicle;
    const { throttle, brake, steer, handbrake, nitro } = this.input;

    // ---- 氮气触发：按下瞬间消耗一次存量，边沿触发避免按住连耗 ----
    if (nitro && !this.nitroLatch && this.nitroCharges > 0) {
      this.nitroCharges -= 1;
      this.nitroTime = cfg.nitroDuration;
    }
    this.nitroLatch = nitro;
    const boosting = this.nitroTime > 0;
    if (boosting) this.nitroTime = Math.max(0, this.nitroTime - dt);
    if (this.boostTime > 0) this.boostTime = Math.max(0, this.boostTime - dt);

    // 车头 -Z / 车身右侧 +X，随刚体四元数旋转到世界空间
    const forward = this.body.quaternion.vmult(new CANNON.Vec3(0, 0, -1));
    const right = this.body.quaternion.vmult(new CANNON.Vec3(1, 0, 0));

    const speed = this.speed;
    // 真实加速曲线：油门推力随速度线性衰减，越接近极速越"乏力"，
    // 0→100km/h 约 4~5 秒，避免恒定大推力把车瞬间弹到限速。
    const speedRatio = Math.min(1, speed / cfg.maxSpeed);
    const engine = cfg.engineForce * (1 - cfg.accelDrag * speedRatio);
    if (throttle > 0) this.body.applyForce(forward.scale(throttle * engine));
    if (brake > 0) this.body.applyForce(forward.scale(-brake * cfg.brakeForce));
    // 氮气/加速带：叠加额外推力，即使松开油门也有推背感
    if (boosting) this.body.applyForce(forward.scale(cfg.nitroForce));
    if (this.boostTime > 0) this.body.applyForce(forward.scale(cfg.nitroForce * 0.7));
    // ---- 转向平滑：不再每帧硬写角速度（硬写与物理求解器打架是抖动主因），
    //      改为对目标角速度做指数逼近，并随速度收敛转向幅度 ----
    const speedFactor = Math.min(1, speed / 9);
    const targetYawRate = steer * cfg.steerRate * speedFactor * (handbrake ? 1.45 : 1);
    this.lastSteer += (steer - this.lastSteer) * Math.min(1, dt * 12);
    const smoothedTarget = this.lastSteer * cfg.steerRate * speedFactor * (handbrake ? 1.45 : 1);
    void targetYawRate;
    const currentYaw = this.body.angularVelocity.y;
    this.body.angularVelocity.y = currentYaw + (smoothedTarget - currentYaw) * Math.min(1, dt * 14);

    // 侧向抓地：抵消侧滑速度；手刹时抓地骤降形成漂移
    const lateralSpeed = this.body.velocity.dot(right);
    const grip = handbrake ? cfg.driftGripScale : 1;
    this.body.applyForce(right.scale(-lateralSpeed * cfg.gripForce * grip));

    // 限速：氮气/加速带期间上限提高。
    // 关键修复：不再每帧硬截断（会让速度在上限附近反复跳、HUD 数字闪烁），
    // 而是超过上限后按阻尼平滑收敛，超过越多衰减越快，读数稳定贴着上限。
    const speedLimit = cfg.maxSpeed + (boosting ? cfg.nitroSpeedBonus : 0)
      + (this.boostTime > 0 ? cfg.boostPadSpeed : 0);
    if (speed > speedLimit) {
      const over = speed - speedLimit;
      // 一帧内最多削减超出量的 40%，数值平滑无跳变
      const target = speedLimit + over * Math.max(0, 1 - dt * 8);
      const ratio = target / speed;
      this.body.velocity.x *= ratio;
      this.body.velocity.z *= ratio;
    }
  }

  /** 拾取氮气道具 */
  addNitro(): boolean {
    if (this.nitroCharges >= GAME_CONFIG.vehicle.nitroChargesMax) return false;
    this.nitroCharges += 1;
    return true;
  }

  /** 经过加速带：瞬间提速并给一小段持续推力 */
  triggerBoostPad(): void {
    this.boostTime = GAME_CONFIG.vehicle.boostPadDuration;
    const forward = this.body.quaternion.vmult(new CANNON.Vec3(0, 0, -1));
    this.body.velocity.x += forward.x * GAME_CONFIG.vehicle.boostPadSpeed;
    this.body.velocity.z += forward.z * GAME_CONFIG.vehicle.boostPadSpeed;
  }

  /**
   * 撞上路障：骤降车速、不反弹也不回正。车停在障碍旁，
   * 玩家需自己倒车或转向绕开（符合真实驾驶的碰撞惩罚）。
   */
  slowDownAtBarrier(): void {
    const keep = GAME_CONFIG.vehicle.barrierSlow;
    this.body.velocity.x *= keep;
    this.body.velocity.z *= keep;
    this.body.angularVelocity.y *= keep;
  }

  /** 物理步进后调用：把刚体姿态平滑同步给渲染网格，并驱动车轮动画 */
  syncMesh(dt: number): void {
    // 推进车漆 shader 时间，驱动扫过流光
    for (const uniform of this.paintUniforms) uniform.value += dt;

    const bodyPos = new THREE.Vector3(this.body.position.x, this.body.position.y, this.body.position.z);
    const bodyQuat = new THREE.Quaternion(
      this.body.quaternion.x, this.body.quaternion.y,
      this.body.quaternion.z, this.body.quaternion.w,
    );
    if (!this.meshInitialized) {
      this.smoothPos.copy(bodyPos);
      this.smoothQuat.copy(bodyQuat);
      this.meshInitialized = true;
    } else {
      // 指数平滑：dt 越大跟随越紧；位置与朝向都滤掉求解器的高频抖动
      const posT = 1 - Math.exp(-22 * dt);
      const rotT = 1 - Math.exp(-18 * dt);
      this.smoothPos.lerp(bodyPos, posT);
      this.smoothQuat.slerp(bodyQuat, rotT);
    }
    this.mesh.position.copy(this.smoothPos);
    this.mesh.quaternion.copy(this.smoothQuat);

    const spin = (this.speed / GAME_CONFIG.vehicle.wheelRadius) * dt;
    for (const spinner of this.wheelSpinners) spinner.rotation.x += spin;
    // 车轮转向同样平滑，避免方向盘抖动
    const steerAngle = this.lastSteer * 0.38;
    this.wheelPivots[0].rotation.y = steerAngle;
    this.wheelPivots[1].rotation.y = steerAngle;

    this.updateFlames(dt);
    this.updateSkidMarks(dt, steerAngle);
  }

  /** 氮气尾焰：氮气强青蓝焰 / 加速带短青绿焰，只改视觉表现不碰推力 */
  private updateFlames(dt: number): void {
    this.flameTime += dt;
    const nitroActive = this.nitroTime > 0;
    const active = nitroActive || this.boostTime > 0;
    // 氮气优先：两者同时触发时用强焰
    const style = nitroActive ? FLAME_COLORS.nitro : FLAME_COLORS.boost;
    const baseStretch = nitroActive ? 2.2 : 1.4;
    const power = nitroActive ? 1.0 : 0.72;
    for (let i = 0; i < this.flames.length; i++) {
      const flame = this.flames[i];
      flame.visible = active;
      if (!active) continue;
      const mat = flame.material as THREE.ShaderMaterial;
      mat.uniforms.uTime.value = this.flameTime + i * 1.7; // 每团不同相位，避免同步
      const pulse = 0.92 + Math.sin(this.flameTime * 22 + i * 1.7) * 0.08;
      const flicker = 0.78 + Math.random() * 0.42;
      mat.uniforms.uStretch.value = baseStretch * flicker * pulse * (1 + this.speed * 0.011);
      mat.uniforms.uPower.value = power;
      mat.uniforms.uInnerColor.value.copy(style.inner);
      mat.uniforms.uMidColor.value.copy(style.mid);
      mat.uniforms.uOuterColor.value.copy(style.outer);
    }
  }

  /** 胎痕：手刹漂移或高速急转时，按行进距离在后轮位置留下深色痕迹 */
  private updateSkidMarks(dt: number, steerAngle: number): void {
    if (this.skidMarks.length === 0) return;
    const hardTurn = Math.abs(steerAngle) > 0.16;
    const drifting = this.input.handbrake;
    const fastEnough = this.speed > 8;
    if (!fastEnough || (!drifting && !hardTurn)) return;

    this.skidAccum += this.speed * dt;
    if (this.skidAccum < 0.7) return; // 每 0.7m 落一个，避免过密
    this.skidAccum = 0;

    // 后轮本地坐标（车尾 +Z，左右 ±1.02），转到世界空间贴地
    const yaw = this.mesh.rotation.y;
    for (const localX of [-1.02, 1.02]) {
      const lx = localX;
      const lz = 1.18;
      const wx = this.mesh.position.x + Math.cos(yaw) * lx + Math.sin(yaw) * lz;
      const wz = this.mesh.position.z - Math.sin(yaw) * lx + Math.cos(yaw) * lz;
      const mark = this.skidMarks[this.skidIndex % this.skidMarks.length];
      this.skidIndex++;
      mark.position.set(wx, 0.04, wz);
      // 先绕 X 躺平到地面，再绕世界 Y 轴对齐车头朝向（YXZ 顺序）
      mark.quaternion.setFromEuler(new THREE.Euler(-Math.PI / 2, yaw, 0, 'YXZ'));
      mark.visible = true;
    }
  }

  /** 回到指定起跑点 */
  reset(position: THREE.Vector3, yaw: number): void {
    this.body.position.set(position.x, position.y, position.z);
    this.body.quaternion.setFromEuler(0, yaw, 0);
    this.body.velocity.setZero();
    this.body.angularVelocity.setZero();
    this.clearInput();
    this.nitroCharges = 0;
    this.nitroTime = 0;
    this.boostTime = 0;
    this.lastSteer = 0;
    this.nitroLatch = false;
    // 重置渲染平滑状态，避免重开后网格从上一局位置插值飞过来
    this.smoothPos.set(position.x, position.y, position.z);
    this.smoothQuat.setFromEuler(new THREE.Euler(0, yaw, 0));
    this.meshInitialized = true;
    this.mesh.position.copy(this.smoothPos);
    this.mesh.quaternion.copy(this.smoothQuat);
  }
}
