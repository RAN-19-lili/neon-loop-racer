import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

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
] as const;

export type ModelName = (typeof USED_MODELS)[number];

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
    this.loadPromise = Promise.all(
      USED_MODELS.map(
        (name) =>
          new Promise<void>((resolve, reject) => {
            loader.load(
              `/models/${name}.glb`,
              (gltf) => {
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
                resolve();
              },
              undefined,
              (error) => reject(new Error(`加载模型 ${name} 失败: ${String(error)}`)),
            );
          }),
      ),
    ).then(() => undefined);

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

  static size(name: ModelName): THREE.Vector3 {
    return this.require(name).size.clone();
  }

  private static require(name: ModelName): Template {
    const template = this.templates.get(name);
    if (!template) throw new Error(`模型 ${name} 尚未加载`);
    return template;
  }
}
