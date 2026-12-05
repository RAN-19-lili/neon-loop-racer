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
 * 避免整图发白。接入画质开关：低配关闭 Bloom，回退直接 renderer.render。
 */
export class PostPipeline {
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private enabled = true;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
  ) {
    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));

    // strength 强度 / radius 半径 / threshold 阈值：白天场景保守设置
    this.bloom = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      0.28,  // strength：白天场景收一档，避免整图发白
      0.4,   // radius：光晕贴着高亮物扩散
      0.88,  // threshold：自发光霓虹/尾焰溢出，普通路面/天空/草地不参与
    );
    this.composer.addPass(this.bloom);
    // OutputPass 统一做 ACES 色调映射 + sRGB 输出，避免链路颜色偏差
    this.composer.addPass(new OutputPass());

    this.resize(window.innerWidth, window.innerHeight);
  }

  /** 画质开关：低配关闭 Bloom 走直接渲染 */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** 答辩现场可调：强度 / 半径 / 阈值 */
  setParams(strength: number, radius: number, threshold: number): void {
    this.bloom.strength = strength;
    this.bloom.radius = radius;
    this.bloom.threshold = threshold;
  }

  resize(width: number, height: number): void {
    this.composer.setSize(width, height);
    this.bloom.setSize(width, height);
  }

  render(): void {
    if (this.enabled) this.composer.render();
    else throw new Error('PostPipeline.render called while disabled');
  }
}
