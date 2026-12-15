import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { GAME_CONFIG } from '../config/game';
import { getMap, LAYOUTS, type MapId, type MapTheme } from '../config/maps';
import { getRoadTexture } from '../core/ProceduralTextures';
import { buildProceduralScenery } from './ProceduralScenery';

const UP = new THREE.Vector3(0, 1, 0);

export interface TrackSample {
  point: THREE.Vector3;
  tangent: THREE.Vector3;
}

interface CachedMap {
  id: MapId;
  theme: MapTheme;
  curve: THREE.CatmullRomCurve3;
  samples: TrackSample[];
  checkpoints: THREE.Vector3[];
  group: THREE.Group;
  scenery: ReturnType<typeof buildProceduralScenery>;
}

/** 闭合赛道：样条生成路面 + 检查点 + 脱界回正，支持运行时换图 */
export class Track {
  readonly group = new THREE.Group();
  curve!: THREE.CatmullRomCurve3;
  readonly samples: TrackSample[] = [];
  readonly checkpoints: THREE.Vector3[] = [];
  scenery!: ReturnType<typeof buildProceduralScenery>;

  private currentMapId: MapId = 'city';
  private currentTheme: MapTheme = getMap('city');
  private currentWidth = getMap('city').width;
  private readonly cache = new Map<MapId, CachedMap>();
  private currentCached: CachedMap | null = null;

  get mapId(): MapId {
    return this.currentMapId;
  }

  get theme(): MapTheme {
    return this.currentTheme;
  }

  get width(): number {
    return this.currentWidth;
  }

  constructor(mapId: MapId = 'city') {
    this.loadMap(mapId);
  }

  /** 运行时切换地图：优先复用缓存，只有首次进入才生成视觉 */
  loadMap(id: MapId): void {
    if (this.currentCached) this.group.remove(this.currentCached.group);
    const cached = this.cache.get(id) ?? this.buildMap(id);
    if (!this.cache.has(id)) this.cache.set(id, cached);
    this.restore(cached);
  }

  /** 目标地图是否已缓存且布景全部生成完毕，可用于无加载动画直通切换 */
  isReady(id: MapId): boolean {
    const cached = this.cache.get(id);
    return !!cached && cached.scenery.ready;
  }

  /** 空闲时预生成指定地图；不打断当前赛道的渲染与状态 */
  prewarm(ids: readonly MapId[]): void {
    const active = this.currentCached;
    const activeSamples = [...this.samples];
    const activeCheckpoints = [...this.checkpoints];
    for (const id of ids) {
      if (this.cache.has(id)) continue;
      if (active) this.group.remove(active.group);
      const built = this.buildMap(id);
      this.cache.set(id, built);
    }
    if (active) this.restore(active, activeSamples, activeCheckpoints);
  }

  /** 构建一张地图的完整视觉，保存到缓存供后续切换复用 */
  private buildMap(id: MapId): CachedMap {
    const theme = getMap(id);
    this.currentMapId = theme.id;
    this.currentTheme = theme;
    this.currentWidth = theme.width;

    // 控制点全部位于 y=0 平面；centripetal 避免急弯处自交。
    const controlPoints = LAYOUTS[theme.id].points.map(
      ([x, z]) => new THREE.Vector3(x, 0, z),
    );
    this.curve = new THREE.CatmullRomCurve3(controlPoints, true, 'centripetal', 0.5);
    this.samples.length = 0;
    this.checkpoints.length = 0;
    this.buildSamples();
    this.buildCheckpoints();

    const group = new THREE.Group();
    group.name = `track-${theme.id}`;
    this.buildRoad(group);
    this.scenery = buildProceduralScenery(this, theme);
    group.add(this.scenery.group);

    return {
      id: theme.id,
      theme,
      curve: this.curve,
      samples: [...this.samples],
      checkpoints: [...this.checkpoints],
      group,
      scenery: this.scenery,
    };
  }

  /** 把缓存地图恢复为当前活动状态 */
  private restore(
    cached: CachedMap,
    savedSamples = cached.samples,
    savedCheckpoints = cached.checkpoints,
  ): void {
    this.currentCached = cached;
    this.currentMapId = cached.id;
    this.currentTheme = cached.theme;
    this.currentWidth = cached.theme.width;
    this.curve = cached.curve;
    this.samples.length = 0;
    for (const sample of savedSamples) this.samples.push(sample);
    this.checkpoints.length = 0;
    for (const point of savedCheckpoints) this.checkpoints.push(point);
    this.scenery = cached.scenery;
    this.group.add(cached.group);
  }

  /** 按弧长均匀采样，供定位、回正与检查点使用 */
  private buildSamples(): void {
    const count = GAME_CONFIG.track.samples;
    for (let i = 0; i < count; i++) {
      const t = i / count;
      this.samples.push({
        point: this.curve.getPointAt(t),
        tangent: this.curve.getTangentAt(t).normalize(),
      });
    }
  }

