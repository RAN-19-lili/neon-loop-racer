import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * GLB 资源加载器：一次性预加载所需模型并缓存。
 * Kenney Racing Kit 的 GLB 纹理以内嵌 bufferView 存储（无外部 uri），
 * 因此不需要额外拷贝 .bin 或贴图文件夹；所有文件已完整放在 public/models/。
 *
 * 每个模型加载后计算包围盒，摆放时把「底部中心」作为本地原点，
 * 这样沿样条定位时只需设置 position / yaw / scale，不必关心 Kenney 的导出偏移。
 */
export const USED_MODELS = [
  'grass',
  'roadStraight',
  'roadStart',
  'barrierRed',
  'barrierWhite',
  'barrierWall',
  'rail',
  'fenceStraight',
  'treeLarge',
  'treeSmall',
  'lightPostModern',
  'lightPostLarge',
  'grandStand',
  'grandStandCovered',
  'tent',
  'tentRoof',
  'billboard',
  'bannerTowerRed',
  'bannerTowerGreen',
  'flagCheckers',
  'pitsGarage',
  'pitsOffice',
  'overhead',
  'pylon',
  'radarEquipment',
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

  /** 取已归一化的几何体，供 InstancedMesh 批量渲染 */
  static instanced(name: ModelName): InstancedTemplate {
    const template = this.require(name);
    let mesh: THREE.Mesh | null = null;
    template.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh && !mesh) mesh = obj;
    });
    if (!mesh) throw new Error(`模型 ${name} 不含网格`);
    const source = mesh as THREE.Mesh;

    // 把模型内部的变换烘进几何体，保证实例矩阵直接对应世界位置
    template.scene.updateMatrixWorld(true);
    const geometry = source.geometry.clone();
    geometry.applyMatrix4(source.matrixWorld);
    geometry.translate(template.offset.x, template.offset.y, template.offset.z);

    return { geometry, material: source.material, size: template.size.clone() };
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
