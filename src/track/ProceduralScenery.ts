import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { MapTheme } from '../config/maps';
import {
  getBillboardTexture,
  getBoostPadTexture,
  getCheckerTexture,
  getCurbTexture,
  getFacadeTexture,
  getGroundTexture,
  getRoadTexture,
  getSoftDotTexture,
  getTextTexture,
  getWallTexture,
  scaleFacadeUV,
} from '../core/ProceduralTextures';
import { generate } from '../cyber/gen/index';
import { MaterialLib, PALETTES, shared, type PaletteName } from '../cyber/gen/materials';
import { pbr } from '../cyber/gen/textures';
import type { BuildingType, Params } from '../cyber/gen/types';
import { createSteam } from '../cyber/engine/steam';
import { applySnowGroundShader } from '../effects/SnowGround';

/** 与 Track 解耦的只读赛道视图，避免 ProceduralScenery ↔ Track 循环依赖。 */
export interface TrackLike {
  samples: ReadonlyArray<{ point: THREE.Vector3; tangent: THREE.Vector3 }>;
  getPointAt(t: number): { point: THREE.Vector3; tangent: THREE.Vector3 };
  length: number;
  width: number;
}

export interface ProceduralSceneryResult {
  group: THREE.Group;
  update(dt: number): void;
  dispose(): void;
  /** 分帧构建的布景是否已全部生成完毕 */
  readonly ready: boolean;
}

type Random = () => number;
type DynamicUpdater = (dt: number, time: number) => void;

const UP = new THREE.Vector3(0, 1, 0);
const TAU = Math.PI * 2;

function mulberry32(seed: number): Random {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** 收集本次构建独占的资源；缓存纹理不在此列，dispose 时不会误删共享贴图。 */
class ResourceBag {
  readonly geometries = new Set<THREE.BufferGeometry>();
  readonly materials = new Set<THREE.Material>();
  readonly textures = new Set<THREE.Texture>();

  geo<T extends THREE.BufferGeometry>(geometry: T): T {
    this.geometries.add(geometry);
    return geometry;
  }

  mat<T extends THREE.Material>(material: T): T {
    this.materials.add(material);
    return material;
  }

  tex<T extends THREE.Texture>(texture: T): T {
    this.textures.add(texture);
    return texture;
  }

  dispose(): void {
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
    for (const texture of this.textures) texture.dispose();
    this.geometries.clear();
    this.materials.clear();
    this.textures.clear();
  }
}

/** 同一构建内按 key 复用材质，保证合批后 draw call 数量低。 */
class MaterialLibrary {
  private readonly cache = new Map<string, THREE.Material>();

  constructor(private readonly resources: ResourceBag) {}

  get<T extends THREE.Material>(key: string, factory: () => T): T {
    const existing = this.cache.get(key);
    if (existing) return existing as T;
    const material = this.resources.mat(factory());
    this.cache.set(key, material);
    return material;
  }
}

function std(
  lib: MaterialLibrary,
  key: string,
  color: number,
  options: THREE.MeshStandardMaterialParameters = {},
): THREE.MeshStandardMaterial {
  return lib.get(key, () => new THREE.MeshStandardMaterial({ color, roughness: 0.82, ...options }));
}

function glow(
  lib: MaterialLibrary,
  key: string,
  color: number,
  intensity = 1.4,
): THREE.MeshStandardMaterial {
  return lib.get(key, () => new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: intensity,
    roughness: 0.4,
  }));
}

const prepCache = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();

