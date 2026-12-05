import * as THREE from 'three';

/**
 * 环境反射贴图：用 CubeCamera 把天空球渲染成 CubeTexture（一次性，不每帧重算）。
 * 比 PMREM/RoomEnvironment 更轻，且反射内容就是本场景真实的白天天空，颜色一致。
 * 生成后通过 EnvCapture.texture 暴露给车漆 shader 采样。
 */
export class EnvCapture {
  private static cubeTexture: THREE.CubeTexture | null = null;

  static get texture(): THREE.CubeTexture | null {
    return this.cubeTexture;
  }

  /** 在 Scene 构造时调用一次：把天空球烘成 CubeTexture */
  static capture(renderer: THREE.WebGLRenderer, skyMesh: THREE.Object3D): void {
    const target = new THREE.WebGLCubeRenderTarget(256, {
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
    });
    const camera = new THREE.CubeCamera(0.1, 1000, target);
    // 临时场景只放天空球（跟随相机的球心此时在原点）
    const scene = new THREE.Scene();
    const sky = skyMesh.clone(true);
    sky.position.set(0, 0, 0);
    scene.add(sky);
    camera.update(renderer, scene);
    this.cubeTexture = target.texture;
  }
}
