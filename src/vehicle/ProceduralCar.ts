import * as THREE from 'three';
import { GAME_CONFIG } from '../config/game';

/** 单个轮子：group 的几何体以轮心为原点，center 是车身本地坐标中的轮心位置。 */
export interface CarWheel {
  group: THREE.Group;
  center: THREE.Vector3;
}

/** Vehicle.ts 直接消费的程序化赛车形状。 */
export interface ProceduralCar {
  body: THREE.Mesh[];
  wheels: Record<'frontLeft' | 'frontRight' | 'backLeft' | 'backRight', CarWheel>;
}

type Point2 = readonly [number, number];

/** 由二维点列构造侧面轮廓。局部 u 正方向稍后映射到车辆前方 -Z。 */
function polygon(points: readonly Point2[]): THREE.Shape {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo(points[i][0], points[i][1]);
  }
  shape.closePath();
  return shape;
}

/**
 * 将 XY 平面轮廓沿车宽挤出。
 * rotateY(PI/2) 后：shape 的 +u → 世界 -Z（车头），挤出轴 → 世界 X（车宽）。
 */
function extrudeAcrossWidth(shape: THREE.Shape, width: number, bevel: number): THREE.ExtrudeGeometry {
  const depth = Math.max(width - bevel * 2, 0.001);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel * 0.8,
    bevelSegments: 3,
    curveSegments: 14,
  });
  geometry.translate(0, 0, -depth / 2);
  geometry.rotateY(Math.PI / 2);
  geometry.computeVertexNormals();
  return geometry;
}

/** 低趴车身侧面：带前后轮拱，车头在 +u（世界 -Z）。 */
function createBodyShape(): THREE.Shape {
  const shape = new THREE.Shape();
  shape.moveTo(-1.66, -0.32);
  shape.lineTo(-1.54, -0.37);
  shape.quadraticCurveTo(-1.10, 0.70, -0.66, -0.37); // 后轮拱
  shape.lineTo(0.66, -0.37);
  shape.quadraticCurveTo(1.10, 0.70, 1.54, -0.37); // 前轮拱
  shape.lineTo(1.66, -0.32);
  shape.quadraticCurveTo(1.74, -0.26, 1.72, -0.10);
  shape.lineTo(1.60, 0.12);
  shape.quadraticCurveTo(1.22, 0.26, 0.62, 0.30);
  shape.lineTo(-0.42, 0.34);
  shape.lineTo(-1.28, 0.30);
  shape.quadraticCurveTo(-1.66, 0.28, -1.72, 0.08);
  shape.lineTo(-1.70, -0.18);
  shape.quadraticCurveTo(-1.68, -0.28, -1.66, -0.32);
  shape.closePath();
  return shape;
}

/** 座舱玻璃轮廓：前风挡低趴、后部下滑。 */
function createCabinShape(): THREE.Shape {
  return polygon([
    [0.72, 0.30],
    [0.06, 0.75],
    [-0.86, 0.78],
    [-1.42, 0.32],
    [-1.12, 0.28],
    [0.36, 0.27],
  ]);
}

const TIRE_WIDTH = 0.28;

