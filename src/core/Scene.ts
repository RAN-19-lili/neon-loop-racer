import * as THREE from 'three';
import { Sky, TIME_PRESETS } from './Sky';
import { EnvCapture } from './EnvCapture';
import { PostPipeline } from '../effects/PostPipeline';

/**
 * 场景 / 相机 / 渲染器 / 灯光 / 时钟 的统一入口。
 * 对应图形学考点：透视投影、视图变换、光照模型、阴影贴图。
 */
export class SceneCore {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly clock = new THREE.Clock();
  readonly sky = new Sky();
  private readonly post: PostPipeline;

  constructor(private readonly container: HTMLElement) {
    // 白天模式：雾/背景与天空预设同源，切换时段时不会脱节
    const env = TIME_PRESETS.day;
    this.scene.background = new THREE.Color(env.background);
    this.scene.fog = new THREE.FogExp2(env.fog, 0.0016);

    // 透视投影相机：fov / 宽高比 / 近远裁剪面
    this.camera = new THREE.PerspectiveCamera(
      62,
      container.clientWidth / container.clientHeight,
      0.1,
      1200,
    );
    this.camera.position.set(0, 9, 22);

    // WebGL 渲染器：限制像素比防止移动端掉帧
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08; // 任务 A 降亮：旧值 1.20
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.setupLights();
    // 大气天空穹顶：核心图形学考点，替换纯色夜空背景
    this.scene.add(this.sky.mesh);
    // 一次性把天空烘成 CubeTexture，供车漆 shader 做真实环境反射
    EnvCapture.capture(this.renderer, this.sky.mesh);

    this.post = new PostPipeline(this.renderer, this.scene, this.camera);

    window.addEventListener('resize', this.handleResize);
  }

  /** 半球光做环境补光，方向光做主光并投射动态阴影（白天：明亮自然光） */
  private setupLights(): void {
    // 任务 A 旧值：半球光 1.5 / 冷补光 0.45 / 轮廓光 0.35；主光暂留 3.0，先看预览再决定是否降到 2.7
    const env = TIME_PRESETS.day;
    const hemi = new THREE.HemisphereLight(env.hemiSky, env.hemiGround, 1.2);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(env.sun, 3.0);
    sun.position.set(...env.sunDir);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -200;
    sun.shadow.camera.right = 200;
    sun.shadow.camera.top = 200;
    sun.shadow.camera.bottom = -200;
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 400;
    sun.shadow.bias = -0.0004;
    this.scene.add(sun);

    // 弱冷色补光：勾出背光侧轮廓，强度克制避免冲淡白天场景
    const fill = new THREE.DirectionalLight(0x9fc4ff, 0.30);
    fill.position.set(-70, 45, -60);
    this.scene.add(fill);
    // 反向轮廓光：与主光拉开角度，让车身从地面/背景里分离
    const rim = new THREE.DirectionalLight(0xffe8c8, 0.25);
    rim.position.set(-30, 25, 90);
    this.scene.add(rim);
  }

  private handleResize = (): void => {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.post.resize(w, h);
  };

  /** 画质开关：高配启用 Bloom，低配回退直接渲染 */
  setBloomEnabled(enabled: boolean): void {
    this.post.setEnabled(enabled);
  }

  render(): void {
    // Bloom 由 PostPipeline 内部判断开关；关闭时直接调 renderer 避免 composer 开销
    if (this.post.isEnabled()) this.post.render();
    else this.renderer.render(this.scene, this.camera);
  }
}
