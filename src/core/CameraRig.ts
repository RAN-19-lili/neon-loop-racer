import * as THREE from 'three';

/** 追尾 / 座舱双相机，使用指数平滑插值避免抖动 */
export class CameraRig {
  mode: 'chase' | 'cockpit' = 'chase';

  private readonly lookTarget = new THREE.Vector3();
  private readonly lookSmooth = new THREE.Vector3();
  private readonly desired = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private initialized = false;

  constructor(private readonly camera: THREE.PerspectiveCamera) {}

  toggle(): void {
    this.mode = this.mode === 'chase' ? 'cockpit' : 'chase';
  }

  update(target: THREE.Object3D, dt: number, speed: number): void {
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
    this.camera.lookAt(this.lookSmooth);
    const targetFov = 62 + Math.min(speed * 0.28, 10);
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 3);
    this.camera.updateProjectionMatrix();
  }
}