/** 统一属性布局，保证 mergeGeometries 能合并不同种类的程序化几何。 */
function prepBase(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const cached = prepCache.get(geometry);
  if (cached) return cached;
  const prepared = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  for (const name of Object.keys(prepared.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') prepared.deleteAttribute(name);
  }
  if (!prepared.getAttribute('normal')) prepared.computeVertexNormals();
  if (!prepared.getAttribute('uv')) {
    const count = prepared.getAttribute('position').count;
    prepared.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
  }
  prepared.clearGroups();
  prepCache.set(geometry, prepared);
  return prepared;
}

function mergeParts(parts: THREE.BufferGeometry[], resources: ResourceBag): THREE.BufferGeometry {
  const prepared = parts.map((part) => prepBase(part).clone());
  const merged = mergeGeometries(prepared, false);
  for (const geometry of prepared) geometry.dispose();
  if (!merged) throw new Error('ProceduralScenery: unable to merge geometry parts');
  merged.computeBoundingSphere();
  return resources.geo(merged);
}

/** 静态几何合批器：按材质分组，最终每个材质只产生一个 Mesh。 */
class GeometryBatch {
  private readonly groups = new Map<string, { material: THREE.Material; geometries: THREE.BufferGeometry[] }>();

  constructor(private readonly resources: ResourceBag) {}

  add(geometry: THREE.BufferGeometry, material: THREE.Material, matrix: THREE.Matrix4): void {
    const transformed = prepBase(geometry).clone();
    transformed.applyMatrix4(matrix);
    let group = this.groups.get(material.uuid);
    if (!group) {
      group = { material, geometries: [] };
      this.groups.set(material.uuid, group);
    }
    group.geometries.push(transformed);
  }

  build(parent: THREE.Group): void {
    for (const group of this.groups.values()) {
      const merged = mergeGeometries(group.geometries, false);
      for (const geometry of group.geometries) geometry.dispose();
      if (!merged) continue;
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, group.material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      parent.add(mesh);
      this.resources.geo(merged);
    }
    this.groups.clear();
  }
}

const _position = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _euler = new THREE.Euler();

function trs(
  x: number,
  y: number,
  z: number,
  ry = 0,
  sx = 1,
  sy = sx,
  sz = sx,
  rx = 0,
  rz = 0,
): THREE.Matrix4 {
  _euler.set(rx, ry, rz, 'YXZ');
  _quaternion.setFromEuler(_euler);
  return new THREE.Matrix4().compose(
    _position.set(x, y, z),
    _quaternion,
    _scale.set(sx, sy, sz),
  );
}

interface Frame {
  point: THREE.Vector3;
  tangent: THREE.Vector3;
  side: THREE.Vector3;
  yaw: number;
}

function frame(track: TrackLike, t: number): Frame {
  const sample = track.getPointAt(t);
  const side = new THREE.Vector3().crossVectors(sample.tangent, UP).normalize();
  return {
    point: sample.point,
    tangent: sample.tangent,
    side,
    yaw: Math.atan2(-sample.tangent.x, -sample.tangent.z),
  };
}

function distanceToTrack(track: TrackLike, x: number, z: number): number {
  let best = Infinity;
  for (const sample of track.samples) {
    const dx = sample.point.x - x;
    const dz = sample.point.z - z;
    const d = dx * dx + dz * dz;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

function groundHeight(track: TrackLike, x: number, z: number): number {
  let best = Infinity;
  let y = 0;
  for (const sample of track.samples) {
    const dx = sample.point.x - x;
    const dz = sample.point.z - z;
    const d = dx * dx + dz * dz;
    if (d < best) {
      best = d;
      y = sample.point.y;
    }
  }
  return y;
}

interface Spot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  t: number;
  sideSign: number;
}

/** 在赛道两侧确定性撒点；用 clearance 保证大型装饰不会压到路面。 */
function makeSpots(
  track: TrackLike,
  rnd: Random,
  count: number,
  minOffset: number,
  maxOffset: number,
  clearance: number,
): Spot[] {
  const spots: Spot[] = [];
  const halfWidth = track.width / 2;
  const attempts = Math.max(count * 16, 64);
  for (let i = 0; i < attempts && spots.length < count; i++) {
    const t = rnd();
    const f = frame(track, t);
    const sideSign = rnd() < 0.5 ? -1 : 1;
    const offset = sideSign * (halfWidth + minOffset + rnd() * (maxOffset - minOffset));
    const x = f.point.x + f.side.x * offset;
    const z = f.point.z + f.side.z * offset;
    if (distanceToTrack(track, x, z) < halfWidth + clearance) continue;
    spots.push({
      x,
      y: groundHeight(track, x, z),
      z,
      yaw: f.yaw,
      t,
      sideSign,
    });
  }
  return spots;
}

function buildRibbon(
  track: TrackLike,
  innerOffset: number,
  outerOffset: number,
  height: number,
  uvLength: number,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const count = track.samples.length;
  for (let i = 0; i <= count; i++) {
    const sample = track.samples[i % count];
    const side = new THREE.Vector3().crossVectors(sample.tangent, UP).normalize();
    const v = (i / count) * track.length / uvLength;
    const innerX = sample.point.x + side.x * innerOffset;
    const innerZ = sample.point.z + side.z * innerOffset;
    const outerX = sample.point.x + side.x * outerOffset;
    const outerZ = sample.point.z + side.z * outerOffset;
    const y = sample.point.y + height;
    positions.push(innerX, y, innerZ, outerX, y, outerZ);
    uvs.push(0, v, 1, v);
    if (i < count) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function buildRail(
  track: TrackLike,
  sideSign: number,
  offset: number,
  baseHeight: number,
  railHeight: number,
  uvLength: number,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const count = track.samples.length;
  for (let i = 0; i <= count; i++) {
    const sample = track.samples[i % count];
    const side = new THREE.Vector3().crossVectors(sample.tangent, UP).normalize();
    const x = sample.point.x + side.x * offset * sideSign;
    const z = sample.point.z + side.z * offset * sideSign;
    const y = sample.point.y + baseHeight;
    const u = (i / count) * track.length / uvLength;
    positions.push(x, y, z, x, y + railHeight, z);
    uvs.push(u, 0, u, 1);
    if (i < count) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

interface BuildContext {
  track: TrackLike;
  theme: MapTheme;
  group: THREE.Group;
  resources: ResourceBag;
  lib: MaterialLibrary;
  batch: GeometryBatch;
  rnd: Random;
  dynamics: DynamicUpdater[];
  /** 仍需分帧生成的建筑数量；为 0 表示布景已就绪 */
  pending: { value: number };
  /** 切图/释放时执行的额外清理（赛博 PBR 开关、材质库等） */
  onDispose: Array<() => void>;
  center: THREE.Vector3;
  extent: number;
}

function buildGroundAndTrack(ctx: BuildContext): void {
  const { track, theme, group, resources, batch, dynamics, lib } = ctx;
  const halfWidth = track.width / 2;

  const groundTexture = resources.tex(getGroundTexture(theme.groundType).clone());
  groundTexture.repeat.set(ctx.extent / 26, ctx.extent / 26);
  groundTexture.needsUpdate = true;
  // 雪地图需要足够细分来承载世界空间积雪高度场；其他地图保持单段平面。
  const groundSegments = theme.id === 'snow' ? 128 : 1;
  const groundGeometry = resources.geo(new THREE.PlaneGeometry(
    ctx.extent * 2.6, ctx.extent * 2.6, groundSegments, groundSegments,
  ));
  groundGeometry.rotateX(-Math.PI / 2);
  const groundMaterial = resources.mat(new THREE.MeshStandardMaterial({
    map: groundTexture,
    roughness: 0.96,
  }));
  if (theme.id === 'snow') applySnowGroundShader(groundMaterial);
  const ground = new THREE.Mesh(groundGeometry, groundMaterial);
  ground.position.set(ctx.center.x, -0.12, ctx.center.z);
  ground.receiveShadow = true;
  group.add(ground);

  const roadMaterial = resources.mat(new THREE.MeshStandardMaterial({
    map: getRoadTexture(theme.roadStyle),
    roughness: 0.86,
  }));
  const road = new THREE.Mesh(resources.geo(buildRibbon(track, -halfWidth, halfWidth, 0.015, 24)), roadMaterial);
  road.receiveShadow = true;
  group.add(road);

  const curbMaterial = resources.mat(new THREE.MeshStandardMaterial({
    map: getCurbTexture(theme.curbA, theme.curbB),
    roughness: 0.7,
  }));
  for (const [inner, outer] of [
    [-halfWidth - 0.85, -halfWidth + 0.08],
    [halfWidth - 0.08, halfWidth + 0.85],
  ]) {
    const curb = new THREE.Mesh(resources.geo(buildRibbon(track, inner, outer, 0.055, 4)), curbMaterial);
    curb.receiveShadow = true;
    group.add(curb);
  }

  const wallMaterial = resources.mat(new THREE.MeshStandardMaterial({
    map: getWallTexture(theme.id),
    roughness: 0.7,
    side: THREE.DoubleSide,
  }));
  const railPostMaterial = std(lib, 'rail-post', 0x6a7382, { metalness: 0.45, roughness: 0.45 });
  const railPostGeometry = resources.geo(new THREE.CylinderGeometry(0.11, 0.16, 1.5, 6));
  railPostGeometry.translate(0, 0.75, 0);
  for (const sideSign of [-1, 1]) {
    const rail = new THREE.Mesh(
      resources.geo(buildRail(track, sideSign, halfWidth + 1.5, 0.14, 1.25, 16)),
      wallMaterial,
    );
    rail.receiveShadow = true;
    group.add(rail);
  }
  const postCount = Math.max(1, Math.floor(track.length / 12));
  for (let i = 0; i < postCount; i++) {
    const f = frame(track, i / postCount);
    for (const sideSign of [-1, 1]) {
      const x = f.point.x + f.side.x * sideSign * (halfWidth + 1.5);
      const z = f.point.z + f.side.z * sideSign * (halfWidth + 1.5);
      batch.add(railPostGeometry, railPostMaterial, trs(x, f.point.y, z, f.yaw));
    }
  }

  const start = frame(track, 0);
  const checkerTexture = resources.tex(getCheckerTexture().clone());
  checkerTexture.repeat.set(2, 1);
  checkerTexture.needsUpdate = true;
  const checkerGeometry = resources.geo(new THREE.PlaneGeometry(track.width, 4.2));
  checkerGeometry.rotateX(-Math.PI / 2);
  const checkerMaterial = resources.mat(new THREE.MeshStandardMaterial({
    map: checkerTexture,
    roughness: 0.7,
  }));
  const startLine = new THREE.Mesh(checkerGeometry, checkerMaterial);
  startLine.position.set(start.point.x, start.point.y + 0.085, start.point.z);
  startLine.rotation.y = start.yaw;
  group.add(startLine);

  const gateMaterial = std(lib, 'start-gate', theme.accent, { metalness: 0.35, roughness: 0.45 });
  const pillarGeometry = resources.geo(new THREE.BoxGeometry(0.8, 9, 0.8));
  pillarGeometry.translate(0, 4.5, 0);
  for (const sideSign of [-1, 1]) {
    const x = start.point.x + start.side.x * sideSign * (halfWidth + 1);
    const z = start.point.z + start.side.z * sideSign * (halfWidth + 1);
    batch.add(pillarGeometry, gateMaterial, trs(x, start.point.y, z, start.yaw));
  }
  const beamGeometry = resources.geo(new THREE.BoxGeometry(track.width + 2.8, 0.9, 0.7));
  batch.add(beamGeometry, gateMaterial, trs(start.point.x, start.point.y + 9.2, start.point.z, start.yaw));
  const bannerTexture = getTextTexture('START', 0xffffff, theme.curbA);
  const bannerMaterial = resources.mat(new THREE.MeshBasicMaterial({
    map: bannerTexture,
    side: THREE.DoubleSide,
    transparent: true,
  }));
  const banner = new THREE.Mesh(resources.geo(new THREE.PlaneGeometry(track.width - 1, 2.1)), bannerMaterial);
  banner.position.set(start.point.x, start.point.y + 9.2, start.point.z);
  banner.rotation.y = start.yaw;
  group.add(banner);

  const boostTexture = getBoostPadTexture(theme.accent);
  const boostMaterial = resources.mat(new THREE.MeshBasicMaterial({
    map: boostTexture,
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  }));
  const boostGeometry = resources.geo(new THREE.PlaneGeometry(track.width * 0.82, 8));
  boostGeometry.rotateX(-Math.PI / 2);
  for (const t of theme.boostT) {
    const f = frame(track, t);
    const pad = new THREE.Mesh(boostGeometry, boostMaterial);
    pad.position.set(f.point.x, f.point.y + 0.1, f.point.z);
    pad.rotation.y = f.yaw;
    pad.renderOrder = 2;
    group.add(pad);
  }
  dynamics.push((_dt, time) => {
    boostMaterial.opacity = 0.76 + Math.sin(time * 4.2) * 0.12;
  });
}

function addFacadeBuilding(
  ctx: BuildContext,
  spot: Spot,
  width: number,
  height: number,
  depth: number,
  kind: string,
  roofColor: number,
): void {
  const material = std(ctx.lib, `facade-${kind}`, 0xffffff, {
    map: getFacadeTexture(kind),
    roughness: kind === 'glass' ? 0.3 : 0.82,
    metalness: kind === 'glass' ? 0.35 : 0,
  });
  const roofMaterial = std(ctx.lib, `roof-${roofColor}`, roofColor);
  const body = new THREE.BoxGeometry(width, height, depth);
  scaleFacadeUV(body, width, height, depth, 12, 24);
  body.translate(0, height / 2, 0);
  ctx.resources.geo(body);
  ctx.batch.add(body, material, trs(spot.x, spot.y, spot.z, spot.yaw));
  const roof = ctx.resources.geo(new THREE.BoxGeometry(1, 1, 1));
  ctx.batch.add(roof, roofMaterial, trs(spot.x, spot.y + height + 0.4, spot.z, spot.yaw, width + 0.6, 0.8, depth + 0.6));
}

function addBillboard(ctx: BuildContext, spot: Spot, text: string, color: number): void {
  const texture = getBillboardTexture(text, color);
  const material = std(ctx.lib, `billboard-${text}-${color}`, 0xffffff, {
    map: texture,
    emissiveMap: texture,
    emissive: 0xffffff,
    emissiveIntensity: 0.35,
    roughness: 0.6,
    side: THREE.DoubleSide,
  });
  const faceYaw = spot.yaw + (spot.sideSign > 0 ? -Math.PI / 2 : Math.PI / 2);
  const board = new THREE.Mesh(ctx.resources.geo(new THREE.PlaneGeometry(12, 6)), material);
  board.position.set(spot.x, spot.y + 8.4, spot.z);
  board.rotation.y = faceYaw;
  ctx.group.add(board);

  const postGeometry = ctx.resources.geo(new THREE.BoxGeometry(0.35, 5.4, 0.35));
  postGeometry.translate(0, 2.7, 0);
  const postMaterial = std(ctx.lib, 'billboard-post', 0x444a55, { metalness: 0.4 });
  const rightX = Math.cos(spot.yaw);
  const rightZ = -Math.sin(spot.yaw);
  for (const side of [-1, 1]) {
    ctx.batch.add(postGeometry, postMaterial, trs(
      spot.x + rightX * side * 4,
      spot.y,
      spot.z + rightZ * side * 4,
      spot.yaw,
    ));
  }
}

function addFlag(ctx: BuildContext, spot: Spot, color: number, index: number): void {
  const poleGeometry = ctx.resources.geo(new THREE.CylinderGeometry(0.09, 0.12, 8, 6));
  poleGeometry.translate(0, 4, 0);
  const poleMaterial = std(ctx.lib, 'flag-pole', 0x606874, { metalness: 0.5 });
  ctx.batch.add(poleGeometry, poleMaterial, trs(spot.x, spot.y, spot.z, spot.yaw));

  const clothGeometry = ctx.resources.geo(new THREE.PlaneGeometry(3, 1.5, 4, 2));
  clothGeometry.translate(1.5, 0, 0);
  const clothMaterial = std(ctx.lib, `flag-${color}`, color, { side: THREE.DoubleSide, roughness: 0.75 });
  const cloth = new THREE.Mesh(clothGeometry, clothMaterial);
  cloth.position.set(spot.x, spot.y + 7.1, spot.z);
  const baseYaw = spot.yaw + (spot.sideSign > 0 ? -Math.PI / 2 : Math.PI / 2);
  cloth.rotation.y = baseYaw;
  ctx.group.add(cloth);
  ctx.dynamics.push((_dt, time) => {
    cloth.rotation.y = baseYaw + Math.sin(time * 2.4 + index) * 0.16;
    cloth.scale.x = 1 + Math.sin(time * 3.1 + index) * 0.08;
  });
}

function createPalmGeometries(ctx: BuildContext): { trunk: THREE.BufferGeometry; leaves: THREE.BufferGeometry } {
  const curve = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 5, 0.6),
    new THREE.Vector3(1, 9.5, 1.4),
  );
  const trunk = ctx.resources.geo(new THREE.TubeGeometry(curve, 10, 0.3, 7, false));
  const fronds: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 9; k++) {
    const frond = new THREE.PlaneGeometry(1.2, 5.2, 1, 6);
    const position = frond.getAttribute('position');
    for (let v = 0; v < position.count; v++) {
      const y = position.getY(v) + 2.6;
      position.setY(v, y);
      position.setZ(v, -Math.pow(y / 5.2, 2) * 2.4);
      position.setX(v, position.getX(v) * (1 - Math.abs(y / 5.2 - 0.45)));
    }
    frond.rotateX(-Math.PI / 2 + 0.35);
    frond.rotateY((k / 9) * TAU);
    frond.translate(1, 9.5, 1.4);
    fronds.push(frond);
  }
  const leaves = mergeParts(fronds, ctx.resources);
  for (const frond of fronds) frond.dispose();
  return { trunk, leaves };
}

function addPalm(ctx: BuildContext, spot: Spot, scale: number, palm: { trunk: THREE.BufferGeometry; leaves: THREE.BufferGeometry }): void {
  const trunkMaterial = std(ctx.lib, 'palm-trunk', 0x9c7a4f, { roughness: 1 });
  const leafMaterial = std(ctx.lib, 'palm-leaf', 0x3f9c3a, { side: THREE.DoubleSide });
  const matrix = trs(spot.x, spot.y, spot.z, spot.yaw, scale);
  ctx.batch.add(palm.trunk, trunkMaterial, matrix);
  ctx.batch.add(palm.leaves, leafMaterial, matrix);
}

function addWindmill(ctx: BuildContext, spot: Spot, phase: number): void {
  const towerGeometry = ctx.resources.geo(new THREE.CylinderGeometry(3, 3.6, 10, 14));
  towerGeometry.translate(0, 5, 0);
  const towerMaterial = std(ctx.lib, 'windmill-tower', 0xfbfaf6, { roughness: 0.9 });
  ctx.batch.add(towerGeometry, towerMaterial, trs(spot.x, spot.y, spot.z, spot.yaw));

  const roofGeometry = ctx.resources.geo(new THREE.ConeGeometry(3.5, 3.5, 14));
  roofGeometry.translate(0, 11.7, 0);
  ctx.batch.add(roofGeometry, std(ctx.lib, 'windmill-roof', 0x2f6fc4), trs(spot.x, spot.y, spot.z, spot.yaw));

  const parts: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 6; k++) {
    const arm = new THREE.BoxGeometry(0.22, 8, 0.22);
    arm.translate(0, 4, 0);
    arm.rotateZ((k / 6) * TAU);
    parts.push(arm);
    const sail = new THREE.PlaneGeometry(1.8, 6.5);
    sail.translate(0.95, 4.6, 0);
    sail.rotateZ((k / 6) * TAU);
    parts.push(sail);
  }
  const rotorGeometry = mergeParts(parts, ctx.resources);
  for (const part of parts) part.dispose();
  const rotorMaterial = std(ctx.lib, 'windmill-sail', 0xf2ecdc, { side: THREE.DoubleSide });
  const rotor = new THREE.Mesh(rotorGeometry, rotorMaterial);
  const hub = new THREE.Group();
  hub.position.set(spot.x, spot.y + 10, spot.z);
  hub.rotation.y = spot.yaw;
  hub.add(rotor);
  ctx.group.add(hub);
  ctx.dynamics.push((_dt, time) => {
    rotor.rotation.z = time * 0.9 + phase;
  });
}

function addSailboat(ctx: BuildContext, spot: Spot, sailColor: number, phase: number): void {
  const hullMaterial = std(ctx.lib, 'boat-hull', 0xffffff, { roughness: 0.6 });
  const mastMaterial = std(ctx.lib, 'boat-mast', 0x777777);
  const sailMaterial = std(ctx.lib, `boat-sail-${sailColor}`, sailColor, { side: THREE.DoubleSide });
  const group = new THREE.Group();

  const hull = new THREE.Mesh(ctx.resources.geo(new THREE.CylinderGeometry(1.2, 0.6, 7, 8)), hullMaterial);
  hull.rotation.x = Math.PI / 2;
  hull.scale.set(1, 1, 0.5);
  group.add(hull);
  const mastGeometry = ctx.resources.geo(new THREE.CylinderGeometry(0.08, 0.08, 9, 6));
  mastGeometry.translate(0, 4.5, 0);
  group.add(new THREE.Mesh(mastGeometry, mastMaterial));
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.6);
  shape.lineTo(0, 8.8);
  shape.lineTo(3.4, 0.6);
  shape.closePath();
  const sail = new THREE.Mesh(ctx.resources.geo(new THREE.ShapeGeometry(shape)), sailMaterial);
  sail.rotation.y = Math.PI / 2;
  sail.position.z = 0.1;
  group.add(sail);

  group.position.set(spot.x, spot.y - 0.8, spot.z);
  group.rotation.y = spot.yaw + Math.PI / 2;
  group.scale.setScalar(1.25);
  ctx.group.add(group);
  ctx.dynamics.push((_dt, time) => {
    group.position.y = spot.y - 0.8 + Math.sin(time * 1.3 + phase) * 0.22;
    group.rotation.z = Math.sin(time * 0.9 + phase) * 0.05;
  });
}

function addSea(ctx: BuildContext): void {
  const texture = ctx.resources.tex(getGroundTexture('aegean').clone());
  texture.repeat.set(36, 18);
  texture.needsUpdate = true;
  const material = ctx.resources.mat(new THREE.MeshStandardMaterial({
    map: texture,
    color: 0x2f8fd0,
    transparent: true,
    opacity: 0.68,
    roughness: 0.36,
    metalness: 0.08,
  }));
  const geometry = ctx.resources.geo(new THREE.PlaneGeometry(ctx.extent * 3, ctx.extent * 1.6));
  geometry.rotateX(-Math.PI / 2);
  const sea = new THREE.Mesh(geometry, material);
  sea.position.set(ctx.center.x, -0.1, ctx.center.z - ctx.extent * 0.62);
  ctx.group.add(sea);
  ctx.dynamics.push((dt) => {
    texture.offset.x += dt * 0.006;
    texture.offset.y += dt * 0.002;
  });
}

function addCityBridge(ctx: BuildContext, t: number, color: number): void {
  const f = frame(ctx.track, t);
  const halfWidth = ctx.track.width / 2;
  const stone = std(ctx.lib, `bridge-${color}`, color, { metalness: 0.45, roughness: 0.45 });
  const dark = std(ctx.lib, 'bridge-dark', 0x3d4761, { metalness: 0.5 });
  const gold = std(ctx.lib, 'bridge-gold', 0xe6b84a, { metalness: 0.7, roughness: 0.3 });
  const tower = ctx.resources.geo(new THREE.BoxGeometry(1, 1, 1));
  const spire = ctx.resources.geo(new THREE.ConeGeometry(1, 1, 8));
  const finial = ctx.resources.geo(new THREE.SphereGeometry(0.45, 10, 8));

  // 塔桥外移：旧版塔心只离中心线 11.2m，塔身几乎贴住路缘并穿过护栏。
  // 现在塔身与拱脚都退到赛道外，桥面同步加宽，保留塔桥轮廓但不挡行驶视线。
  const towerOffset = halfWidth + 12;
  for (const sideSign of [-1, 1]) {
    const x = f.point.x + f.side.x * sideSign * towerOffset;
    const z = f.point.z + f.side.z * sideSign * towerOffset;
    ctx.batch.add(tower, stone, trs(x, f.point.y + 14, z, f.yaw, 5, 28, 7));
    ctx.batch.add(spire, dark, trs(x, f.point.y + 31, z, f.yaw, 1.4, 6, 1.4));
    ctx.batch.add(finial, gold, trs(x, f.point.y + 35, z, f.yaw));
  }
  const arch = ctx.resources.geo(new THREE.TorusGeometry(towerOffset - 1.5, 0.85, 8, 28, Math.PI));
  ctx.batch.add(arch, dark, trs(f.point.x, f.point.y + 4.5, f.point.z, f.yaw, 1, 0.62, 1));
  ctx.batch.add(tower, stone, trs(f.point.x, f.point.y + 18, f.point.z, f.yaw, towerOffset * 2 + 3, 8, 6));
}

function addCity(ctx: BuildContext): void {
  const kinds = ['glass', 'office', 'modern', 'glass'];
  // 高楼按最大半宽留足净空，并压低最高楼，避免从弯道内侧切入第一人称视线。
  const buildings = makeSpots(ctx.track, ctx.rnd, 42, 24, 100, 22);
  buildings.forEach((spot, i) => {
    const width = 14 + ctx.rnd() * 16;
    const height = 26 + ctx.rnd() * 42;
    const depth = 14 + ctx.rnd() * 16;
    const kind = kinds[i % kinds.length];
    addFacadeBuilding(ctx, spot, width, height, depth, kind, kind === 'glass' ? 0x5f7fa8 : 0x9aa0aa);
    if (height > 60) {
      const antenna = ctx.resources.geo(new THREE.CylinderGeometry(0.16, 0.32, 12, 5));
      antenna.translate(0, 6, 0);
      ctx.batch.add(antenna, std(ctx.lib, 'antenna', 0xd0d4dc, { metalness: 0.7 }), trs(spot.x, spot.y + height + 0.8, spot.z, spot.yaw));
    }
  });

  const neonSpots = makeSpots(ctx.track, ctx.rnd, 18, 5, 26, 4);
  const neonPole = ctx.resources.geo(new THREE.CylinderGeometry(0.11, 0.16, 9, 6));
  neonPole.translate(0, 4.5, 0);
  const neonHead = ctx.resources.geo(new THREE.BoxGeometry(0.65, 0.45, 0.65));
  neonHead.translate(0, 9.1, 0);
  neonSpots.forEach((spot) => {
    ctx.batch.add(neonPole, std(ctx.lib, 'neon-pole', 0x30394a, { metalness: 0.6 }), trs(spot.x, spot.y, spot.z, spot.yaw));
    ctx.batch.add(neonHead, glow(ctx.lib, 'neon-head', ctx.theme.accent, 2), trs(spot.x, spot.y, spot.z, spot.yaw));
  });

  const billboardSpots = makeSpots(ctx.track, ctx.rnd, 6, 14, 48, 10);
  const ads: Array<[string, number]> = [
    ['SPEEDQQ', 0xff7a00],
    ['NITRO', 0x1565c0],
    ['DRIFT', 0xe53935],
    ['11 CITY', 0x7b3df0],
  ];
  billboardSpots.forEach((spot, i) => addBillboard(ctx, spot, ads[i % ads.length][0], ads[i % ads.length][1]));

  const flagSpots = makeSpots(ctx.track, ctx.rnd, 8, 5, 24, 3);
  flagSpots.forEach((spot, i) => addFlag(ctx, spot, [0xff3b30, 0x27c7ff, 0xffc21a][i % 3], i));

  addCityBridge(ctx, 0.31, 0x8fa3c9);
  addCityBridge(ctx, 0.68, 0x4d5f96);
}

function addAegean(ctx: BuildContext): void {
  // 民居最大半宽约 7m；原 8m clearance 在弯道会让墙面几乎贴到路缘。
  const houseSpots = makeSpots(ctx.track, ctx.rnd, 44, 18, 82, 14);
  const wallMaterial = std(ctx.lib, 'facade-aegean', 0xffffff, { map: getFacadeTexture('aegean'), roughness: 0.9 });
  const whiteMaterial = std(ctx.lib, 'aegean-white', 0xf7f6f2, { roughness: 0.9 });
  const blueMaterial = std(ctx.lib, 'aegean-blue', 0x2a64c0, { roughness: 0.45 });
  const domeGeometry = ctx.resources.geo(new THREE.SphereGeometry(1, 16, 10, 0, TAU, 0, Math.PI / 2));
  const roofGeometry = ctx.resources.geo(new THREE.BoxGeometry(1, 1, 1));

  houseSpots.forEach((spot) => {
    const width = 6 + ctx.rnd() * 8;
    const depth = 6 + ctx.rnd() * 8;
    const height = 5 + ctx.rnd() * 6;
    const body = new THREE.BoxGeometry(width, height, depth);
    scaleFacadeUV(body, width, height, depth, 9, 16);
    body.translate(0, height / 2, 0);
    ctx.resources.geo(body);
    ctx.batch.add(body, wallMaterial, trs(spot.x, spot.y, spot.z, spot.yaw));
    ctx.batch.add(roofGeometry, whiteMaterial, trs(spot.x, spot.y + height + 0.25, spot.z, spot.yaw, width + 0.4, 0.5, depth + 0.4));
    const roll = ctx.rnd();
    if (roll < 0.24) {
      const domeScale = Math.min(width, depth) * 0.38;
      ctx.batch.add(domeGeometry, blueMaterial, trs(spot.x, spot.y + height + 0.5, spot.z, spot.yaw, domeScale));
    } else if (roll < 0.5) {
      const attic = new THREE.BoxGeometry(width * 0.5, height * 0.45, depth * 0.5);
      scaleFacadeUV(attic, width * 0.5, height * 0.45, depth * 0.5, 9, 16);
      attic.translate(width * 0.2, height * 0.225, -depth * 0.15);
      ctx.resources.geo(attic);
      ctx.batch.add(attic, wallMaterial, trs(spot.x, spot.y + height + 0.5, spot.z, spot.yaw));
    }
  });

  const palm = createPalmGeometries(ctx);
  const palmSpots = makeSpots(ctx.track, ctx.rnd, 18, 24, 95, 12);
  palmSpots.forEach((spot) => addPalm(ctx, spot, 0.85 + ctx.rnd() * 0.5, palm));

  const windmillSpots = makeSpots(ctx.track, ctx.rnd, 5, 45, 135, 20);
  windmillSpots.forEach((spot, i) => addWindmill(ctx, spot, i * 0.8));

  const boatSpots = makeSpots(ctx.track, ctx.rnd, 8, 55, 120, 28);
  boatSpots.forEach((spot, i) => addSailboat(ctx, spot, i % 2 ? 0xffffff : 0x5ab0ff, i));

  const flagSpots = makeSpots(ctx.track, ctx.rnd, 6, 5, 22, 3);
  flagSpots.forEach((spot, i) => addFlag(ctx, spot, i % 2 ? 0x2a64c0 : 0xffc93a, i + 30));
  addSea(ctx);
}

function addSphinx(ctx: BuildContext, spot: Spot): void {
  const stone = std(ctx.lib, 'sphinx-stone', 0xe2c48a, { roughness: 0.86 });
  const gold = std(ctx.lib, 'sphinx-gold', 0xf2c440, { metalness: 0.7, roughness: 0.32 });
  const blue = std(ctx.lib, 'sphinx-blue', 0x2f4fb0, { roughness: 0.6 });
  const unitBox = ctx.resources.geo(new THREE.BoxGeometry(1, 1, 1));
  const unitCone = ctx.resources.geo(new THREE.ConeGeometry(1, 1, 4));
  const base = ctx.resources.geo(new THREE.SphereGeometry(0.5, 10, 8));
  const s = 1.3;
  ctx.batch.add(unitBox, stone, trs(spot.x, spot.y + 1.3 * s, spot.z, spot.yaw, 6 * s, 2 * s, 10 * s));
  ctx.batch.add(unitBox, stone, trs(spot.x, spot.y + 4.6 * s, spot.z, spot.yaw, 4 * s, 3 * s, 7 * s));
  ctx.batch.add(unitBox, stone, trs(spot.x, spot.y + 6.5 * s, spot.z, spot.yaw, 3.4 * s, 4 * s, 2.4 * s));
  ctx.batch.add(base, stone, trs(spot.x, spot.y + 10.7 * s, spot.z, spot.yaw, 2.8 * s));
  ctx.batch.add(unitCone, gold, trs(spot.x, spot.y + 10.6 * s, spot.z, spot.yaw + Math.PI / 4, 2.4 * s, 3.6 * s, 2.4 * s));
  for (const side of [-1, 1]) {
    ctx.batch.add(unitBox, gold, trs(
      spot.x + Math.cos(spot.yaw) * side * 2.7 * s,
      spot.y + 5.2 * s,
      spot.z - Math.sin(spot.yaw) * side * 2.7 * s,
      spot.yaw,
      0.5 * s,
      8 * s,
      3 * s,
      0,
      side * 0.2,
    ));
    ctx.batch.add(unitBox, blue, trs(
      spot.x + Math.cos(spot.yaw) * side * 2.7 * s,
      spot.y + 7.8 * s,
      spot.z - Math.sin(spot.yaw) * side * 2.7 * s,
      spot.yaw,
      0.7 * s,
      0.7 * s,
      3.2 * s,
    ));
  }
}

function addEgypt(ctx: BuildContext): void {
  const pyramidMaterial = std(ctx.lib, 'pyramid', 0xffffff, {
    map: getFacadeTexture('egypt'),
    roughness: 0.95,
    flatShading: true,
  });
  const capMaterial = std(ctx.lib, 'pyramid-cap', 0xf2c440, { metalness: 0.7, roughness: 0.3 });
  // 金字塔底座直径远大于撒点时的固定 clearance：按每座金字塔的实际半径留净空，
  // 避免庞大基座紧贴赛道、在视角里挡住前方路线。
  const halfWidth = ctx.track.width / 2;
  const pyramidGeometry = ctx.resources.geo(new THREE.ConeGeometry(1, 1, 4));
  const pyramids = makeSpots(ctx.track, ctx.rnd, 32, 70, 190, 45)
    .map((spot) => {
      const height = 60 + ctx.rnd() * 60;
      return { spot, height, radius: height * 0.85 };
    })
    .filter(({ spot, radius }) => distanceToTrack(ctx.track, spot.x, spot.z) >= halfWidth + radius + 20)
    .slice(0, 8);
  pyramids.forEach(({ spot, height, radius }) => {
    ctx.batch.add(pyramidGeometry, pyramidMaterial, trs(spot.x, spot.y + height / 2 - 2, spot.z, spot.yaw + Math.PI / 4, radius, height, radius));
    ctx.batch.add(pyramidGeometry, capMaterial, trs(spot.x, spot.y + height - 4, spot.z, spot.yaw + Math.PI / 4, radius * 0.1, height * 0.1, radius * 0.1));
  });

  const obeliskSpots = makeSpots(ctx.track, ctx.rnd, 24, 7, 30, 4);
  const obelisk = ctx.resources.geo(new THREE.CylinderGeometry(0.9, 1.5, 16, 4));
  obelisk.rotateY(Math.PI / 4);
  obelisk.translate(0, 8, 0);
  const obeliskTop = ctx.resources.geo(new THREE.ConeGeometry(1.3, 2, 4));
  obeliskTop.rotateY(Math.PI / 4);
  obeliskTop.translate(0, 17, 0);
  obeliskSpots.forEach((spot) => {
    ctx.batch.add(obelisk, pyramidMaterial, trs(spot.x, spot.y, spot.z, spot.yaw));
    ctx.batch.add(obeliskTop, capMaterial, trs(spot.x, spot.y, spot.z, spot.yaw));
  });

  const sphinxSpots = makeSpots(ctx.track, ctx.rnd, 4, 28, 70, 18);
  sphinxSpots.forEach((spot) => addSphinx(ctx, spot));

  const palm = createPalmGeometries(ctx);
  const palmSpots = makeSpots(ctx.track, ctx.rnd, 22, 20, 95, 8);
  palmSpots.forEach((spot) => addPalm(ctx, spot, 0.8 + ctx.rnd() * 0.5, palm));

  const rocks = makeSpots(ctx.track, ctx.rnd, 30, 8, 70, 5);
  const rockGeometry = ctx.resources.geo(new THREE.IcosahedronGeometry(1.6, 0));
  const rockMaterial = std(ctx.lib, 'egypt-rock', 0xc79a5c, { flatShading: true, roughness: 1 });
  rocks.forEach((spot) => {
    ctx.batch.add(rockGeometry, rockMaterial, trs(
      spot.x,
      spot.y + 0.7,
      spot.z,
      spot.yaw,
      0.7 + ctx.rnd() * 1.4,
      0.5 + ctx.rnd(),
      0.7 + ctx.rnd() * 1.2,
    ));
  });

  const flagSpots = makeSpots(ctx.track, ctx.rnd, 8, 5, 24, 3);
  flagSpots.forEach((spot, i) => addFlag(ctx, spot, i % 2 ? 0x5b3f9e : 0xf2c440, i + 60));
}

function addHotAirBalloon(ctx: BuildContext, spot: Spot, color: number, index: number): void {
  const group = new THREE.Group();
  const material = std(ctx.lib, `balloon-${color}`, color, { roughness: 0.6 });
  const basketMaterial = std(ctx.lib, 'balloon-basket', 0x8b5a2b, { roughness: 0.9 });
  const envelope = new THREE.Mesh(ctx.resources.geo(new THREE.SphereGeometry(5, 18, 14)), material);
  envelope.scale.set(1, 1.15, 1);
  group.add(envelope);
  const neckGeometry = ctx.resources.geo(new THREE.CylinderGeometry(2.4, 1.1, 3.4, 14, 1, true));
  neckGeometry.translate(0, -6.6, 0);
  group.add(new THREE.Mesh(neckGeometry, material));
  const basketGeometry = ctx.resources.geo(new THREE.BoxGeometry(1.9, 1.4, 1.9));
  basketGeometry.translate(0, -10.4, 0);
  group.add(new THREE.Mesh(basketGeometry, basketMaterial));
  const baseY = spot.y + 55 + ctx.rnd() * 25;
  const phase = index * 0.8;
  group.position.set(spot.x, baseY, spot.z);
  ctx.group.add(group);
  ctx.dynamics.push((_dt, time) => {
    group.position.y = baseY + Math.sin(time * 0.55 + phase) * 2.6;
    group.rotation.y = time * 0.12 + phase;
  });
}

function addSnowParticles(ctx: BuildContext): void {
  const count = 900;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = ctx.center.x + (ctx.rnd() - 0.5) * ctx.extent * 2;
    positions[i * 3 + 1] = ctx.rnd() * 70;
    positions[i * 3 + 2] = ctx.center.z + (ctx.rnd() - 0.5) * ctx.extent * 2;
  }
  const geometry = ctx.resources.geo(new THREE.BufferGeometry());
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const material = ctx.resources.mat(new THREE.PointsMaterial({
    color: 0xffffff,
    size: 0.55,
    map: getSoftDotTexture(),
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  }));
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  ctx.group.add(points);
  const attribute = geometry.getAttribute('position') as THREE.BufferAttribute;
  ctx.dynamics.push((dt, time) => {
    const array = attribute.array as Float32Array;
    for (let i = 0; i < count; i++) {
      array[i * 3 + 1] -= dt * (3.5 + (i % 7));
      array[i * 3] += Math.sin(time + i) * dt * 0.35;
      if (array[i * 3 + 1] < 0) array[i * 3 + 1] += 70;
    }
    attribute.needsUpdate = true;
  });
}