/** 造一个轮胎/轮毂/辐条都在原点附近的轮组， spinner 绕 X 轴即可原地滚动。 */
function createWheel(
  radius: number,
  tireMaterial: THREE.Material,
  rimMaterial: THREE.Material,
  hubMaterial: THREE.Material,
): THREE.Group {
  const group = new THREE.Group();

  const tireGeometry = new THREE.CylinderGeometry(radius, radius, TIRE_WIDTH, 24, 1);
  tireGeometry.rotateZ(Math.PI / 2); // 圆柱轴 Y → X
  const tire = new THREE.Mesh(tireGeometry, tireMaterial);
  tire.castShadow = true;
  tire.receiveShadow = true;
  group.add(tire);

  const rimGeometry = new THREE.CylinderGeometry(radius * 0.66, radius * 0.66, TIRE_WIDTH + 0.02, 20);
  rimGeometry.rotateZ(Math.PI / 2);
  const rim = new THREE.Mesh(rimGeometry, rimMaterial);
  rim.castShadow = true;
  group.add(rim);

  const hubGeometry = new THREE.CylinderGeometry(radius * 0.2, radius * 0.2, TIRE_WIDTH + 0.06, 12);
  hubGeometry.rotateZ(Math.PI / 2);
  group.add(new THREE.Mesh(hubGeometry, hubMaterial));

  const faceX = TIRE_WIDTH / 2 + 0.014;
  for (const side of [-1, 1]) {
    const ringGeometry = new THREE.TorusGeometry(radius * 0.62, 0.024, 8, 24);
    ringGeometry.rotateY(Math.PI / 2); // 环面法线 Z → X
    ringGeometry.translate(side * faceX, 0, 0);
    group.add(new THREE.Mesh(ringGeometry, rimMaterial));

    const spokeGeometry = new THREE.BoxGeometry(0.045, 0.06, radius * 1.02);
    for (let i = 0; i < 5; i++) {
      const spoke = new THREE.Mesh(spokeGeometry, rimMaterial);
      spoke.rotation.x = (i * Math.PI) / 5;
      spoke.position.x = side * faceX;
      group.add(spoke);
    }
  }

  return group;
}

/**
 * 程序化低趴赛车：车长约 3.6m、车宽约 1.8m，车头朝 -Z，车尾朝 +Z。
 * 车身与玻璃使用指定材质名，Vehicle.buildMesh() 会按名字替换为自定义 shader。
 */