  /** 路面网格：沿样条铺带状 BufferGeometry，用主题贴图材质并保留 uv 重复 */
  private buildRoad(target: THREE.Group): void {
    const count = GAME_CONFIG.track.samples;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const halfWidth = this.width / 2;

    for (let i = 0; i <= count; i++) {
      const t = i / count;
      const sample = this.samples[i % count];
      const side = new THREE.Vector3().crossVectors(sample.tangent, UP).normalize();

      // 略沉到平面之下，避免与起跑线/加速带贴花产生 z-fighting。
      positions.push(
        sample.point.x - side.x * halfWidth, -0.05, sample.point.z - side.z * halfWidth,
      );
      positions.push(
        sample.point.x + side.x * halfWidth, -0.05, sample.point.z + side.z * halfWidth,
      );
      uvs.push(0, t, 1, t);
    }

    for (let i = 0; i < count; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    // 贴图由缓存提供，这里克隆一份供本图独占，切换地图时可安全释放。
    const texture = getRoadTexture(this.theme.roadStyle).clone();
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(1, GAME_CONFIG.track.uvRepeat);
    texture.needsUpdate = true;

    const material = new THREE.MeshStandardMaterial({
      map: texture,
      roughness: 0.9,
      metalness: 0,
      side: THREE.DoubleSide,
    });

    const road = new THREE.Mesh(geometry, material);
    road.receiveShadow = true;
    target.add(road);
  }

  /** 检查点门：按顺序通过才算有效圈 */
  private buildCheckpoints(): void {
    const count = GAME_CONFIG.track.checkpointCount;
    for (let i = 0; i < count; i++) {
      const sample = this.samples[Math.floor((i / count) * this.samples.length)];
      const point = sample.point;
      this.checkpoints.push(point.clone());
    }
  }

  /** 起跑位置与朝向：车头 -Z 对齐赛道切线 */
  getStartTransform(): { position: THREE.Vector3; yaw: number } {
    const start = this.samples[0];
    return {
      position: start.point.clone().setY(GAME_CONFIG.vehicle.rideHeight),
      yaw: Math.atan2(-start.tangent.x, -start.tangent.z),
    };
  }

  /** 赛道总弧长（米），AI 用它把速度换算成每秒推进的 t 增量 */
  get length(): number {
    return this.curve.getLength();
  }

  /**
   * 起跑线后方的发车格位置：t 为负数表示沿赛道反方向退 backMeters 米。
   * 玩家在 t=0 的起跑线，AI 排在 t<0（即尚未过线），避免"AI 站在起点前方"的问题。
   */
  getGridBehindStart(backMeters: number, laneOffset: number): THREE.Vector3 {
    const t = -backMeters / this.length;
    const { point, tangent } = this.getPointAt(t);
    const side = new THREE.Vector3().crossVectors(tangent, UP).normalize();
    return point.clone().addScaledVector(side, laneOffset).setY(GAME_CONFIG.vehicle.rideHeight);
  }

  /** 起跑线后方的朝向（与赛道切线一致） */
  getGridYawBehindStart(backMeters: number): number {
    const { tangent } = this.getPointAt(-backMeters / this.length);
    return Math.atan2(-tangent.x, -tangent.z);
  }

  /** 按归一化弧长 t 取赛道上的位置与朝向，供 AI 沿中心线巡道 */
  getPointAt(t: number): { point: THREE.Vector3; tangent: THREE.Vector3 } {
    const wrapped = ((t % 1) + 1) % 1;
    return {
      point: this.curve.getPointAt(wrapped),
      tangent: this.curve.getTangentAt(wrapped).normalize(),
    };
  }

  /** 把世界坐标投影成最近的赛道弧长 t（0~1），名次排序用 */
  getProgress(point: THREE.Vector3): number {
    let bestDistance = Infinity;
    let bestIndex = 0;
    for (let i = 0; i < this.samples.length; i++) {
      const sample = this.samples[i];
      const dx = point.x - sample.point.x;
      const dz = point.z - sample.point.z;
      const distanceSq = dx * dx + dz * dz;
      if (distanceSq < bestDistance) {
        bestDistance = distanceSq;
        bestIndex = i;
      }
    }
    return bestIndex / this.samples.length;
  }

  /** 找最近的赛道采样点（脱界判定与回正都用它） */
  getNearestSample(point: THREE.Vector3): { distance: number; sample: TrackSample } {
    let bestDistance = Infinity;
    let bestSample = this.samples[0];
    for (const sample of this.samples) {
      const dx = point.x - sample.point.x;
      const dz = point.z - sample.point.z;
      const distanceSq = dx * dx + dz * dz;
      if (distanceSq < bestDistance) {
        bestDistance = distanceSq;
        bestSample = sample;
      }
    }
    return { distance: Math.sqrt(bestDistance), sample: bestSample };
  }

  /** 冲出边界后把车放回最近赛道点，速度清零 */
  resetBodyToTrack(body: CANNON.Body): void {
    const { sample } = this.getNearestSample(
      new THREE.Vector3(body.position.x, 0, body.position.z),
    );
    body.position.set(sample.point.x, GAME_CONFIG.vehicle.rideHeight, sample.point.z);
    body.quaternion.setFromEuler(0, Math.atan2(-sample.tangent.x, -sample.tangent.z), 0);
    body.velocity.set(0, 0, 0);
    body.angularVelocity.set(0, 0, 0);
  }

  /** 每帧推进场景动画（由并行实现的程序化场景提供） */
  update(dt: number): void {
    this.scenery.update(dt);
    // 已缓存但还在分帧生成的地图继续在后台完成，切过去时可直接使用。
    for (const cached of this.cache.values()) {
      if (cached !== this.currentCached && !cached.scenery.ready) {
        cached.scenery.update(dt);
      }
    }
  }
}
