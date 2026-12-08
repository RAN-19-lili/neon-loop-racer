import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GAME_CONFIG } from '../config/game';

/**
 * GLB 资源加载器：一次性预加载所需模型并缓存。
 * Kenney Racing Kit 的 GLB 纹理以内嵌 bufferView 存储（无外部 uri），
 * 因此不需要额外拷贝 .bin 或贴图文件夹；所有文件已完整放在 public/models/。
 *
 * 每个模型加载后计算包围盒，摆放时把「底部中心」作为本地原点，
 * 这样沿样条定位时只需设置 position / yaw / scale，不必关心 Kenney 的导出偏移。
 */
export const USED_MODELS = [
  // 地面 / 路面
  'grass',
  'roadStraight',
  'roadStart',
  'roadStartPositions',
  'roadCornerLargeSandInner', // 沙地缓冲区（Sample.png 弯道米黄地块）
  // 路缘 / 护栏
  'barrierRed',
  'barrierWhite',
  'barrierWall',
  'rail',
  'fenceStraight',
  'fenceCurved',
  // 赛道设施
  'overhead', // 门架
  'overheadRound', // 隧道拱门
  'overheadLights',
  'pylon',
  'billboard',
  'billboardLow',
  'bannerTowerRed',
  'bannerTowerGreen',
  'flagCheckers',
  'flagRed',
  'radarEquipment',
  // 树 / 灯
  'treeLarge',
  'treeSmall',
  'lightPostModern',
  'lightPostLarge',
  // 看台（Sample.png 弧形大看台 + 直排看台）
  'grandStand',
  'grandStandAwning',
  'grandStandCovered',
  'grandStandCoveredRound',
  'grandStandRound',
  // 维修站建筑群
  'pitsGarage',
  'pitsGarageCorner',
  'pitsOffice',
  'pitsOfficeCorner',
  // 帐篷（红/绿）
  'tent',
  'tentLong',
  'tentRoof',
  // 玩家车模型：只预加载当前使用的这一辆。
  // 其余 zuujis CC0 赛车（bluehour / broadside / longnote / quickstep /
  // skipjack / windshift）共约 4MB，留作备份但不预加载：冷启动时它们会和赛道
  // 素材抢带宽，导致装饰模型超时变成灰色占位方块。
  'raceCarRed',
] as const;

export type ModelName = (typeof USED_MODELS)[number];

/**
 * 玩家车型号：改这一个值即可换车，不满意改回 'raceCarRed' 即恢复原车。
 * 六辆 zuujis 车均为 CC0，米单位、+Z 朝前、y=0 轮胎接地，已归一化到同一尺度。
 */
export const PLAYER_CAR: ModelName = 'raceCarRed';

/** 组装成品车轮子的槽位（每组含轮胎/轮毂多个 primitive） */
export interface CarWheel {
  group: THREE.Group;
  /** 轮心在车身本地坐标系中的位置，供 pivot 定位 */
  center: THREE.Vector3;
}

interface Template {
  scene: THREE.Group;
  size: THREE.Vector3;
  offset: THREE.Vector3; // 把包围盒底部中心移到本地原点的补偿量
}

/** 供 InstancedMesh 使用的几何体模板（已归一化到原点） */
export interface InstancedTemplate {
  geometry: THREE.BufferGeometry;
  material: THREE.Material | THREE.Material[];
  size: THREE.Vector3;
}

export class AssetLoader {
  private static templates = new Map<ModelName, Template>();
  private static loadPromise: Promise<void> | null = null;

  /** 预加载所有模型（幂等，重复调用返回同一个 Promise） */
  static loadAll(): Promise<void> {
    if (this.loadPromise) return this.loadPromise;

    const loader = new GLTFLoader();
    // 冷启动时线上 CDN 可能瞬时慢：给足时间并在超时/失败后重试一次，
    // 避免赛道/建筑被换成灰色占位方块（截图里那些巨型灰块就是这么来的）。
    const loadOne = (name: ModelName, attempt: number): Promise<void> =>
      new Promise<void>((resolve) => {
        const timeoutMs = name === PLAYER_CAR ? 60000 : 30000;
        let done = false;
        const complete = (next?: Promise<void>) => {
          if (done) return;
          done = true;
          resolve(next ?? Promise.resolve());
        };
        const timer = window.setTimeout(() => {
          console.warn(`模型 ${name} 第 ${attempt + 1} 次加载超时`);
          complete(attempt === 0 ? loadOne(name, 1) : undefined);
        }, timeoutMs);
        loader.load(
          // 相对 BASE_URL（vite base='./'）：本地根路径与线上子路径部署都能正确解析，
          // 避免硬编码 '/models/' 在静态托管子目录下被解析到域名根导致 404。
          `${import.meta.env.BASE_URL}models/${name}.glb`,
          (gltf) => {
            window.clearTimeout(timer);
            if (done) return;
            const scene = gltf.scene;
            scene.traverse((obj) => {
              if (obj instanceof THREE.Mesh) {
                obj.castShadow = true;
                obj.receiveShadow = true;
              }
            });
            const box = new THREE.Box3().setFromObject(scene);
            const center = box.getCenter(new THREE.Vector3());
            const size = box.getSize(new THREE.Vector3());
            this.templates.set(name, {
              scene,
              size,
              offset: new THREE.Vector3(-center.x, -box.min.y, -center.z),
            });
            complete();
          },
          undefined,
          (error) => {
            window.clearTimeout(timer);
            if (done) return;
            console.warn(`模型 ${name} 加载失败: ${String(error)}`);
            complete(attempt === 0 ? loadOne(name, 1) : undefined);
          },
        );
      });

    const names = Array.from(new Set<ModelName>([...USED_MODELS, PLAYER_CAR]));
    this.loadPromise = Promise.all(names.map((name) => loadOne(name, 0))).then(
      () => undefined,
    );
    return this.loadPromise;
  }