function createPineGeometries(ctx: BuildContext): {
  trunk: THREE.BufferGeometry;
  green: THREE.BufferGeometry;
  snow: THREE.BufferGeometry;
} {
  const trunk = ctx.resources.geo(new THREE.CylinderGeometry(0.25, 0.35, 2.4, 6));
  trunk.translate(0, 1.2, 0);
  const greens: THREE.BufferGeometry[] = [];
  const snows: THREE.BufferGeometry[] = [];
  const tiers: Array<[number, number, number]> = [
    [2.8, 3.6, 2.8],
    [2.2, 3.2, 4.8],
    [1.5, 2.8, 6.6],
    [0.9, 2.2, 8.2],
  ];
  for (const [radius, height, y] of tiers) {
    const cone = new THREE.ConeGeometry(radius, height, 8);
    cone.translate(0, y, 0);
    greens.push(cone);
    const cap = new THREE.ConeGeometry(radius * 0.72, height * 0.55, 8);
    cap.translate(0, y + height * 0.26, 0);
    snows.push(cap);
  }
  const green = mergeParts(greens, ctx.resources);
  const snow = mergeParts(snows, ctx.resources);
  for (const geometry of greens) geometry.dispose();
  for (const geometry of snows) geometry.dispose();
  return { trunk, green, snow };
}

