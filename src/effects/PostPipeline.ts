import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

/**
 * 后处理管线：EffectComposer + RenderPass + UnrealBloomPass + OutputPass。
 * 图形学考点：多 pass 渲染、亮度阈值提取、高斯模糊叠加、色调映射输出。
 *
 * 白天场景阈值调高、强度收一档，只让自发光/高亮物（霓虹条、尾焰、车灯）溢出，
 * 避免整图发白。接入画质开关：低配只关闭 Bloom pass，保持同一渲染链路，避免
 * 直接渲染与后处理来回切换产生亮度跳变。
 */
export class PostPipeline {
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private bloomEnabled = true;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    width: number,
    height: number,
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));

    // strength 强度 / radius 半径 / threshold 阈值：白天场景保守设置
    this.bloom = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.33,  // strength：旧值 0.28，只托高亮物
      0.4,   // radius：光晕贴着高亮物扩散
      0.85,  // threshold：旧值 0.88，略收一点让霓虹/尾焰更跳
    );
    this.composer.addPass(this.bloom);
    // OutputPass 统一做 ACES 色调映射 + sRGB 输出，避免链路颜色偏差
    this.composer.addPass(new OutputPass());

    this.resize(width, height);
  }

  /** 画质开关：低配直接渲染，绕开 composer 的两个全屏 pass */
  setEnabled(enabled: boolean): void {
    this.bloomEnabled = enabled;
    this.bloom.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.bloomEnabled;
  }

  /** 答辩现场可调：强度 / 半径 / 阈值 */
  setParams(strength: number, radius: number, threshold: number): void {
    this.bloom.strength = strength;
    this.bloom.radius = radius;
    this.bloom.threshold = threshold;
  }

  /** renderer 像素比变化时同步 composer 内部缓冲，避免尺寸不一致导致闪屏 */
  setPixelRatio(pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
  }

  /** 只交给 composer 统一设置：它会按像素比同步每个 pass 的缓冲尺寸 */
  resize(width: number, height: number): void {
    this.composer.setSize(width, height);
  }

  render(): void {
    if (!this.bloomEnabled) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.composer.render();
  }
}
