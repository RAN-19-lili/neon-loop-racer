import * as THREE from 'three';
import skyVertex from '../shaders/sky.vert.glsl?raw';
import skyFragment from '../shaders/sky.frag.glsl?raw';

/**
 * 大气天空穹顶：一个以相机为中心的巨大球体（BackSide 渲染），
 * 片元着色器做瑞利/米氏散射近似、fbm 程序化白云与地平线辉光（白天模式）。
 * 这是本项目的核心图形学考点之一（与车漆、点阵地台、赛道 shader 并列）。
 *
 * 设计要点：
 *   - 球体每帧跟随相机位置，相机永远在球内，不会出现"走出天空"的穿帮；
 *   - depthWrite=false + renderOrder=-1，保证天空永远画在最底层、不遮挡场景；
 *   - 颜色在 ACES 色调映射前给出，靠渲染器统一色调映射。
 */
export class Sky {
  readonly mesh: THREE.Mesh;
  private readonly uniforms: {
    uTime: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uZenith: { value: THREE.Color };
    uHorizon: { value: THREE.Color };
    uSunColor: { value: THREE.Color };
    uGround: { value: THREE.Color };
  };

  constructor() {
    this.uniforms = {
      uTime: { value: 0 },
      // 与 Scene 主光方向一致（70,110,40），归一化后指向太阳
      uSunDir: { value: new THREE.Vector3(70, 110, 40).normalize() },
      // 白天：饱和蓝天顶 + 浅蓝白地平线 + 暖白太阳（旧值：0x3f8fd8 / 0xbfe0f5；本轮二次压蓝：0x2f6fb8 / 0xbcd9ec）
      uZenith: { value: new THREE.Color(0x1f5fa5) },
      uHorizon: { value: new THREE.Color(0x9ec8e6) },
      uSunColor: { value: new THREE.Color(0xfff4d6) },
      uGround: { value: new THREE.Color(0x8fa9b6) }, // 地平线以下远处地面色，与雾同色系
    };

    const material = new THREE.ShaderMaterial({
      vertexShader: skyVertex,
      fragmentShader: skyFragment,
      uniforms: this.uniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(600, 32, 24), material);
    this.mesh.renderOrder = -1;
    this.mesh.frustumCulled = false;
  }

  /** 每帧：推进时间并让天空球跟随相机，保证球心始终是相机 */
  update(dt: number, cameraPosition: THREE.Vector3): void {
    this.uniforms.uTime.value += dt;
    this.mesh.position.copy(cameraPosition);
  }
}