function addSnow(ctx: BuildContext): void {
  const pine = createPineGeometries(ctx);
  const pineSpots = makeSpots(ctx.track, ctx.rnd, 55, 8, 92, 6);
  const trunkMaterial = std(ctx.lib, 'pine-trunk', 0x6b4a2f);
  const greenMaterial = std(ctx.lib, 'pine-green', 0x2f6b45, { flatShading: true });
  const snowMaterial = std(ctx.lib, 'pine-snow', 0xf4f8ff, { flatShading: true });
  pineSpots.forEach((spot) => {
    const scale = 0.8 + ctx.rnd() * 0.85;
    const matrix = trs(spot.x, spot.y - 0.3, spot.z, spot.yaw, scale);
    ctx.batch.add(pine.trunk, trunkMaterial, matrix);
    ctx.batch.add(pine.green, greenMaterial, matrix);
    ctx.batch.add(pine.snow, snowMaterial, matrix);
  });

  const snowmanSpots = makeSpots(ctx.track, ctx.rnd, 18, 6, 30, 3);
  const snowBall = ctx.resources.geo(new THREE.SphereGeometry(1, 12, 9));
  const nose = ctx.resources.geo(new THREE.ConeGeometry(0.15, 0.8, 6));
  nose.rotateX(Math.PI / 2);
  nose.translate(0, 0, 0.9);
  const hat = ctx.resources.geo(new THREE.CylinderGeometry(0.5, 0.5, 0.8, 10));
  hat.translate(0, 5.6, 0);
  const white = std(ctx.lib, 'snowman', 0xffffff, { roughness: 0.9 });
  const carrot = std(ctx.lib, 'carrot', 0xff7a1a);
  const hatMaterial = std(ctx.lib, 'snowman-hat', 0xc62828);
  snowmanSpots.forEach((spot) => {
    ctx.batch.add(snowBall, white, trs(spot.x, spot.y + 1.2, spot.z, 0, 1.4));
    ctx.batch.add(snowBall, white, trs(spot.x, spot.y + 3.2, spot.z, 0, 1));
    ctx.batch.add(snowBall, white, trs(spot.x, spot.y + 4.6, spot.z, 0, 0.7));
    ctx.batch.add(nose, carrot, trs(spot.x, spot.y + 4.6, spot.z, spot.yaw));
    ctx.batch.add(hat, hatMaterial, trs(spot.x, spot.y, spot.z, spot.yaw));
  });

  const cabinSpots = makeSpots(ctx.track, ctx.rnd, 16, 18, 82, 12);
  const cabinMaterial = std(ctx.lib, 'facade-lodge', 0xffffff, { map: getFacadeTexture('lodge') });
  const cabinRoof = std(ctx.lib, 'cabin-roof', 0xf4f8ff);
  const cabinRoofGeometry = ctx.resources.geo(new THREE.CylinderGeometry(0.01, 1, 1, 4));
  cabinRoofGeometry.rotateY(Math.PI / 4);
  cabinSpots.forEach((spot) => {
    const width = 8 + ctx.rnd() * 5;
    const depth = 7 + ctx.rnd() * 4;
    const height = 4 + ctx.rnd() * 2;
    const body = new THREE.BoxGeometry(width, height + 2, depth);
    scaleFacadeUV(body, width, height + 2, depth, 6, 12);
    body.translate(0, height / 2, 0);
    ctx.resources.geo(body);
    ctx.batch.add(body, cabinMaterial, trs(spot.x, spot.y, spot.z, spot.yaw));
    const maxSide = Math.max(width, depth);
    ctx.batch.add(cabinRoofGeometry, cabinRoof, trs(
      spot.x,
      spot.y + height + 1.4,
      spot.z,
      spot.yaw,
      (maxSide / 2) * 1.2 * (width / maxSide),
      3.2,
      (maxSide / 2) * 1.2 * (depth / maxSide),
    ));
  });

  const balloonSpots = makeSpots(ctx.track, ctx.rnd, 6, 45, 110, 25);
  const palette = [0xff5252, 0x40c4ff, 0x69f0ae, 0xb388ff, 0xff9800, 0xe040fb];
  balloonSpots.forEach((spot, i) => addHotAirBalloon(ctx, spot, palette[i % palette.length], i));

  const flagSpots = makeSpots(ctx.track, ctx.rnd, 8, 5, 24, 3);
  flagSpots.forEach((spot, i) => addFlag(ctx, spot, i % 2 ? 0xc62828 : 0x1e4fb0, i + 90));

  addSnowParticles(ctx);
}

