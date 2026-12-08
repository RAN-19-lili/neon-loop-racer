import * as THREE from 'three';
import { buildProceduralCar, type ProceduralCar } from '../vehicle/ProceduralCar';

/**
 * 资源入口：玩家车由程序化几何生成；场景模型保留名称清单与旧调用签名，
 * 内部统一用不可见的单位占位体，避免旧的 Scenery 调用链因缺资源而中断。
 */
export const USED_MODELS = [
  // 地面 / 路面
  'grass',
  'roadStraight',
  'roadStart',
  'roadStartPositions',
  'roadCornerLargeSandInner',
  // 路缘 / 护栏
  'barrierRed',
  'barrierWhite',
  'barrierWall',
  'rail',
  'fenceStraight',
  'fenceCurved',
  // 赛道设施
  'overhead',
  'overheadRound',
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
  // 看台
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
  // 帐篷
  'tent',
  'tentLong',
  'tentRoof',
  // 玩家车占位名：真正的车由 buildProceduralCar() 生成
  'raceCarRed',
] as const;

export type ModelName = (typeof USED_MODELS)[number];

export const PLAYER_CAR: ModelName = 'raceCarRed';

export type { CarWheel } from '../vehicle/ProceduralCar';

/** 供 InstancedMesh 使用的占位几何模板。 */
export interface InstancedTemplate {
  geometry: THREE.BufferGeometry;
  material: THREE.Material | THREE.Material[];
  size: THREE.Vector3;
}

const PLACEHOLDER_SIZE = new THREE.Vector3(1, 1, 1);

/** 占位体底部中心作为本地原点，与旧 get() 的场景约定一致。 */
function placeholderGeometry(): THREE.BoxGeometry {
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  geometry.translate(0, 0.5, 0);
  return geometry;
}

/** 不可见占位材质：保留类型与尺寸信息，但不往场景里塞可见灰块。 */
function placeholderMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ color: 0x3a3f45, roughness: 0.85 });
  material.visible = false;
  return material;
}

export class AssetLoader {
  /** 已无外部资源需要预取，直接完成。 */
  static loadAll(): Promise<void> {
    return Promise.resolve();
  }

  /** 取一个可独立摆放的占位模型实例。 */
  static get(name: ModelName): THREE.Group {
    void name;
    const group = new THREE.Group();
    const mesh = new THREE.Mesh(placeholderGeometry(), placeholderMaterial());
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    group.add(mesh);
    return group;
  }

  /** 取供 InstancedMesh 批量渲染用的占位几何。 */
  static instanced(name: ModelName): InstancedTemplate {
    void name;
    return {
      geometry: placeholderGeometry(),
      material: placeholderMaterial(),
      size: PLACEHOLDER_SIZE.clone(),
    };
  }

  /** 取占位模型尺寸，保证旧 Scenery 的 height / size.y 缩放不除零。 */
  static size(name: ModelName): THREE.Vector3 {
    void name;
    return PLACEHOLDER_SIZE.clone();
  }

  /** 玩家车：完全程序化生成，保持 Vehicle.ts 的调用形状不变。 */
  static getCar(name: ModelName): ProceduralCar {
    void name;
    return buildProceduralCar();
  }
}