  /**
   * 取一个可独立摆放的模型实例（外层 Group 原点 = 模型底部中心）。
   * 注意：Kenney 的偏移是节点 position，若直接放在 inner 上，外部 scale 会连带
   * 放大偏移导致模型跑位。因此把偏移烘进几何体，保证 scale 只缩放模型本身。
   */
  static get(name: ModelName): THREE.Group {
    const template = this.require(name);
    const wrapper = new THREE.Group();
    const inner = template.scene.clone(true);
    inner.updateMatrixWorld(true);
    inner.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const geometry = obj.geometry.clone();
        geometry.applyMatrix4(obj.matrixWorld);
        geometry.translate(template.offset.x, template.offset.y, template.offset.z);
        obj.geometry = geometry;
        obj.position.set(0, 0, 0);
        obj.rotation.set(0, 0, 0);
        obj.scale.set(1, 1, 1);
      }
    });
    wrapper.add(inner);
    return wrapper;
  }

  /**
   * 取已归一化的几何体，供 InstancedMesh 批量渲染。
   * 注意：Kenney 的路面块是「一个 mesh 多个 primitive」，GLTFLoader 会加载成
   * 带 geometry.groups 的 Mesh + 材质数组（如 roadStraight 有草边/灰边/深灰路面
   * 三种材质）。必须完整保留 groups 与材质数组，否则整块路会被染成第一种颜色。
   */
  static instanced(name: ModelName): InstancedTemplate {
    const template = this.require(name);
    template.scene.updateMatrixWorld(true);

    // GLTFLoader 会把「一个 mesh 多个 primitive」拆成多个子 Mesh，
    // 每个子 Mesh 一种材质（如 roadStraight = 草边/灰边/深灰路面 3 个）。
    // 必须把它们的几何体合并成一个带 groups 的 geometry，并按顺序返回材质数组，
    // InstancedMesh 才能逐组用对应材质渲染。
    const parts: THREE.Mesh[] = [];
    template.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) parts.push(obj);
    });
    if (parts.length === 0) throw new Error(`模型 ${name} 不含网格`);

    const geometries = parts.map((part) => {
      const g = part.geometry.clone();
      g.applyMatrix4(part.matrixWorld);
      g.translate(template.offset.x, template.offset.y, template.offset.z);
      // 统一属性集，避免 mergeGeometries 因属性不一致失败
      const keep = ['position', 'normal', 'uv'];
      for (const key of Object.keys(g.attributes)) {
        if (!keep.includes(key)) g.deleteAttribute(key);
      }
      return g;
    });

    const merged = mergeGeometries(geometries, true);
    if (!merged) throw new Error(`模型 ${name} 几何体合并失败`);
    const materials = parts.flatMap((part) =>
      Array.isArray(part.material) ? part.material : [part.material],
    );
    const material: THREE.Material | THREE.Material[] =
      materials.length === 1 ? materials[0] : materials;

    return { geometry: merged, material, size: template.size.clone() };
  }

  /**
   * 取玩家车模型：按 GLB 节点名拆出车身与四个轮子，烘进本地几何体并归一化。
   *
   * 归一化三步（保证与原来的程序化车尺度/朝向一致，物理碰撞盒无需改）：
   *   1. 模型车头朝 +Z，绕 Y 翻转 180° → 车头朝 -Z（与 Vehicle 的 forward 一致）；
   *   2. 整车放大约 2.67 倍 → 车长 3.6m、轮径 0.38m，与 GAME_CONFIG.vehicle 对齐；
   *   3. 下移使轮胎底落在本地 y=-0.6（rideHeight 0.6 时正好接地）。
   *
   * 车身 3 个 primitive（黑件/红漆/玻璃）各自保留材质，Vehicle 会给红漆组
   * 套自定义车漆 shader（Q1 图形学考点）；轮子每组保留独立对象供转向/滚动动画。
   */
  static getCar(name: ModelName): {
    body: THREE.Mesh[];
    wheels: Record<'frontLeft' | 'frontRight' | 'backLeft' | 'backRight', CarWheel>;
  } {
    const template = this.require(name);
    const scene = template.scene;
    scene.updateMatrixWorld(true);

    // 目标尺度：车长对齐碰撞盒全长（半长 1.8 → 全长 3.6m）
    const targetLength = 1.8 * 2;
    const box = new THREE.Box3().setFromObject(scene);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const scale = targetLength / size.z;

    // 整车居中 → 缩放 → 翻转车头 → 下移到轮胎接地高度
    const bake = new THREE.Matrix4()
      .makeTranslation(-center.x, -box.min.y, -center.z)
      .premultiply(new THREE.Matrix4().makeScale(scale, scale, scale))
      .premultiply(new THREE.Matrix4().makeRotationY(Math.PI))
      .premultiply(new THREE.Matrix4().makeTranslation(0, -GAME_CONFIG.vehicle.rideHeight, 0));

    const body: THREE.Mesh[] = [];
    const wheelParts: Record<string, { objects: THREE.Mesh[]; center: THREE.Vector3 }> = {};
    // 玩家要求：车轮整体改黑（原 Kenney 轮胎 #8d8d8d、轮毂 #f9f9fb 都太亮）
    const blackTire = new THREE.MeshStandardMaterial({ color: 0x0a0c10, roughness: 0.95, metalness: 0.0 });
    const blackRim = new THREE.MeshStandardMaterial({ color: 0x171b22, roughness: 0.6, metalness: 0.35 });

    scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const nodeName = obj.name;
      const geometry = obj.geometry.clone();
      geometry.applyMatrix4(obj.matrixWorld);
      // 烘偏移时只用 position/normal/uv，避免不同 primitive 属性集不一致
      const keep = ['position', 'normal', 'uv'];
      for (const key of Object.keys(geometry.attributes)) {
        if (!keep.includes(key)) geometry.deleteAttribute(key);
      }
      geometry.applyMatrix4(bake);
      const mesh = new THREE.Mesh(geometry, obj.material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      // 轮子命名兼容两套：Kenney「frontLeft/backRight」与 zuujis「wheel_fl/wheel_rr」
      const low = nodeName.toLowerCase();
      const isWheel = /wheel/i.test(nodeName);
      if (isWheel) {
        // 轮胎与轮毂统一换成黑色（轮胎更哑光、轮毂略带金属反光形成层次）
        const mat = mesh.material as THREE.MeshStandardMaterial;
        const rim = mat.name === 'grey' || mat.name === 'rim' || mat.name === 'chrome';
        mesh.material = rim ? blackRim : blackTire;
        const key = /frontleft|wheel_fl/.test(low) ? 'frontLeft'
          : /frontright|wheel_fr/.test(low) ? 'frontRight'
          : /backleft|wheel_rl/.test(low) ? 'backLeft'
          : 'backRight';
        (wheelParts[key] ??= { objects: [], center: new THREE.Vector3() }).objects.push(mesh);
      } else {
        body.push(mesh);
      }
    });

    // 每个轮子的几何体以轮心为原点，group 挂到 pivot/spinner 上即可原地滚动
    const wheels = {} as Record<'frontLeft' | 'frontRight' | 'backLeft' | 'backRight', CarWheel>;
    for (const [key, part] of Object.entries(wheelParts)) {
      const wheelBox = new THREE.Box3();
      part.objects.forEach((m) => wheelBox.union(new THREE.Box3().setFromBufferAttribute(
        m.geometry.getAttribute('position') as THREE.BufferAttribute,
      )));
      const wheelCenter = wheelBox.getCenter(new THREE.Vector3());
      const group = new THREE.Group();
      for (const mesh of part.objects) {
        mesh.geometry.translate(-wheelCenter.x, -wheelCenter.y, -wheelCenter.z);
        group.add(mesh);
      }
      wheels[key as keyof typeof wheels] = { group, center: wheelCenter };
    }

    const required = ['frontLeft', 'frontRight', 'backLeft', 'backRight'];
    if (required.some((k) => !wheels[k as keyof typeof wheels])) {
      throw new Error(`玩家车模型 ${name} 轮子节点解析不完整: ${Object.keys(wheelParts).join(',')}`);
    }
    return { body, wheels };
  }

  static size(name: ModelName): THREE.Vector3 {
    return this.require(name).size.clone();
  }

  private static require(name: ModelName): Template {
    const template = this.templates.get(name);
    if (template) return template;
    // 玩家车必须在场，不能占位
    if (name === PLAYER_CAR) throw new Error(`玩家车模型 ${name} 尚未加载`);
    // 装饰模型最终仍失败：只保留不可见的 1×1×1 几何体，让场景少个摆件即可。
    // 绝不能渲染这个方块——调用方会按目标高度放大它，线上就变成巨型灰块。
    console.warn(`模型 ${name} 缺失，已跳过该摆件`);
    const placeholder = new THREE.Group();
    const fallback = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0x3a3f45 }),
    );
    fallback.visible = false;
    placeholder.add(fallback);
    return {
      scene: placeholder,
      size: new THREE.Vector3(1, 1, 1),
      offset: new THREE.Vector3(0, 0.5, 0),
    };
  }
}
