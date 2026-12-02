import * as CANNON from 'cannon-es';
import { GAME_CONFIG } from '../config/game';
import { CameraRig } from './CameraRig';
import { SceneCore } from './Scene';
import { Track } from '../track/Track';
import { Vehicle, type DriveInput } from '../vehicle/Vehicle';
import { RivalField } from '../ai/Rival';
import { formatTime, UI } from '../ui/UI';
import type { MapCar } from '../ui/MiniMap';

type GameState = 'menu' | 'countdown' | 'racing' | 'finished';

/**
 * 游戏总控：状态机 + 主循环 + 圈数判定 + 存档。
 * 闭环：主菜单 → 倒计时 → 竞速 HUD → 冲线结算 → 重开 / 回菜单
 */
export class Game {
  private readonly core: SceneCore;
  private readonly rig: CameraRig;
  private readonly world: CANNON.World;
  private readonly track: Track;
  private readonly vehicle: Vehicle;
  private readonly rivals: RivalField;
  private readonly ui: UI;

  // 俯视观察模式（?view=top）：仅用于检查场景布局 / 答辩全景截图，
  // 只接管相机，不影响驾驶、碰撞、圈数、名次等任何玩法逻辑。
  private readonly spectator = new URLSearchParams(window.location.search).get('view') === 'top';

  private state: GameState = 'menu';
  private countdown = 0;
  private lastCountdownShown = Number.NaN;
  private raceTime = 0;
  private lapStartTime = 0;
  private lap = 1;
  private nextCheckpoint = 1;
  private bestLap: number | null;
  private readonly keys = new Set<string>();