export function buildProceduralCar(): ProceduralCar {
  const paint = new THREE.MeshStandardMaterial({
    color: 0xe0262b,
    metalness: 0.55,
    roughness: 0.28,
  });
  paint.name = 'red';

  const glass = new THREE.MeshStandardMaterial({
    color: 0x0c1220,
    metalness: 0.9,
    roughness: 0.06,
  });
  glass.name = 'glass';

  const accent = new THREE.MeshStandardMaterial({
    color: 0xffc93a,
    metalness: 0.5,
    roughness: 0.35,
  });
  accent.name = 'accent';

  const carbon = new THREE.MeshStandardMaterial({ color: 0x15171c, roughness: 0.7 });
  carbon.name = 'dark';

  const tireMaterial = new THREE.MeshStandardMaterial({ color: 0x0a0c10, roughness: 0.95 });
  tireMaterial.name = 'tire';
  const rimMaterial = new THREE.MeshStandardMaterial({
    color: 0x30363f,
    metalness: 0.8,
    roughness: 0.3,
  });
  rimMaterial.name = 'rim';
  const hubMaterial = new THREE.MeshStandardMaterial({
    color: 0xd9d9d9,
    metalness: 0.85,
    roughness: 0.25,
  });
  hubMaterial.name = 'hub';

  const headlight = new THREE.MeshStandardMaterial({
    color: 0xf2f8ff,
    emissive: 0xbfe9ff,
    emissiveIntensity: 2.6,
    roughness: 0.2,
  });
  headlight.name = 'headlight';
  const taillight = new THREE.MeshStandardMaterial({
    color: 0xff2030,
    emissive: 0xff1020,
    emissiveIntensity: 3.2,
    roughness: 0.25,
  });
  taillight.name = 'taillight';
  const neon = new THREE.MeshStandardMaterial({
    color: 0x00e5ff,
    emissive: 0x00b8d4,
    emissiveIntensity: 2.2,
    roughness: 0.3,
  });
  neon.name = 'neon';

  const body: THREE.Mesh[] = [];
  const addBody = (mesh: THREE.Mesh, castShadow = true): THREE.Mesh => {
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    body.push(mesh);
    return mesh;
  };

  // 主车身 + 座舱玻璃
  addBody(new THREE.Mesh(extrudeAcrossWidth(createBodyShape(), 1.56, 0.09), paint));
  addBody(new THREE.Mesh(extrudeAcrossWidth(createCabinShape(), 1.18, 0.06), glass));

  // 侧裙：车身两侧下沉，压低视觉重心
  for (const side of [-1, 1]) {
    const skirt = addBody(new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.16, 2.5), accent));
    skirt.position.set(side * 0.79, -0.29, 0);

    const strip = addBody(new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.04, 2.0), neon), false);
    strip.position.set(side * 0.80, -0.22, -0.05);
  }

  // 前唇、格栅与引擎盖条纹（车头 -Z）
  const splitter = addBody(new THREE.Mesh(new THREE.BoxGeometry(1.50, 0.08, 0.32), carbon));
  splitter.position.set(0, -0.34, -1.62);

  const grille = addBody(new THREE.Mesh(new THREE.BoxGeometry(1.00, 0.14, 0.08), carbon), false);
  grille.position.set(0, -0.16, -1.75);

  for (const x of [-0.18, 0.18]) {
    const stripe = addBody(new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.02, 0.85), accent), false);
    stripe.position.set(x, 0.31, -1.05);
    stripe.rotation.x = -0.08;
  }

  const roofStripe = addBody(new THREE.Mesh(new THREE.BoxGeometry(0.20, 0.02, 1.20), accent), false);
  roofStripe.position.set(0, 0.79, -0.30);
  roofStripe.rotation.x = 0.03;

  // 尾翼与支柱（车尾 +Z）
  const wing = addBody(new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.08, 0.42), accent));
  wing.position.set(0, 0.62, 1.62);
  wing.rotation.x = -0.12;

  for (const x of [-0.58, 0.58]) {
    const post = addBody(new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.42, 0.16), carbon));
    post.position.set(x, 0.42, 1.62);
  }
  for (const x of [-0.84, 0.84]) {
    const plate = addBody(new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.26, 0.50), paint));
    plate.position.set(x, 0.64, 1.62);
  }

  // 灯组：前大灯 + 贯穿式尾灯
  for (const x of [-0.52, 0.52]) {
    const lamp = addBody(new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.11, 0.10), headlight), false);
    lamp.position.set(x, 0.06, -1.72);
    lamp.rotation.x = 0.32;
  }
  const tailBar = addBody(new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.07, 0.08), taillight), false);
  tailBar.position.set(0, 0.14, 1.72);
  for (const x of [-0.68, 0.68]) {
    const lamp = addBody(new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.16, 0.08), taillight), false);
    lamp.position.set(x, 0.12, 1.73);
  }

  // 后扩散器与排气
  const diffuser = addBody(new THREE.Mesh(new THREE.BoxGeometry(1.40, 0.14, 0.28), carbon));
  diffuser.position.set(0, -0.30, 1.64);
  for (const x of [-0.38, 0.38]) {
    const exhaust = addBody(new THREE.Mesh(
      new THREE.CylinderGeometry(0.09, 0.11, 0.26, 12, 1, true),
      rimMaterial,
    ));
    exhaust.rotation.x = Math.PI / 2;
    exhaust.position.set(x, -0.22, 1.78);
  }

  // 四轮：轮心 y = -rideHeight + wheelRadius，轮底正好落在 y≈-0.6。
  const radius = GAME_CONFIG.vehicle.wheelRadius;
  const wheelY = -GAME_CONFIG.vehicle.rideHeight + radius;
  const halfTrack = 0.76;
  const frontZ = -1.12;
  const rearZ = 1.12;
  const makeWheelAt = (x: number, z: number): CarWheel => ({
    group: createWheel(radius, tireMaterial, rimMaterial, hubMaterial),
    center: new THREE.Vector3(x, wheelY, z),
  });

  return {
    body,
    wheels: {
      frontLeft: makeWheelAt(-halfTrack, frontZ),
      frontRight: makeWheelAt(halfTrack, frontZ),
      backLeft: makeWheelAt(-halfTrack, rearZ),
      backRight: makeWheelAt(halfTrack, rearZ),
    },
  };
}