/**
 * 赛博朋克夜城：复用 CyberPunkProceduralBuildingsThreeJS 的建筑生成器，
 * 但建筑全部摆在赛道净空之外；道路/物理/计圈仍走本项目的 Track。
 */
function addCyber(ctx: BuildContext): void {
  const halfWidth = ctx.track.width / 2;
  const mats = new MaterialLib();
  const palettes: PaletteName[] = ['Kabukicho', 'Toxic', 'Amber', 'Vapor'];
  const steamSources: THREE.Vector3[] = [];
  const accentLights: Array<{ pos: THREE.Vector3; color: number; intensity: number; distance: number }> = [];

  shared.uWet.value = 0.88;
  shared.uLit.value = 0.62;
  shared.uNeon.value = 1.15;
  // 默认走程序化材质，不再预载 6MB PBR 贴图；程序化立面已足够表现霓虹夜城。
  pbr.uPBR.value = 0;
  ctx.onDispose.push(() => {
    pbr.uPBR.value = 0;
    shared.uNeon.value = 1;
    shared.uWet.value = 0.8;
    mats.dispose();
  });

  const reflectionGeo = ctx.resources.geo(new THREE.PlaneGeometry(1, 1));
  reflectionGeo.rotateX(-Math.PI / 2);
  const reflectionMat = ctx.lib.get('cyber-wet-reflection', () => new THREE.MeshBasicMaterial({
    color: 0x00e5ff,
    transparent: true,
    opacity: 0.055,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  }));
  ctx.resources.mat(reflectionMat);

  interface Placement { type: BuildingType; spot: Spot }
  // VibeHub 性能档：保留三类天际线，减少楼栋数与立面细节，显著降低 draw call。
  const placements: Placement[] = [
    ...makeSpots(ctx.track, ctx.rnd, 2, 48, 120, 55).map((spot): Placement => ({ type: 'hive', spot })),
    ...makeSpots(ctx.track, ctx.rnd, 1, 80, 160, 70).map((spot): Placement => ({ type: 'arcology', spot })),
    ...makeSpots(ctx.track, ctx.rnd, 2, 52, 130, 58).map((spot): Placement => ({ type: 'capsule', spot })),
  ];

  // 倒影条很轻，必须在 batch.build() 之前同步加入；建筑本体才分帧生成。
  placements.forEach(({ spot }) => {
    const f = frame(ctx.track, spot.t);
    const edge = halfWidth - 2.4;
    const rx = f.point.x + f.side.x * spot.sideSign * edge;
    const rz = f.point.z + f.side.z * spot.sideSign * edge;
    ctx.batch.add(reflectionGeo, reflectionMat, trs(rx, 0.04, rz, f.yaw, 1.6 + ctx.rnd() * 2, 1, 18 + ctx.rnd() * 18));
  });

  let disposed = false;
  let next = 0;

  const finalizeWeather = (): void => {
    if (disposed) return;
    if (steamSources.length > 0) {
      const steam = createSteam(steamSources);
      steam.userData.noReflect = true;
      ctx.resources.geo(steam.geometry);
      ctx.resources.mat(steam.material as THREE.Material);
      ctx.group.add(steam);
    }
    for (const light of accentLights) {
      const point = new THREE.PointLight(light.color, light.intensity, light.distance, 2);
      point.position.copy(light.pos);
      ctx.group.add(point);
    }
  };

  const buildNextBuilding = (): void => {
    if (disposed || next >= placements.length) return;
    const { type, spot } = placements[next];
    const index = next;
    next += 1;
    const palette = palettes[index % palettes.length];
    const params: Params = {
      type,
      seed: Math.floor(ctx.rnd() * 0x7fffffff),
      floors: type === 'arcology' ? 22 + Math.floor(ctx.rnd() * 6) : 9 + Math.floor(ctx.rnd() * 4),
      width: type === 'capsule' ? 1 : 4 + Math.floor(ctx.rnd() * 2),
      depth: 3 + Math.floor(ctx.rnd() * 2),
      clutter: 0.25 + ctx.rnd() * 0.15,
      signs: 0.42 + ctx.rnd() * 0.16,
      ac: 0.25,
      cables: 0.2,
      palette,
      opts: {},
      texts: {},
    };
    const built = generate(params, mats);
    const f = frame(ctx.track, spot.t);
    const toTrackX = -f.side.x * spot.sideSign;
    const toTrackZ = -f.side.z * spot.sideSign;
    built.group.position.set(spot.x, 0, spot.z);
    built.group.rotation.y = Math.atan2(toTrackX, toTrackZ);
    ctx.group.add(built.group);
    built.group.updateMatrixWorld(true);

    built.group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      ctx.resources.geo(obj.geometry);
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const material of materials) {
        ctx.resources.mat(material);
        const standard = material as THREE.MeshStandardMaterial;
        for (const tex of [standard.map, standard.normalMap, standard.roughnessMap, standard.emissiveMap, standard.aoMap]) {
          if (tex) ctx.resources.tex(tex);
        }
        if (material instanceof THREE.ShaderMaterial) {
          for (const uniform of Object.values(material.uniforms)) {
            const value = uniform?.value as THREE.Texture | undefined;
            if (value && value.isTexture) ctx.resources.tex(value);
          }
        }
      }
    });

    for (const animate of built.animators) {
      ctx.dynamics.push((dt, time) => animate(time, dt));
    }
    for (const source of built.steam) {
      if (steamSources.length < 8) {
        steamSources.push(source.clone().applyMatrix4(built.group.matrixWorld));
      }
    }
    for (const light of built.lights.slice(0, 2)) {
      if (accentLights.length >= 3) break;
      accentLights.push({
        pos: light.pos.clone().applyMatrix4(built.group.matrixWorld),
        color: light.color.getHex(),
        intensity: Math.min(8, Math.max(2, light.intensity)),
        distance: Math.min(46, Math.max(18, light.distance)),
      });
    }

    ctx.pending.value = Math.max(0, ctx.pending.value - 1);
    if (next >= placements.length) finalizeWeather();
  };

  // 每帧生成两栋楼：切图时不再一次性阻塞主线程，雨雾在队列结束后补上。
  ctx.pending.value = placements.length;
  ctx.dynamics.push(() => {
    buildNextBuilding();
    buildNextBuilding();
  });
  ctx.onDispose.push(() => {
    disposed = true;
  });
}