  constructor(sceneRoot: HTMLElement, uiRoot: HTMLElement) {
    this.core = new SceneCore(sceneRoot);

    // 物理世界：先放一个静态地面，后续扩展碰撞体时直接复用
    this.world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.82, 0) });
    const ground = new CANNON.Body({ mass: 0, shape: new CANNON.Plane() });
    ground.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    this.world.addBody(ground);

    this.track = new Track();
    this.core.scene.add(this.track.group);

    this.vehicle = new Vehicle(this.world);
    const start = this.track.getStartTransform();
    this.vehicle.reset(start.position, start.yaw);
    this.vehicle.syncMesh(0);
    this.core.scene.add(this.vehicle.mesh);

    // AI 对手车队：沿样条巡道，参与名次排序，带碰撞体防止穿模
    this.rivals = new RivalField(this.track, this.core.scene, this.world);

    this.rig = new CameraRig(this.core.camera);
    this.rig.update(this.vehicle.mesh, 1, 0);

    this.ui = new UI(uiRoot);
    this.ui.onStart = () => this.startRace();
    this.ui.onRestart = () => this.startRace();
    this.ui.onMenu = () => this.toMenu();

    this.bestLap = this.loadBest();
    if (this.spectator) {
      this.ui.hideAll();
    } else {
      this.ui.showMenu(this.bestLap);
    }
    this.bindKeys();
  }

  start(): void {
    const loop = () => {
      requestAnimationFrame(loop);
      const dt = Math.min(this.core.clock.getDelta(), 0.05);
      this.update(dt);
      this.core.render();
    };
    loop();
  }

  private update(dt: number): void {
    this.track.update(dt);
    // 大气天空：推进时间与相机跟随（玩法无关，俯视模式同样生效）
    this.core.sky.update(dt, this.core.camera.position);

    // 俯视观察模式：相机固定俯瞰赛道全景，立即返回，玩法逻辑不推进
    if (this.spectator) {
      const c = this.track.getPointAt(0).point.clone();
      // 用赛道采样中心作为俯瞰目标
      let sx = 0;
      let sz = 0;
      for (const s of this.track.samples) {
        sx += s.point.x;
        sz += s.point.z;
      }
      sx /= this.track.samples.length;
      sz /= this.track.samples.length;
      c.set(sx, 0, sz);
      this.core.camera.position.set(sx - 5, 95, sz + 95);
      this.core.camera.lookAt(sx, 0, sz - 5);
      this.core.camera.fov = 60;
      this.core.camera.updateProjectionMatrix();
      return;
    }

    if (this.state === 'countdown') {
      this.vehicle.clearInput();
      this.countdown -= dt;
      const shown = Math.ceil(this.countdown);
      if (shown !== this.lastCountdownShown) {
        this.lastCountdownShown = shown;
        this.ui.showCountdown(shown > 0 ? String(shown) : 'GO!');
      }
      if (this.countdown <= 0) {
        this.state = 'racing';
        this.ui.hideCountdown();
        this.ui.showHud();
        this.raceTime = 0;
        this.lapStartTime = 0;
        this.lap = 1;
        this.nextCheckpoint = 1;
        this.ui.showLapFlash(1);
      }
    }

    // 只有倒计时和竞速中才推进物理；结算/菜单画面冻结，车辆真正停下
    const active = this.state === 'countdown' || this.state === 'racing';

    if (this.state === 'racing') {
      this.vehicle.setInput(this.readInput());
      this.raceTime += dt;
      // AI 先推进并同步碰撞体，让本帧物理步进就能处理车车碰撞
      this.rivals.update(dt, { progress: this.playerProgress, lane: 0 });
    }

    if (active) {
      // 顺序：AI 就位 → 施力 → 物理步进 → 同步渲染网格
      this.vehicle.update();
      this.world.step(1 / 60, dt, 3);
      this.vehicle.syncMesh(dt);
    }

    if (this.state === 'racing') {
      this.checkTrackBounds();
      this.checkCheckpoints();
      this.ui.updateHud({
        speedKmh: this.vehicle.speed * 3.6,
        lap: this.lap,
        totalLaps: GAME_CONFIG.totalLaps,
        time: this.raceTime,
        bestLap: this.bestLap,
        rank: this.calculateRank(),
        totalRacers: GAME_CONFIG.ai.count + 1,
      });
      this.updateMiniMap();
    }

    this.rig.update(this.vehicle.mesh, dt, this.vehicle.speed);
  }

  /**
   * 刷新 HUD 实时路线图：把玩家与所有 AI 的世界坐标/朝向收集起来。
   * 用渲染网格的 mesh.rotation.y（与物理刚体同步），保证箭头朝向与车身一致。
   */
  private updateMiniMap(): void {
    const cars: MapCar[] = this.rivals.rivals.map((rival) => ({
      x: rival.mesh.position.x,
      z: rival.mesh.position.z,
      yaw: rival.mesh.rotation.y,
      color: `#${rival.color.toString(16).padStart(6, '0')}`,
    }));
    cars.push({
      x: this.vehicle.mesh.position.x,
      z: this.vehicle.mesh.position.z,
      yaw: this.vehicle.mesh.rotation.y,
      color: '#ff2d95',
      isPlayer: true,
    });
    this.ui.updateMiniMap(cars, this.lap, GAME_CONFIG.totalLaps);
  }

  /** 玩家全局进度，口径与 AI 一致：已完成圈数 + 当前圈弧长比例 */
  private get playerProgress(): number {
    return (this.lap - 1) + this.track.getProgress(this.vehicle.mesh.position);
  }

  /** 名次：把所有车的全局进度降序排序，找玩家所在位置 */
  private calculateRank(): number {
    const all = [this.playerProgress, ...this.rivals.rivals.map((r) => r.progress)];
    const sorted = [...all].sort((a, b) => b - a);
    return sorted.indexOf(this.playerProgress) + 1;
  }

  private readInput(): DriveInput {
    const has = (...keys: string[]) => keys.some((key) => this.keys.has(key));
    return {
      throttle: has('w', 'arrowup') ? 1 : 0,
      brake: has('s', 'arrowdown') ? 1 : 0,
      steer: (has('a', 'arrowleft') ? 1 : 0) - (has('d', 'arrowright') ? 1 : 0),
      handbrake: has(' '),
    };
  }

  /** 冲出赛道边界自动回正，避免玩家卡在场外 */
  private checkTrackBounds(): void {
    const position = this.vehicle.mesh.position;
    const { distance } = this.track.getNearestSample(position);
    const limit = GAME_CONFIG.track.width / 2 + GAME_CONFIG.track.offTrackMargin;
    if (distance > limit) {
      this.track.resetBodyToTrack(this.vehicle.body);
      this.vehicle.syncMesh(0);
      this.ui.showToast('冲出赛道，已回正');
    }
  }

  /** 必须按顺序通过检查点，通过 0 号门才算完成一圈 */
  private checkCheckpoints(): void {
    const target = this.track.checkpoints[this.nextCheckpoint];
    const position = this.vehicle.mesh.position;
    const dx = position.x - target.x;
    const dz = position.z - target.z;
    const radius = GAME_CONFIG.track.checkpointRadius;
    if (dx * dx + dz * dz > radius * radius) return;

    if (this.nextCheckpoint !== 0) {
      this.nextCheckpoint = (this.nextCheckpoint + 1) % this.track.checkpoints.length;
      return;
    }

    const lapTime = this.raceTime - this.lapStartTime;
    this.lapStartTime = this.raceTime;
    if (this.bestLap === null || lapTime < this.bestLap) {
      this.bestLap = lapTime;
      this.saveBest();
    }
    this.lap += 1;

    if (this.lap > GAME_CONFIG.totalLaps) {
      this.finish();
      return;
    }
    this.ui.showLapFlash(this.lap);
    this.ui.showToast(`完成第 ${this.lap - 1} 圈 · ${formatTime(lapTime)}`);
    this.nextCheckpoint = 1;
  }

  private finish(): void {
    this.state = 'finished';
    this.vehicle.stop();
    this.ui.showResult({
      totalTime: this.raceTime,
      bestLap: this.bestLap,
      totalLaps: GAME_CONFIG.totalLaps,
      rank: this.calculateRank(),
      totalRacers: GAME_CONFIG.ai.count + 1,
    });
  }

  private startRace(): void {
    this.resetRace();
    this.state = 'countdown';
    this.countdown = GAME_CONFIG.countdownSeconds;
    this.ui.showHud();
    this.ui.showCountdown(String(this.countdown));
  }

  private toMenu(): void {
    this.state = 'menu';
    this.resetRace();
    this.ui.showMenu(this.bestLap);
  }

  private resetRace(): void {
    const start = this.track.getStartTransform();
    this.vehicle.reset(start.position, start.yaw);
    this.vehicle.syncMesh(0);
    this.raceTime = 0;
    this.lapStartTime = 0;
    this.lap = 1;
    this.nextCheckpoint = 1;
    this.lastCountdownShown = Number.NaN;
    this.rivals.reset();
  }

  private loadBest(): number | null {
    try {
      const raw = localStorage.getItem(GAME_CONFIG.storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { bestLap?: number };
      return typeof parsed.bestLap === 'number' && Number.isFinite(parsed.bestLap)
        ? parsed.bestLap
        : null;
    } catch {
      return null;
    }
  }

  private saveBest(): void {
    localStorage.setItem(GAME_CONFIG.storageKey, JSON.stringify({ bestLap: this.bestLap }));
  }

  private bindKeys(): void {
    window.addEventListener('keydown', (event) => {
      const key = event.key.toLowerCase();
      if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) {
        event.preventDefault();
      }
      this.keys.add(key);
      if (event.code === 'Space') this.keys.add(' ');

      if ((key === 'enter' || event.code === 'Space') &&
          (this.state === 'menu' || this.state === 'finished')) {
        this.startRace();
      }
      if (key === 'r' && this.state === 'racing') {
        this.track.resetBodyToTrack(this.vehicle.body);
        this.vehicle.syncMesh(0);
        this.ui.showToast('已回到赛道');
      }
      // 视角固定为追尾相机，不再提供 C 键切换座舱视角
    });

    window.addEventListener('keyup', (event) => {
      this.keys.delete(event.key.toLowerCase());
      if (event.code === 'Space') this.keys.delete(' ');
    });
    window.addEventListener('blur', () => this.keys.clear());
  }
}
