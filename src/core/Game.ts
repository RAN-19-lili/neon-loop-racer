import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import { GAME_CONFIG, runtimeConfig, type AiDifficulty } from '../config/game';
import { MAPS, type MapId } from '../config/maps';
import { CameraRig } from './CameraRig';
import { SceneCore } from './Scene';
import { Track } from '../track/Track';
import { TrackItems, type TrackItemEvent } from '../track/TrackItems';
import { VisualParticles } from '../effects/Particles';
import { AudioManager } from '../audio/AudioManager';
import { Vehicle, type DriveInput } from '../vehicle/Vehicle';
import { RivalField } from '../ai/Rival';
import { formatTime, UI } from '../ui/UI';
import type { MapCar } from '../ui/MiniMap';
import { fetchLeaderboard, submitScore } from '../net/Leaderboard';
import { Multiplayer } from '../net/Multiplayer';
import { RemoteCars } from '../net/RemoteCars';
import { createRain } from '../cyber/engine/rain';
import { shared as cyberShared } from '../cyber/gen/materials';
import { createSnow, type SnowSystem } from '../effects/Snow';
import { createSnowAudio, type SnowAudioSystem } from '../effects/SnowAudio';
import { snowShared } from '../effects/SnowGround';

type GameState = 'menu' | 'countdown' | 'racing' | 'paused' | 'finished';

/**
 * 游戏总控：状态机 + 主循环 + 圈数判定 + 道具 + 存档。
 * 闭环：主菜单(选难度) → 倒计时 → 竞速 HUD → ESC 暂停 → 冲线结算 → 重开/回菜单
 */
export class Game {
  private readonly core: SceneCore;
  private readonly rig: CameraRig;
  private readonly world: CANNON.World;
  private readonly track: Track;
  private readonly trackItems: TrackItems;
  private readonly vehicle: Vehicle;
  private readonly rivals: RivalField;
  private readonly particles: VisualParticles;
  private readonly audio: AudioManager;
  private readonly ui: UI;
  private readonly multiplayer = new Multiplayer();
  private readonly remoteCars: RemoteCars;
  /** 赛博地图专属雨幕：全程只建一次，切图时切换可见性 */
  private readonly cyberRain: ReturnType<typeof createRain>;
  /** 雪地地图专属降雪与雪声：全程只建一次，切图时切换可见性/静音 */
  private readonly snow: SnowSystem;
  private readonly snowAudio: SnowAudioSystem;

  private readonly spectator = new URLSearchParams(window.location.search).get('view') === 'top';

  private state: GameState = 'menu';
  /** 暂停前状态：用于 ESC 恢复 */
  private pausedFrom: GameState = 'racing';
  private countdown = 0;
  private lastCountdownShown = Number.NaN;
  private raceTime = 0;
  private lapStartTime = 0;
  private lap = 1;
  /** 玩家上一帧的赛道进度（0~1），用于过起跑线判定 */
  private lastProgress = 0;
  /**
   * 本圈累积的正向行进弧长比例（可为负）。用 wrapDelta 累加每帧进度增量：
   * 往回跑会扣减，只有真正累计跑满一圈才可能计圈，彻底杜绝"起点来回蹭刷圈"。
   */
  private lapDistance = 0;
  /** 氮气播放边沿检测：只触发一次喷射音，不影响氮气计时 */
  private lastNitroActive = false;
  /** 软墙接触边沿：只在第一次撞路障时骤降速与提示，避免每帧重复惩罚 */
  private barrierTouching = false;
  /** 排行榜请求序号：快速切图时丢弃旧地图的迟到响应 */
  private lbRequestSeq = 0;
  /** 已完赛 AI 计数：结算名次按冲线先后，不按圈内进度 */
  private aiFinishCount = 0;
  private readonly aiFinishedFlags: boolean[] = Array.from(
    { length: GAME_CONFIG.ai.count }, () => false,
  );
  /** 把进度差环绕到 [-0.5, 0.5]，避免 0.99→0.01 被当成 -0.98 */
  private wrapDelta(d: number): number {
    let x = d;
    while (x > 0.5) x -= 1;
    while (x < -0.5) x += 1;
    return x;
  }
  private bestLap: number | null;
  private readonly keys = new Set<string>();

