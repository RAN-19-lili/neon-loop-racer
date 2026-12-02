import * as THREE from 'three';

/**
 * 场景 / 相机 / 渲染器 / 灯光 / 时钟 的统一入口。
 * 对应图形学考点：透视投影、视图变换、光照模型、阴影贴图。
 */
export class SceneCore {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly clock = new THREE.Clock();

  constructor(private readonly container: HTMLElement) {
    // 背景与雾：低模异星夜色
    this.scene.background = new THREE.Color(0x070914);
    this.scene.fog = new THREE.FogExp2(0x070914, 0.005);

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
    this.renderer.toneMappingExposure = 1.25;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.setupLights();
    this.setupGroundGrid();

    window.addEventListener('resize', this.handleResize);
  }

  /** 半球光做环境补光，方向光做主光并投射动态阴影 */
  private setupLights(): void {
    const hemi = new THREE.HemisphereLight(0x9fc7ff, 0x080a1c, 1.15);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xffffff, 1.8);
    sun.position.set(70, 110, 40);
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
  }

  /** 远景网格：给空旷场景一个空间参照，后续可替换为星云 shader */
  private setupGroundGrid(): void {
    const grid = new THREE.GridHelper(800, 80, 0x1d4a6b, 0x112338);
    grid.position.y = -0.04;
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.55;
    this.scene.add(grid);
  }

  private handleResize = (): void => {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}
