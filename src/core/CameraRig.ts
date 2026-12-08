import * as THREE from 'three';

/** 追尾 / 座舱双相机，使用指数平滑插值避免抖动 */
export class CameraRig {
  mode: 'chase' | 'cockpit' = 'chase';

  private readonly lookTarget = new THREE.Vector3();
  private readonly lookSmooth = new THREE.Vector3();
  private readonly desired = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private initialized = false;
  private roll = 0;
  private shake = 0;

  constructor(private readonly camera: THREE.PerspectiveCamera) {}

  toggle(): void {
    this.mode = this.mode === 'chase' ? 'cockpit' : 'chase';
  }

  update(
    target: THREE.Object3D,
    dt: number,
    speed: number,
    state: { steer?: number; handbrake?: boolean; nitro?: boolean; boost?: boolean } = {},
  ): void {
    this.forward.set(0, 0, -1).applyQuaternion(target.quaternion);

    if (this.mode === 'chase') {
      // 速度越快镜头拉得越远、视野越广，强化速度感
      const distance = 8.2 + Math.min(speed * 0.09, 3);
      this.desired
        .copy(target.position)
        .addScaledVector(this.forward, -distance)
        .add(new THREE.Vector3(0, 3.2 + Math.min(speed * 0.012, 1), 0));
      this.lookTarget
        .copy(target.position)
        .addScaledVector(this.forward, 6)
        .add(new THREE.Vector3(0, 1.0, 0));
      this.camera.position.lerp(this.desired, 1 - Math.exp(-6 * dt));
    } else {
      this.desired
        .copy(target.position)
        .addScaledVector(this.forward, 0.15)
        .add(new THREE.Vector3(0, 1.05, 0));
      this.lookTarget
        .copy(target.position)
        .addScaledVector(this.forward, 20)
        .add(new THREE.Vector3(0, 0.9, 0));
      this.camera.position.lerp(this.desired, 1 - Math.exp(-16 * dt));
    }

    // 注视点同样平滑：直接 lookAt 抖动目标会让画面高频晃动
    if (!this.initialized) {
      this.lookSmooth.copy(this.lookTarget);
      this.initialized = true;
    } else {
      this.lookSmooth.lerp(this.lookTarget, 1 - Math.exp(-10 * dt));
    }
    // 过弯侧倾：随转向/速度平滑插值，松方向快速回位；不触碰车体刚体
    const steer = state.steer ?? 0;
    const speedFactor = Math.min(1, speed / 28);
    const targetRoll = -(steer * 0.055 + (state.handbrake ? steer * 0.025 : 0)) * speedFactor;
    this.roll += (targetRoll - this.roll) * Math.min(1, dt * 6);
    const targetShake = state.nitro ? 0.05 : state.boost ? 0.025 : 0;
    this.shake += (targetShake - this.shake) * Math.min(1, dt * 8);

    this.camera.lookAt(this.lookSmooth);
    this.camera.rotateZ(this.roll);
    if (this.shake > 0.001) {
      this.camera.position.x += (Math.random() - 0.5) * this.shake;
      this.camera.position.y += (Math.random() - 0.5) * this.shake * 0.6;
    }
    const boostFov = state.nitro ? 6 : state.boost ? 3 : 0;
    const targetFov = 62 + Math.min(speed * 0.28, 10) + boostFov;
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 3);
    this.camera.updateProjectionMatrix();
  }
}