  constructor(sceneRoot: HTMLElement, uiRoot: HTMLElement) {
    this.core = new SceneCore(sceneRoot);

    this.world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.82, 0) });
    const ground = new CANNON.Body({ mass: 0, shape: new CANNON.Plane() });
    ground.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    this.world.addBody(ground);

    const savedMap = this.loadMapId();
    if (savedMap) runtimeConfig.mapId = savedMap;
    this.track = new Track(runtimeConfig.mapId);
    this.core.scene.add(this.track.group);

    // 赛道互动道具：加速带 / 路障 / 氮气
    this.trackItems = new TrackItems(this.track);
    this.core.scene.add(this.trackItems.group);

    this.vehicle = new Vehicle(this.world);
    const start = this.track.getStartTransform();
    this.vehicle.reset(start.position, start.yaw);
    this.vehicle.syncMesh(0);
    this.core.scene.add(this.vehicle.mesh);
    this.vehicle.attachSkidMarks(this.core.scene);

    this.particles = new VisualParticles();
    this.core.scene.add(this.particles.points);
    this.audio = new AudioManager();

    this.rivals = new RivalField(this.track, this.core.scene, this.world);

    this.rig = new CameraRig(this.core.camera);
    this.rig.update(this.vehicle.mesh, 1, 0);

    this.ui = new UI(uiRoot);
    this.ui.setMap(runtimeConfig.mapId);
    this.ui.updateMiniMapTrack(runtimeConfig.mapId);
    this.core.applyTheme(this.track.theme);
    this.audio.setSong(this.track.theme.bgm);
    this.remoteCars = new RemoteCars(this.core.scene);
    this.cyberRain = createRain({ camera: this.core.camera, shared: cyberShared, maxCount: 26000 });
    this.cyberRain.setDensity(0.24);
    this.cyberRain.mesh.visible = runtimeConfig.mapId === 'cyber';
    this.core.scene.add(this.cyberRain.mesh);
    this.snow = createSnow({ camera: this.core.camera, sharedUniforms: snowShared, maxCount: 24000 });
    this.snow.setDensity(0.32);
    this.snow.mesh.visible = runtimeConfig.mapId === 'snow';
    this.core.scene.add(this.snow.mesh);
    this.snowAudio = createSnowAudio({ src: 'audio/snowfall.mp3', maxVolume: 0.32 });
    this.snowAudio.setDensity(runtimeConfig.mapId === 'snow' ? 0.32 : 0);

    // 联机回调：连接状态与房间成员变化都反映到菜单 UI
    this.multiplayer.onStateChange = (state, msg) => {
      const labels = {
        offline: msg || '联机离线（单机模式）',
        connecting: '连接中…',
        connected: '已连接',
        error: msg || '连接失败',
      };
      this.ui.setMultiplayerStatus(labels[state], state);
    };
    this.multiplayer.onPeersChanged = () => {
      if (this.multiplayer.connected && this.multiplayer.room) {
        // 名单顺序稳定：自己排首位并标注（你），其余为队友
        const names = [
          this.ui.getPlayerName(),
          ...[...this.multiplayer.peers.values()].map((p) => p.name),
        ];
        this.ui.showRoom(this.multiplayer.room, this.multiplayer.peers.size, names);
      }
    };
    this.ui.onCreateRoom = () => this.createRoom();
    this.ui.onJoinRoom = (code) => this.joinRoom(code);
    this.ui.onLeaveRoom = () => this.leaveRoom();

    this.ui.onStart = () => this.startRace();
    this.ui.onRestart = () => this.startRace();
    this.ui.onMenu = () => this.toMenu();
    this.ui.onResume = () => this.resumeGame();
    this.ui.onQuit = () => this.quitGame();
    this.ui.onDifficultyChange = (d) => this.setDifficulty(d);
    this.ui.onMapChange = (id) => this.setMap(id);
    this.ui.onQualityChange = (high) => this.setQuality(high);
    this.ui.onAudioChange = (muted) => this.audio.setMuted(muted);
    this.ui.setAudioMuted(this.audio.isMuted());
    // VibeHub 默认流畅档：关闭阴影/Bloom、限制像素比，玩家可在设置里手动切高。
    this.setQuality(false);
    this.schedulePrewarm();

    this.bestLap = this.loadBest();
    // 恢复上次选择的难度
    const savedDifficulty = this.loadDifficulty();
    if (savedDifficulty) {
      runtimeConfig.difficulty = savedDifficulty;
      this.ui.setDifficulty(savedDifficulty);
    }
    this.rivals.setDifficulty(runtimeConfig.difficulty);

    if (this.spectator) {
      this.ui.hideAll();
    } else {
      this.ui.showMenu(this.bestLap);
      this.refreshLeaderboard();
      // 后台尝试连接联机后端；失败静默降级，不影响单机
      this.multiplayer.connect();
    }
    this.bindKeys();
  }

  /** 异步拉取当前地图的排行榜；后端不可用时 UI 显示离线提示，不影响游戏 */
  private refreshLeaderboard(): void {
    const mapId = runtimeConfig.mapId;
    const seq = ++this.lbRequestSeq;
    void fetchLeaderboard(10, mapId).then((items) => {
      if (seq !== this.lbRequestSeq || mapId !== runtimeConfig.mapId) return;
      this.ui.renderLeaderboard(items ?? [], items !== null);
    });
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
    this.core.sky.update(dt, this.core.camera.position);
    this.particles.update(dt);

    // 俯视观察模式：只接管相机，玩法逻辑不推进
    if (this.spectator) {
      let sx = 0;
      let sz = 0;
      for (const s of this.track.samples) {
        sx += s.point.x;
        sz += s.point.z;
      }
      sx /= this.track.samples.length;
      sz /= this.track.samples.length;
      this.core.camera.position.set(sx - 5, 95, sz + 95);
      this.core.camera.lookAt(sx, 0, sz - 5);
      this.core.camera.fov = 60;
      this.core.camera.updateProjectionMatrix();
      return;
    }

    let driveInput: DriveInput | null = null;

    if (this.state === 'countdown') {
      // 发车前彻底冻结车辆：清零速度与角速度，避免上一局惯性或物理沉降
      // 让赛车在倒计时里就"自己跑起来"，同时保持输入为空。
      this.vehicle.stop();
      this.countdown -= dt;
      const shown = Math.ceil(this.countdown);
      if (shown !== this.lastCountdownShown) {
        this.lastCountdownShown = shown;
        if (shown > 0) this.audio.playClick();
        else this.audio.playCountdownGo();
        this.ui.showCountdown(shown > 0 ? String(shown) : 'GO!');
      }

      if (this.countdown <= 0) {
        this.state = 'racing';
        this.ui.hideCountdown();
        this.ui.showHud();
        this.raceTime = 0;
        this.lapStartTime = 0;
        this.lap = 1;
        this.lastProgress = this.track.getProgress(this.vehicle.mesh.position);
        this.lapDistance = 0;
        this.ui.showLapFlash(1);
        // 开局自动送一次起步喷：按空格释放（复用氮气充能与触发逻辑）
        this.vehicle.addNitro();
        this.ui.showToast('起步喷已就位，按空格释放');
        // 第一圈掉落一个氮气道具
        this.trackItems.spawnPickupForLap(1);
      }
    }

    // 倒计时期间车辆已强制停止，不再推进刚体；暂停 / 结算 / 菜单同样冻结物理与 AI
    const active = this.state === 'racing';

    if (this.state === 'racing') {
      driveInput = this.readInput();
      this.vehicle.setInput(driveInput);
      this.raceTime += dt;
      this.rivals.update(dt, { progress: this.playerProgress, lane: 0 });
      // 记录 AI 冲线边沿：结算时玩家只应排在已冲线车辆之后
      for (let i = 0; i < this.rivals.rivals.length; i++) {
        if (this.rivals.rivals[i].finished && !this.aiFinishedFlags[i]) {
          this.aiFinishedFlags[i] = true;
          this.aiFinishCount++;
        }
      }
    }

    if (active) {
      this.vehicle.update(dt);
      this.world.step(1 / 60, dt, 3);
      this.vehicle.syncMesh(dt);
      if (this.state === 'racing') {
        const hardTurn = driveInput !== null && (
          driveInput.handbrake || (Math.abs(driveInput.steer) > 0.55 && this.vehicle.speed > 14)
        );
        if (hardTurn || (this.vehicle.speed > 28 && Math.random() < 0.35)) {
          this.emitWheelDust(hardTurn);
        }
        if (this.vehicle.nitroTime > 0 || this.vehicle.boostTime > 0) {
          this.emitExhaustSparks();
        }
      }
    }

    if (this.state === 'racing') {
      this.checkTrackBounds();
      this.checkLapByProgress();
      this.handleTrackItems(dt);
      this.ui.updateHud({
        speedKmh: this.vehicle.speed * 3.6,
        lap: this.lap,
        totalLaps: GAME_CONFIG.totalLaps,
        time: this.raceTime,
        lapTime: this.raceTime - this.lapStartTime,
        bestLap: this.bestLap,
        rank: this.calculateRank(),
        totalRacers: this.totalRacers,
        gear: 0,
        nitroCharges: this.vehicle.nitroCharges,
        nitroActive: this.vehicle.nitroTime > 0,
        boosting: this.vehicle.boostTime > 0,
      });
      this.updateMultiplayer(dt);
      this.updateMiniMap();
    }

    this.rig.update(this.vehicle.mesh, dt, this.vehicle.speed, {
      steer: driveInput?.steer ?? 0,
      handbrake: driveInput?.handbrake ?? false,
      nitro: this.vehicle.nitroTime > 0,
      boost: this.vehicle.boostTime > 0,
    });

    // 天气时间统一推进，雨/雪与其地面着色保持同相。
    cyberShared.uTime.value += dt;
    snowShared.uTime.value += dt;
    // 赛博雨幕跟随相机；其他地图完全不可见、不消耗填充率。
    const cyberActive = runtimeConfig.mapId === 'cyber';
    this.cyberRain.mesh.visible = cyberActive;
    if (cyberActive) this.cyberRain.update();
    // 雪地降雪：包围盒跟随相机，切到其他地图立刻隐藏。
    const snowActive = runtimeConfig.mapId === 'snow';
    this.snow.mesh.visible = snowActive;
    if (snowActive) this.snow.update();

    // 音频只挂现有事件与输入状态，不参与玩法判定
    const nitroActive = this.vehicle.nitroTime > 0;
    if (nitroActive && !this.lastNitroActive) this.audio.playNitro();
    this.lastNitroActive = nitroActive;
    const drifting = driveInput !== null && (
      driveInput.handbrake || (Math.abs(driveInput.steer) > 0.55 && this.vehicle.speed > 14)
    );
    this.audio.update(
      this.vehicle.speed, driveInput?.throttle ?? 0, nitroActive, drifting, dt,
    );
  }

  /** 联机同步：上报自身状态 + 平滑远程车 + 渲染远程车 */
  private updateMultiplayer(dt: number): void {
    this.multiplayer.update(dt, {
      x: this.vehicle.mesh.position.x,
      z: this.vehicle.mesh.position.z,
      yaw: this.vehicle.mesh.rotation.y,
      speed: this.vehicle.speed,
      // 与本地名次使用同一套全局进度定义，保证跨端名次可比
      progress: this.playerProgress,
      lap: this.lap,
      nitro: this.vehicle.nitroCharges,
    });
    this.remoteCars.sync(this.multiplayer.peers);
  }

  // ---------- 联机房间操作 ----------
  private createRoom(): void {
    const code = Multiplayer.generateRoom();
    this.multiplayer.connect();
    this.multiplayer.join(code, this.ui.getPlayerName(), 0xff2d95);
    this.ui.setRoomCode(code);
    this.ui.showToast(`房间已创建：${code}`);
  }

  private joinRoom(code: string): void {
    const clean = String(code).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean.length !== 4) {
      this.ui.showToast('请输入 4 位房间码');
      return;
    }
    this.multiplayer.connect();
    this.multiplayer.join(clean, this.ui.getPlayerName(), 0x4cc9f0);
    this.ui.showToast(`正在加入房间 ${clean}…`);
  }

  private leaveRoom(): void {
    this.multiplayer.leave();
    this.remoteCars.clear();
    this.ui.hideRoom('已退出房间');
    this.ui.showToast('已退出联机房间');
  }

  private updateMiniMap(): void {
    const cars: MapCar[] = this.rivals.rivals.map((rival) => ({
      x: rival.mesh.position.x,
      z: rival.mesh.position.z,
      yaw: rival.mesh.rotation.y,
      color: `#${rival.color.toString(16).padStart(6, '0')}`,
    }));
    for (const peer of this.multiplayer.peers.values()) {
      cars.push({
        x: peer.x, z: peer.z, yaw: peer.yaw,
        color: `#${peer.color.toString(16).padStart(6, '0')}`,
      });
    }
    cars.push({
      x: this.vehicle.mesh.position.x,
      z: this.vehicle.mesh.position.z,
      yaw: this.vehicle.mesh.rotation.y,
      color: '#ff2d95',
      isPlayer: true,
    });
    this.ui.updateMiniMap(cars, this.lap, GAME_CONFIG.totalLaps);
  }

  /** 玩家全局进度：已完成圈数 + 当前圈弧长比例 */
  private get playerProgress(): number {
    return (this.lap - 1) + this.track.getProgress(this.vehicle.mesh.position);
  }

  /** 名次：AI + 联机玩家 + 自己，按全局进度降序 */
  private calculateRank(): number {
    const all = [
      this.playerProgress,
      ...this.rivals.rivals.map((r) => r.progress),
      ...[...this.multiplayer.peers.values()].map((p) => p.progress),
    ];
    const sorted = [...all].sort((a, b) => b - a);
    return sorted.indexOf(this.playerProgress) + 1;
  }

  /**
   * 结算名次：玩家冲线瞬间，只统计已经冲线的 AI / 联机玩家。
   * 未完赛车辆进度再高也排在玩家之后，避免玩家 lap=4 时被误判第一。
   */
  private calculateFinishRank(): number {
    const finishedPeers = [...this.multiplayer.peers.values()]
      .filter((p) => p.progress >= GAME_CONFIG.totalLaps).length;
    return this.aiFinishCount + finishedPeers + 1;
  }

  /** 当前同场总车数：AI + 联机玩家 + 自己 */
  private get totalRacers(): number {
    return GAME_CONFIG.ai.count + this.multiplayer.peers.size + 1;
  }

  private readInput(): DriveInput {
    const has = (...keys: string[]) => keys.some((key) => this.keys.has(key));
    return {
      throttle: has('w', 'arrowup') ? 1 : 0,
      brake: has('s', 'arrowdown') ? 1 : 0,
      steer: (has('a', 'arrowleft') ? 1 : 0) - (has('d', 'arrowright') ? 1 : 0),
      handbrake: has('shift'), // 手刹漂移改到 Shift（空格让给氮气）
      nitro: has(' '),
    };
  }

  private checkTrackBounds(): void {
    const position = this.vehicle.mesh.position;
    const { distance, sample } = this.track.getNearestSample(position);
    const halfWidth = this.track.width / 2;
    const limit = halfWidth + GAME_CONFIG.track.offTrackMargin;
    // 软墙：车中心接近路缘时钳制在赛道内，只作用于玩家刚体；AI 仍按样条巡道
    const softLimit = halfWidth - 0.6;
    if (distance > softLimit) {
      const outside = new THREE.Vector3(
        position.x - sample.point.x, 0, position.z - sample.point.z,
      );
      if (outside.lengthSq() > 1e-6) {
        outside.normalize();
        this.vehicle.body.position.x = sample.point.x + outside.x * (softLimit + 0.08);
        this.vehicle.body.position.z = sample.point.z + outside.z * (softLimit + 0.08);
        // 只钳制位置，不再每帧反射/回推速度：否则贴墙时朝外分量会被反复消掉，
        // 玩家感觉像被瞬间刹停。减速只在首次接触时由 slowDownAtBarrier() 施加。
        this.vehicle.syncMesh(0);
      }
      if (!this.barrierTouching) {
        this.vehicle.slowDownAtBarrier();
        this.ui.showToast('撞上路障，速度降低');
        this.barrierTouching = true;
      }
    } else {
      this.barrierTouching = false;
    }

    if (distance > limit) {
      this.track.resetBodyToTrack(this.vehicle.body);
      this.vehicle.syncMesh(0);
      this.ui.showToast('冲出赛道，已回正');
      this.barrierTouching = false;
    }
  }

  /**
   * 圈数判定：累积"正向行进弧长"+ 正向跨线双条件。
   * 每帧把进度增量 wrap 到 [-0.5,0.5] 后累加到 lapDistance：
   *   - 往回跑：增量为负，lapDistance 扣减，不会刷圈；
   *   - 只有 lapDistance 累计接近一整圈（>0.85）且正向跨过起跑线时才计圈。
   * 同时解决"被套圈漏检查点"与"起点来回蹭刷圈"两类问题。
   */
  private checkLapByProgress(): void {
    const progress = this.track.getProgress(this.vehicle.mesh.position);
    const delta = this.wrapDelta(progress - this.lastProgress);
    this.lapDistance += delta;

    // 正向跨线：进度从 0.8+ 跳到 0.2-，且 wrap 增量为正（0.99→0.01 实际 +0.02）
    const crossedForward = this.lastProgress > 0.8 && progress < 0.2 && delta > 0;
    if (crossedForward && this.lapDistance > 0.85) {
      const lapTime = this.raceTime - this.lapStartTime;
      this.lapStartTime = this.raceTime;
      if (this.bestLap === null || lapTime < this.bestLap) {
        this.bestLap = lapTime;
        this.saveBest();
      }
      this.lap += 1;
      this.lapDistance = 0; // 新的一圈重新累计

      if (this.lap > GAME_CONFIG.totalLaps) {
        this.finish();
        return;
      }
      this.ui.showLapFlash(this.lap);
      this.ui.showToast(`完成第 ${this.lap - 1} 圈 · ${formatTime(lapTime)}`);
      // 每一圈在随机位置掉落一个氮气道具
      this.trackItems.spawnPickupForLap(this.lap);
    }
    this.lastProgress = progress;
  }

  /** 轮胎扬尘：后轮贴地扩散，漂移/高速时更明显，纯视觉不参与物理 */
  private emitWheelDust(heavy: boolean): void {
    const mesh = this.vehicle.mesh;
    const back = new THREE.Vector3(0, 0, 1).applyEuler(mesh.rotation).normalize();
    const groundY = -GAME_CONFIG.vehicle.rideHeight + 0.18;
    for (const x of [-0.72, 0.72]) {
      const origin = new THREE.Vector3(x, groundY, 1.9)
        .applyEuler(mesh.rotation).add(mesh.position);
      this.particles.emitDust(
        origin, back, heavy ? 3 : 1, 0x8f8678, 1.5 + this.vehicle.speed * 0.025,
      );
    }
  }

  /** 车尾红橙火星：纯视觉，跟随车体朝向，不参与物理 */
  private emitExhaustSparks(): void {
    const mesh = this.vehicle.mesh;
    const nitro = this.vehicle.nitroTime > 0;
    const back = new THREE.Vector3(0, 0, 1).applyEuler(mesh.rotation).normalize();
    for (const x of [-0.42, 0.42]) {
      const origin = new THREE.Vector3(x, 0.16, 2.45)
        .applyEuler(mesh.rotation).add(mesh.position);
      this.particles.emitSparks(
        origin, back, nitro ? 2 : 1,
        nitro ? 0xffb35e : 0xff8a3a,
        8 + this.vehicle.speed * 0.12,
      );
    }
  }

  /** 处理加速带 / 氮气道具交互 */
  private handleTrackItems(dt: number): void {
    const playerT = this.track.getProgress(this.vehicle.mesh.position);
    const events: TrackItemEvent[] = this.trackItems.update(dt, this.vehicle.mesh.position, playerT);
    for (const event of events) {
      if (event.type === 'boost') {
        this.vehicle.triggerBoostPad();
        this.particles.emitBurst(event.position, 14, 0xffd9a8);
        this.particles.emitBurst(event.position, 8, 0xffffff);
        this.audio.playBoost();
        this.ui.showToast('加速带！速度提升');
      } else if (event.type === 'pickup') {
        this.particles.emitBurst(event.position, 22, 0xffd45a);
        this.particles.emitBurst(event.position, 14, 0x8ffcff);
        this.audio.playPickup();
        if (this.vehicle.addNitro()) {
          this.ui.showToast('拾取氮气！按空格释放');
        } else {
          this.ui.showToast('氮气已满');
        }
      }
    }
  }

  private finish(): void {
    this.state = 'finished';
    this.vehicle.stop();
    this.audio.playFinish();
    const rank = this.calculateFinishRank();
    const totalRacers = this.totalRacers;
    this.ui.showResult({
      totalTime: this.raceTime,
      bestLap: this.bestLap,
      totalLaps: GAME_CONFIG.totalLaps,
      rank,
      totalRacers,
    });
    // 冲线后提交成绩到后端排行榜（异步、失败静默，不影响结算展示）
    if (this.raceTime > 0 && this.bestLap) {
      void submitScore({
        player: this.ui.getPlayerName(),
        totalMs: Math.round(this.raceTime * 1000),
        bestLapMs: Math.round(this.bestLap * 1000),
        rank,
        totalRacers,
        difficulty: runtimeConfig.difficulty,
        mapId: runtimeConfig.mapId,
      });
    }
  }

  private startRace(): void {
    this.resetRace();
    this.state = 'countdown';
    this.countdown = GAME_CONFIG.countdownSeconds;
    this.ui.showHud();
    // HUD 平时只在 racing 分支刷新；重开时显式写零，避免沿用上一局的残速读数
    this.ui.updateHud({
      speedKmh: 0,
      lap: 1,
      totalLaps: GAME_CONFIG.totalLaps,
      time: 0,
      lapTime: 0,
      bestLap: this.bestLap,
      rank: this.calculateRank(),
      totalRacers: this.totalRacers,
      gear: 0,
      nitroCharges: 0,
      nitroActive: false,
      boosting: false,
    });
    this.ui.showCountdown(String(this.countdown));
  }

  private toMenu(): void {
    this.state = 'menu';
    this.resetRace();
    this.ui.showMenu(this.bestLap);
    this.refreshLeaderboard();
  }

  /** ESC 暂停：冻结物理与 AI，显示暂停菜单 */
  private pauseGame(): void {
    if (this.state !== 'racing' && this.state !== 'countdown') return;
    this.pausedFrom = this.state;
    this.state = 'paused';
    this.vehicle.clearInput();
    this.ui.showPause();
  }

  private resumeGame(): void {
    if (this.state !== 'paused') return;
    this.state = this.pausedFrom;
    this.ui.hidePause();
    if (this.state === 'countdown') this.ui.showCountdown(String(Math.ceil(this.countdown)));
  }

  /** 退出游戏：尝试关闭窗口；浏览器不允许关闭时回主菜单 */
  private quitGame(): void {
    window.close();
    // 大多数浏览器禁止脚本关闭非脚本打开的窗口，1 秒后回菜单兜底
    window.setTimeout(() => {
      if (this.state === 'paused') this.toMenu();
    }, 800);
  }

  /** 主菜单/设置里切换 AI 难度 */
  private setDifficulty(difficulty: AiDifficulty): void {
    runtimeConfig.difficulty = difficulty;
    this.rivals.setDifficulty(difficulty);
    this.saveDifficulty(difficulty);
  }

  /** 切换赛道：重建赛道视觉、主题光照、加速带与小地图，保持玩法状态干净 */
  private setMap(mapId: MapId): void {
    if (mapId === this.track.mapId && this.state === 'menu') return;
    if (this.state !== 'menu') this.toMenu();
    runtimeConfig.mapId = mapId;
    this.saveMapId(mapId);
    // 已缓存且生成完毕：直接切换，无遮罩、无额外帧等待。
    if (this.track.isReady(mapId)) {
      this.applyMapState(mapId);
      this.ui.showToast(`已切换赛道：${MAPS[mapId].name}`);
      return;
    }
    // 尚未就绪：先显示加载遮罩，再把首次构建放到下一帧。
    this.ui.showLoading(`正在生成${MAPS[mapId].name}…`);
    const build = (): void => {
      this.applyMapState(mapId);
      const finish = (): void => {
        if (!this.track.scenery.ready) {
          requestAnimationFrame(finish);
          return;
        }
        this.ui.hideLoading();
        this.ui.showToast(`已切换赛道：${MAPS[mapId].name}`);
      };
      requestAnimationFrame(finish);
    };
    requestAnimationFrame(build);
  }

  /** 将指定地图的赛道、天气、排名与菜单状态切换为当前状态 */
  private applyMapState(mapId: MapId): void {
    this.track.loadMap(mapId);
    this.core.applyTheme(this.track.theme);
    this.audio.setSong(this.track.theme.bgm);
    this.cyberRain.mesh.visible = mapId === 'cyber';
    this.snow.mesh.visible = mapId === 'snow';
    this.snowAudio.setDensity(mapId === 'snow' ? 0.32 : 0);
    this.trackItems.rebuildBoostPads();
    this.bestLap = this.loadBest();
    this.resetRace();
    this.ui.showMenu(this.bestLap);
    this.refreshLeaderboard();
  }

  /** 启动后利用空闲时间预生成赛博赛道，首次切换也不必等待 */
  private schedulePrewarm(): void {
    window.setTimeout(() => this.track.prewarm(['cyber']), 0);
  }

  /** 画质切换：控制阴影、像素比与 Bloom 后处理 */
  private setQuality(high: boolean): void {
    this.core.renderer.shadowMap.enabled = high;
    this.core.renderer.setPixelRatio(high ? Math.min(window.devicePixelRatio, 1.5) : 1);
    this.core.setBloomEnabled(high);
    this.particles.setEnabled(high);
    this.ui.setQuality(high);
  }

  private resetRace(): void {
    const start = this.track.getStartTransform();
    this.vehicle.reset(start.position, start.yaw);
    this.vehicle.syncMesh(0);
    this.raceTime = 0;
    this.lapStartTime = 0;
    this.lap = 1;
    this.lastProgress = this.track.getProgress(this.vehicle.mesh.position);
    this.lapDistance = 0;
    this.lastCountdownShown = Number.NaN;
    this.rivals.reset();
    this.trackItems.reset();
    this.particles.reset();
    this.lastNitroActive = false;
    this.barrierTouching = false;
    this.aiFinishCount = 0;
    this.aiFinishedFlags.fill(false);
  }

  private get bestKey(): string {
    return `${GAME_CONFIG.storageKey}:${runtimeConfig.mapId}`;
  }

  private loadBest(): number | null {
    try {
      const raw = localStorage.getItem(this.bestKey);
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
    try {
      localStorage.setItem(this.bestKey, JSON.stringify({ bestLap: this.bestLap }));
    } catch { /* 忽略隐私模式下的存储异常 */ }
  }

  private loadMapId(): MapId | null {
    try {
      const raw = localStorage.getItem(GAME_CONFIG.mapKey);
      if (raw && Object.prototype.hasOwnProperty.call(MAPS, raw)) return raw as MapId;
    } catch { /* 忽略隐私模式下的存储异常 */ }
    return null;
  }

  private saveMapId(mapId: MapId): void {
    try {
      localStorage.setItem(GAME_CONFIG.mapKey, mapId);
    } catch { /* 忽略隐私模式下的存储异常 */ }
  }

  private loadDifficulty(): AiDifficulty | null {
    try {
      const raw = localStorage.getItem(GAME_CONFIG.difficultyKey);
      if (raw === 'rookie' || raw === 'normal' || raw === 'pro') return raw;
    } catch { /* 忽略隐私模式下的存储异常 */ }
    return null;
  }

  private saveDifficulty(difficulty: AiDifficulty): void {
    try {
      localStorage.setItem(GAME_CONFIG.difficultyKey, difficulty);
    } catch { /* 忽略 */ }
  }

  private bindKeys(): void {
    window.addEventListener('keydown', (event) => {
      const key = event.key.toLowerCase();
      if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' ', 'shift'].includes(key)) {
        event.preventDefault();
      }
      this.keys.add(key);
      if (event.code === 'Space') this.keys.add(' ');

      // ESC：暂停 / 继续（设置面板打开时先返回暂停面板）
      if (event.key === 'Escape') {
        if (this.state === 'paused') {
          if (!this.ui.isPauseVisible()) return;
          this.resumeGame();
        } else {
          this.pauseGame();
        }
        return;
      }

      if ((key === 'enter') && (this.state === 'menu' || this.state === 'finished')) {
        this.startRace();
      }
      if (key === 'r' && this.state === 'racing') {
        this.track.resetBodyToTrack(this.vehicle.body);
        this.vehicle.syncMesh(0);
        // 回正后重新同步进度，避免位置跳变被误判为跨线/计圈
        this.lastProgress = this.track.getProgress(this.vehicle.mesh.position);
        this.lapDistance = 0;
        this.ui.showToast('已回到赛道');
      }
    });

    window.addEventListener('keyup', (event) => {
      this.keys.delete(event.key.toLowerCase());
      if (event.code === 'Space') this.keys.delete(' ');
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      if (this.state === 'racing') this.pauseGame();
    });
  }
}