/**
 * 生成一整套程序化赛道布景：地面/路面/路缘/护栏/起跑线/加速带 +
 * 按地图主题切换的路外装饰。所有几何与材质在返回对象内管理生命周期。
 */
export function buildProceduralScenery(track: TrackLike, theme: MapTheme): ProceduralSceneryResult {
  const group = new THREE.Group();
  group.name = `procedural-scenery-${theme.id}`;

  const resources = new ResourceBag();
  const lib = new MaterialLibrary(resources);
  const batch = new GeometryBatch(resources);
  const center = new THREE.Vector3();
  let extent = 600;
  if (track.samples.length > 0) {
    for (const sample of track.samples) center.add(sample.point);
    center.multiplyScalar(1 / track.samples.length);
    for (const sample of track.samples) {
      extent = Math.max(extent, Math.hypot(sample.point.x - center.x, sample.point.z - center.z) + 220);
    }
  }

  const seed = hashString(theme.id) ^ Math.round(track.length * 13) ^ track.samples.length;
  const ctx: BuildContext = {
    track,
    theme,
    group,
    resources,
    lib,
    batch,
    rnd: mulberry32(seed),
    dynamics: [],
    pending: { value: 0 },
    onDispose: [],
    center,
    extent: Math.min(extent, 1600),
  };

  buildGroundAndTrack(ctx);
  switch (theme.id) {
    case 'city':
      addCity(ctx);
      break;
    case 'aegean':
      addAegean(ctx);
      break;
    case 'egypt':
      addEgypt(ctx);
      break;
    case 'snow':
      addSnow(ctx);
      break;
    case 'cyber':
      addCyber(ctx);
      break;
    default:
      addCity(ctx);
      break;
  }
  batch.build(group);

  let time = 0;
  let disposed = false;
  return {
    group,
    get ready(): boolean {
      return ctx.pending.value === 0;
    },
    update(dt: number): void {
      if (disposed) return;
      // 赛博材质的 uTime 由 Game 主循环统一推进，招牌/霓虹动画与雨保持同相。
      time = theme.id === 'cyber' ? shared.uTime.value : time + dt;
      for (const update of ctx.dynamics) update(dt, time);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      ctx.dynamics.length = 0;
      ctx.pending.value = 0;
      for (const cleanup of ctx.onDispose) cleanup();
      ctx.onDispose.length = 0;
      group.removeFromParent();
      group.clear();
      resources.dispose();
    },
  };
}
