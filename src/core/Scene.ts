import * as THREE from 'three';
import { Sky, TIME_PRESETS } from './Sky';
import { EnvCapture } from './EnvCapture';
import { PostPipeline } from '../effects/PostPipeline';
import type { MapTheme } from '../config/maps';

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
  private hemiLight!: THREE.HemisphereLight;
  private sunLight!: THREE.DirectionalLight;
  private fillLight!: THREE.DirectionalLight;
  private rimLight!: THREE.DirectionalLight;
  private lastWidth = 0;
  private lastHeight = 0;

  constructor(private readonly container: HTMLElement) {
    // 白天模式：雾/背景与天空预设同源，切换时段时不会脱节
    const env = TIME_PRESETS.day;
    this.scene.background = new THREE.Color(env.background);
    this.scene.fog = new THREE.FogExp2(env.fog, 0.0016);

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.lastWidth = width;
    this.lastHeight = height;

    // 透视投影相机：fov / 宽高比 / 近远裁剪面
    this.camera = new THREE.PerspectiveCamera(62, width / height, 0.1, 1200);
    this.camera.position.set(0, 9, 22);

    // WebGL 渲染器：限制像素比防止移动端掉帧
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(width, height);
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

    this.post = new PostPipeline(this.renderer, this.scene, this.camera, width, height);

    window.addEventListener('resize', this.handleResize);
    // iframe / 容器布局变化时只监听窗口尺寸可能漏掉，补一层容器观察
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(this.handleResize).observe(container);
    }
    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.handleContextRestored);
  }

  /** 半球光做环境补光，方向光做主光并投射动态阴影（白天：明亮自然光） */
  private setupLights(): void {
    // 任务 A 旧值：半球光 1.5 / 冷补光 0.45 / 轮廓光 0.35；主光暂留 3.0，先看预览再决定是否降到 2.7
    const env = TIME_PRESETS.day;
    const hemi = new THREE.HemisphereLight(env.hemiSky, env.hemiGround, 1.2);
    this.hemiLight = hemi;
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(env.sun, 3.0);
    this.sunLight = sun;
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
    this.fillLight = fill;
    this.scene.add(fill);
    // 反向轮廓光：与主光拉开角度，让车身从地面/背景里分离
    const rim = new THREE.DirectionalLight(0xffe8c8, 0.25);
    rim.position.set(-30, 25, 90);
    this.rimLight = rim;
    this.scene.add(rim);
  }

  /** 按地图主题同步天空、雾、背景与灯光，四图切换时氛围一致 */
  applyTheme(theme: MapTheme): void {
    this.sky.applyTheme(theme);
    this.scene.background = new THREE.Color(theme.fog);
    this.scene.fog = new THREE.FogExp2(theme.fog, theme.fogDensity);
    this.hemiLight.color.setHex(theme.skyBottom);
    this.hemiLight.groundColor.setHex(theme.fog);
    this.sunLight.color.setHex(0xfff4d6);
    this.fillLight.color.setHex(theme.skyTop);
    this.rimLight.color.setHex(theme.accent);
  }

  private handleResize = (): void => {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    // 容器尚未布局或尺寸未变时不重建 composer 缓冲，避免重复 resize 导致闪屏
    if (w <= 0 || h <= 0 || (w === this.lastWidth && h === this.lastHeight)) return;
    this.lastWidth = w;
    this.lastHeight = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.post.resize(w, h);
  };

  private handleContextLost = (event: Event): void => {
    // 阻止默认行为，浏览器才会在 GPU 恢复后触发 webglcontextrestored
    event.preventDefault();
  };

  private handleContextRestored = (): void => {
    // 上下文恢复后强制重建后处理缓冲，避免旧缓冲造成花屏
    this.lastWidth = 0;
    this.lastHeight = 0;
    this.handleResize();
  };

  /** 画质开关：同步像素比，高配启用 Bloom，低配仅关闭 Bloom pass */
  setBloomEnabled(enabled: boolean): void {
    this.post.setPixelRatio(this.renderer.getPixelRatio());
    this.post.setEnabled(enabled);
  }

  render(): void {
    // 始终走同一条 composer 链路；低画质只跳过 Bloom pass，避免渲染路径切换闪一下
    this.post.render();
  }
}
