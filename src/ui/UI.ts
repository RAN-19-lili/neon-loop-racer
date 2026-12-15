import './ui.css';
import { MiniMap, type MapCar } from './MiniMap';
import { DIFFICULTIES, type AiDifficulty } from '../config/game';
import { MAPS, MAP_ORDER, type MapId } from '../config/maps';
import type { ScoreEntry } from '../net/Leaderboard';

export interface HudData {
  speedKmh: number;
  lap: number;
  totalLaps: number;
  time: number;
  lapTime: number;
  bestLap: number | null;
  rank: number;
  totalRacers: number;
  gear: number;
  nitroCharges: number;
  nitroActive: boolean;
  boosting: boolean;
}

export interface ResultData {
  totalTime: number;
  bestLap: number | null;
  totalLaps: number;
  rank: number;
  totalRacers: number;
}

/** 把秒格式化成 mm:ss.cc */
export function formatTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds - minutes * 60;
  return `${String(minutes).padStart(2, '0')}:${rest.toFixed(2).padStart(5, '0')}`;
}

/**
 * 纯 DOM 实现的菜单 / 倒计时 / HUD / 暂停 / 设置 / 结算界面。
 * HUD 布局参考 LibreCorsa 的底部信息栏（档位 + 速度 + 圈数 + 名次 + 计时），
 * 但代码为本项目独立实现，不引入其任何素材或依赖。
 */
export class UI {
  onStart?: () => void;
  onRestart?: () => void;
  onMenu?: () => void;
  onResume?: () => void;
  onQuit?: () => void;
  onDifficultyChange?: (difficulty: AiDifficulty) => void;
  onMapChange?: (mapId: MapId) => void;
  onQualityChange?: (high: boolean) => void;
  onAudioChange?: (muted: boolean) => void;
  onSplashStart?: () => void;
  onCreateRoom?: () => void;
  onJoinRoom?: (code: string) => void;
  onLeaveRoom?: () => void;

  private readonly menu: HTMLElement;
  private readonly countdown: HTMLElement;
  private readonly lapFlash: HTMLElement;
  private readonly hud: HTMLElement;
  private readonly result: HTMLElement;
  private readonly pause: HTMLElement;
  private readonly settings: HTMLElement;
  private readonly toast: HTMLElement;
  private readonly menuBest: HTMLElement;
  private readonly rank: HTMLElement;
  private readonly speed: HTMLElement;
  private readonly lap: HTMLElement;
  private readonly time: HTMLElement;
  private readonly lapTime: HTMLElement;
  private readonly best: HTMLElement;
  private readonly gear: HTMLElement;
  private readonly nitroBar: HTMLElement;
  private readonly nitroText: HTMLElement;
  private readonly status: HTMLElement;
  private readonly resultBody: HTMLElement;
  private readonly minimap: HTMLElement;
  private readonly miniMap: MiniMap;
  private readonly playerName: HTMLInputElement;
  private readonly lbList: HTMLElement;
  private readonly lbStatus: HTMLElement;
  private readonly roomCode: HTMLInputElement;
  private readonly roomStatus: HTMLElement;
  private readonly createRoomBtn: HTMLButtonElement;
  private readonly joinRoomBtn: HTMLButtonElement;
  private readonly leaveRoomBtn: HTMLButtonElement;
  private readonly splash: HTMLElement;
  private readonly splashStartBtn: HTMLButtonElement;
  private readonly switchLoading: HTMLElement;
  private readonly switchLoadingText: HTMLElement;
  private readonly difficultyButtons: HTMLElement[] = [];
  private readonly mapButtons: HTMLElement[] = [];
  private toastTimer = 0;
  private lapFlashTimer = 0;
  private difficulty: AiDifficulty = 'normal';
  private mapId: MapId = 'city';

  constructor(root: HTMLElement) {
    root.innerHTML = `
      <div class="splash" id="splash">
        <div class="splash-bg" id="splashBg"></div>
        <div class="splash-grid"></div>
        <div class="splash-flare"></div>
        <div class="splash-content">
          <div class="splash-kicker">NEON LOOP RACER · 2026 EDITION</div>
          <h1 class="splash-title">霓虹环道</h1>
          <div class="splash-sub">五张主题赛道 · 三圈竞速 · 与 AI 对手争夺领奖台</div>
          <div class="splash-line"></div>
          <div class="splash-tags"><span>霓虹夜城</span><span>雪地大冒险</span><span>十一城</span><span>情迷爱琴海</span><span>法老金字塔</span></div>
          <button id="splashStartBtn" class="splash-btn">进入竞速 →</button>
          <div class="splash-hint">WASD 驾驶 · SHIFT 漂移 · 空格氮气 · ESC 设置</div>
        </div>
      </div>
      <div class="switch-loading hidden" id="switchLoading">
        <div class="loader-orbit"><i></i><i></i><i></i></div>
        <b id="switchLoadingText">正在生成赛道…</b>
        <span>正在布置霓虹、路面与 AI 路线</span>
      </div>
      <div class="panel" id="menu">
        <h1>NEON LOOP RACER</h1>
        <p>低模环岛竞速 · 与 4 名 AI 对手争夺名次 · 完成 3 圈冲线</p>
        <div class="difficulty-select">
          <div class="difficulty-title">选择 AI 难度</div>
          <div class="difficulty-row" id="difficultyRow"></div>
          <p class="difficulty-desc" id="difficultyDesc"></p>
        </div>
        <div class="difficulty-select">
          <div class="difficulty-title">选择赛道</div>
          <div class="difficulty-row" id="mapRow"></div>
          <p class="difficulty-desc" id="mapDesc"></p>
        </div>
        <p class="hint">WASD / 方向键 驾驶　Shift 手刹漂移　空格 氮气加速　R 回正　ESC 暂停</p>
        <p class="best" id="menuBest"></p>
        <div class="player-row">
          <label for="playerName">车手昵称</label>
          <input id="playerName" maxlength="12" placeholder="输入昵称（用于排行榜）" />
        </div>
        <button id="startBtn">开始比赛</button>
        <div class="multiplayer" id="multiplayer">
          <div class="mp-title">🌐 联机对战 <span id="mpStatus"></span></div>
          <div class="mp-row" id="mpRow">
            <input id="roomCode" maxlength="4" placeholder="4位房间码" autocomplete="off" />
            <button class="mp-btn" id="createRoomBtn">创建房间</button>
            <button class="mp-btn" id="joinRoomBtn">加入</button>
            <button class="mp-btn secondary hidden" id="leaveRoomBtn">退出房间</button>
          </div>
          <div class="mp-players hidden" id="mpPlayers"></div>
          <p class="mp-hint" id="mpHint">创建房间后把房间码发给同学，加入同一房间即可同场竞速（输完房间码按回车也可加入）</p>
        </div>
        <div class="leaderboard" id="leaderboard">
          <div class="lb-title"><span id="lbTitle">🏆 排行榜</span> <span id="lbStatus"></span></div>
          <div class="lb-head"><span>名次</span><span>车手</span><span>总用时</span><span>最快圈</span></div>
          <div class="lb-list" id="lbList"><div class="lb-empty">加载中…</div></div>
        </div>
      </div>
      <div class="countdown" id="countdown"></div>
      <div class="lap-flash" id="lapFlash"></div>
      <div class="hud-bottom" id="hud">
        <div class="hud-left">
          <div class="hud-card"><span class="label">圈数 LAP</span><b id="hudLap">1 / 3</b></div>
          <div class="hud-card"><span class="label">本圈 TIME</span><b id="hudLapTime">00:00.00</b></div>
          <div class="hud-card"><span class="label">总计 RACE</span><b id="hudTime">00:00.00</b></div>
          <div class="hud-card"><span class="label">最快 BEST</span><b id="hudBest">--:--.--</b></div>
        </div>
        <div class="hud-center">
          <div class="gear-box"><span class="gear-label">GEAR</span><b id="hudGear">N</b></div>
          <div class="speed-box"><b id="hudSpeed">0</b><span class="speed-unit">km/h</span></div>
          <div class="nitro-box">
            <span class="nitro-label">N₂O 氮气 [空格]</span>
            <div class="nitro-bar"><i id="nitroBar"></i></div>
            <span class="nitro-count" id="nitroText">0 / 3</span>
          </div>
          <div class="status-line" id="hudStatus">准备就绪</div>
        </div>
        <div class="hud-right">
          <div class="rank-card"><span class="label">名次 POS</span><b id="hudRank">1 / 5</b></div>
          <div class="hud-mini" id="hudMiniSlot"></div>
        </div>
      </div>
      <div class="minimap" id="minimap">
        <canvas id="minimapCanvas" width="260" height="200"></canvas>
      </div>
      <div class="toast" id="toast"></div>
      <div class="panel hidden" id="pause">
        <h2>游戏暂停</h2>
        <button id="resumeBtn">继续游戏</button>
        <button class="secondary" id="settingsBtn">设置</button>
        <button class="secondary" id="pauseMenuBtn">返回主菜单</button>
        <button class="secondary" id="quitBtn">退出游戏</button>
        <p class="hint">按 ESC 继续游戏</p>
      </div>
      <div class="panel hidden" id="settings">
        <h2>设置</h2>
        <div class="setting-row">
          <span>AI 难度</span>
          <div class="difficulty-row small" id="settingsDifficultyRow"></div>
        </div>
        <div class="setting-row">
          <span>赛道</span>
          <div class="difficulty-row small" id="settingsMapRow"></div>
        </div>
        <div class="setting-row">
          <span>画质</span>
          <div class="setting-buttons">
            <button class="quality-btn" data-quality="high">高</button>
            <button class="quality-btn" data-quality="low">流畅</button>
          </div>
        </div>
        <div class="setting-row">
          <span>声音</span>
          <div class="setting-buttons">
            <button class="audio-btn active" data-audio="on">开</button>
            <button class="audio-btn" data-audio="off">静音</button>
          </div>
        </div>
        <button id="settingsBackBtn">返回</button>
      </div>
      <div class="panel hidden" id="result">
        <h2>冲线完成</h2>
        <p id="resultBody"></p>
        <button id="restartBtn">再来一局</button>
        <button class="secondary" id="menuBtn">返回菜单</button>
      </div>
    `;

    this.menu = this.el('menu');
    this.countdown = this.el('countdown');
    this.lapFlash = this.el('lapFlash');
    this.hud = this.el('hud');
    this.result = this.el('result');
    this.pause = this.el('pause');
    this.settings = this.el('settings');
    this.toast = this.el('toast');
    this.menuBest = this.el('menuBest');
    this.rank = this.el('hudRank');
    this.speed = this.el('hudSpeed');
    this.lap = this.el('hudLap');
    this.time = this.el('hudTime');
    this.lapTime = this.el('hudLapTime');
    this.best = this.el('hudBest');
    this.gear = this.el('hudGear');
    this.nitroBar = this.el('nitroBar');
    this.nitroText = this.el('nitroText');
    this.status = this.el('hudStatus');
    this.resultBody = this.el('resultBody');
    this.minimap = this.el('minimap');
    this.miniMap = new MiniMap(this.el('minimapCanvas') as HTMLCanvasElement);
    this.playerName = this.el('playerName') as HTMLInputElement;
    this.lbList = this.el('lbList');
    this.lbStatus = this.el('lbStatus');
    this.roomCode = this.el('roomCode') as HTMLInputElement;
    this.roomStatus = this.el('mpStatus');
    this.createRoomBtn = this.el('createRoomBtn') as HTMLButtonElement;
    this.joinRoomBtn = this.el('joinRoomBtn') as HTMLButtonElement;
    this.leaveRoomBtn = this.el('leaveRoomBtn') as HTMLButtonElement;
    this.splash = this.el('splash');
    this.splashStartBtn = this.el('splashStartBtn') as HTMLButtonElement;
    this.switchLoading = this.el('switchLoading');
    this.switchLoadingText = this.el('switchLoadingText');
    const splashBg = this.el('splashBg');
    splashBg.style.backgroundImage = `linear-gradient(90deg, rgba(4,7,18,.94) 0%, rgba(4,7,18,.62) 46%, rgba(4,7,18,.2) 100%), url('${import.meta.env.BASE_URL}media/cover.png')`;

    // 难度 / 赛道按钮：主菜单 + 设置面板各一组，共享状态
    this.buildDifficultyButtons('difficultyRow');
    this.buildDifficultyButtons('settingsDifficultyRow');
    this.buildMapButtons('mapRow');
    this.buildMapButtons('settingsMapRow');

    this.splashStartBtn.addEventListener('click', () => {
      this.splash.classList.add('leaving');
      window.setTimeout(() => this.splash.classList.add('hidden'), 420);
      this.onSplashStart?.();
    });
    this.el('startBtn').addEventListener('click', () => this.onStart?.());
    this.createRoomBtn.addEventListener('click', () => this.onCreateRoom?.());
    this.joinRoomBtn.addEventListener('click', () => this.onJoinRoom?.(this.roomCode.value));
    // 回车键加入：输完房间码直接按 Enter，避免"点了没反应"的误判
    this.roomCode.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.onJoinRoom?.(this.roomCode.value); }
    });
    this.leaveRoomBtn.addEventListener('click', () => this.onLeaveRoom?.());
    this.el('restartBtn').addEventListener('click', () => this.onRestart?.());
    this.el('menuBtn').addEventListener('click', () => this.onMenu?.());
    this.el('resumeBtn').addEventListener('click', () => this.onResume?.());
    this.el('settingsBtn').addEventListener('click', () => this.showSettings());
    this.el('pauseMenuBtn').addEventListener('click', () => this.onMenu?.());
    this.el('quitBtn').addEventListener('click', () => this.onQuit?.());
    this.el('settingsBackBtn').addEventListener('click', () => this.showPause());
    root.querySelectorAll<HTMLButtonElement>('.quality-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const high = btn.dataset.quality === 'high';
        this.onQualityChange?.(high);
        this.toast.classList.toggle('show', false);
      });
    });
    root.querySelectorAll<HTMLButtonElement>('.audio-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const muted = btn.dataset.audio === 'off';
        this.setAudioMuted(muted);
        this.onAudioChange?.(muted);
      });
    });
    this.setDifficulty(this.difficulty);
    this.setMap(this.mapId);
  }

  private buildDifficultyButtons(rowId: string): void {
    const row = this.el(rowId);
    (Object.keys(DIFFICULTIES) as AiDifficulty[]).forEach((key) => {
      const btn = document.createElement('button');
      btn.className = 'difficulty-btn';
      btn.textContent = DIFFICULTIES[key].label;
      btn.dataset.difficulty = key;
      btn.addEventListener('click', () => {
        this.setDifficulty(key);
        this.onDifficultyChange?.(key);
      });
      row.appendChild(btn);
      this.difficultyButtons.push(btn);
    });
  }

  /** 同步难度选中态（两组按钮按 data-difficulty 一起更新） */
  setDifficulty(difficulty: AiDifficulty): void {
    this.difficulty = difficulty;
    this.difficultyButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.difficulty === difficulty);
    });
    this.el('difficultyDesc').textContent = DIFFICULTIES[difficulty].desc;
  }

  private buildMapButtons(rowId: string): void {
    const row = this.el(rowId);
    MAP_ORDER.forEach((id) => {
      const btn = document.createElement('button');
      btn.className = 'difficulty-btn';
      btn.textContent = MAPS[id].name;
      btn.dataset.map = id;
      btn.addEventListener('click', () => {
        this.setMap(id);
        this.onMapChange?.(id);
      });
      row.appendChild(btn);
      this.mapButtons.push(btn);
    });
  }

  /** 同步赛道选中态与说明（两组按钮按 data-map 一起更新） */
  setMap(mapId: MapId): void {
    this.mapId = mapId;
    this.mapButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.map === mapId);
    });
    this.el('mapDesc').textContent = MAPS[mapId].desc;
    this.el('lbTitle').textContent = `🏆 ${MAPS[mapId].name}排行榜`;
    this.miniMap.setTrack(mapId);
  }

  /** 赛道切换后同步小地图底图与标题 */
  updateMiniMapTrack(mapId: MapId): void {
    this.miniMap.setTrack(mapId);
  }

  /** 同步声音按钮选中态 */
  setAudioMuted(muted: boolean): void {
    document.querySelectorAll<HTMLButtonElement>('.audio-btn').forEach((btn) => {
      btn.classList.toggle('active', (btn.dataset.audio === 'off') === muted);
    });
  }

  /** 同步画质按钮选中态 */
  setQuality(high: boolean): void {
    document.querySelectorAll<HTMLButtonElement>('.quality-btn').forEach((btn) => {
      btn.classList.toggle('active', (btn.dataset.quality === 'high') === high);
    });
  }

  /** 切换赛道时显示加载态，避免用户看到旧画面卡住 */
  showLoading(text = '正在生成赛道…'): void {
    this.switchLoadingText.textContent = text;
    this.switchLoading.classList.remove('hidden');
  }

  hideLoading(): void {
    this.switchLoading.classList.add('hidden');
  }

  private el(id: string): HTMLElement {
    const node = document.getElementById(id);
    if (!node) throw new Error(`UI 元素不存在: ${id}`);
    return node;
  }

  /** 隐藏所有面板（俯视观察模式用） */
  hideAll(): void {
    this.menu.classList.add('hidden');
    this.result.classList.add('hidden');
    this.pause.classList.add('hidden');
    this.settings.classList.add('hidden');
    this.hud.style.display = 'none';
    this.minimap.style.display = 'none';
    this.countdown.style.display = 'none';
    this.lapFlash.classList.remove('show');
  }

  showMenu(bestLap: number | null): void {
    this.menu.classList.remove('hidden');
    this.result.classList.add('hidden');
    this.pause.classList.add('hidden');
    this.settings.classList.add('hidden');
    this.hud.style.display = 'none';
    this.minimap.style.display = 'none';
    this.countdown.style.display = 'none';
    this.lapFlash.classList.remove('show');
    this.menuBest.textContent = bestLap ? `本地最快圈：${formatTime(bestLap)}` : '暂无本地记录';
  }

  /** 当前输入的车手昵称（空则用默认值） */
  getPlayerName(): string {
    return this.playerName.value.trim() || '无名车手';
  }

  /** 联机状态文本：offline/connecting/connected/error */
  setMultiplayerStatus(text: string, kind: 'offline' | 'connecting' | 'connected' | 'error'): void {
    this.roomStatus.textContent = text;
    this.roomStatus.className = `mp-status ${kind}`;
  }

  /** 显示当前房间码并切换到"已加入"态；names 含自己，便于确认队友是否真的进来了 */
  showRoom(code: string, peers: number, names: string[] = []): void {
    this.roomCode.value = code;
    this.roomCode.disabled = true;
    this.createRoomBtn.classList.add('hidden');
    this.joinRoomBtn.classList.add('hidden');
    this.leaveRoomBtn.classList.remove('hidden');
    this.setMultiplayerStatus(`房间 ${code} · ${peers + 1} 人`, 'connected');
    this.renderRoomPlayers(names, peers === 0);
  }

  /** 渲染房间成员名单：进入后一眼看到自己与队友 */
  renderRoomPlayers(names: string[], waiting = false): void {
    const box = this.el('mpPlayers');
    box.classList.remove('hidden');
    if (!names.length) {
      box.innerHTML = `<div class="mp-player waiting">${waiting ? '等待队友加入…（把房间码发给同学）' : '房间内暂无其他车手'}</div>`;
      return;
    }
    box.innerHTML = names.map((n, i) =>
      `<div class="mp-player"><span class="mp-dot"></span>${this.escapeHtml(n)}${i === 0 ? ' <span class="mp-me">（你）</span>' : ''}</div>`
    ).join('');
  }

  /** 退出房间，恢复输入态 */
  hideRoom(message = ''): void {
    this.roomCode.disabled = false;
    this.createRoomBtn.classList.remove('hidden');
    this.joinRoomBtn.classList.remove('hidden');
    this.leaveRoomBtn.classList.add('hidden');
    this.el('mpPlayers').classList.add('hidden');
    if (message) this.setMultiplayerStatus(message, 'offline');
  }

  /** 设置房间码输入框的值（创建房间后回填） */
  setRoomCode(code: string): void {
    this.roomCode.value = code;
  }

  /** 渲染排行榜；entries 为空表示后端不可用 */
  renderLeaderboard(entries: ScoreEntry[], online: boolean): void {
    this.lbStatus.textContent = online ? '' : '（离线）';
    if (!online) {
      this.lbList.innerHTML = '<div class="lb-empty">排行榜后端未启动，本地游戏不受影响</div>';
      return;
    }
    if (entries.length === 0) {
      this.lbList.innerHTML = '<div class="lb-empty">暂无成绩，快去跑第一局！</div>';
      return;
    }
    const diffLabel: Record<string, string> = { rookie: '新手', normal: '入门', pro: '职业' };
    this.lbList.innerHTML = entries.map((e) => `
      <div class="lb-row${e.rank === 1 ? ' top' : ''}">
        <span class="lb-rank">${e.rank}</span>
        <span class="lb-player">${this.escapeHtml(e.player)}<small>${diffLabel[e.difficulty] || e.difficulty}</small></span>
        <span class="lb-time">${formatTime(e.totalMs / 1000)}</span>
        <span class="lb-lap">${formatTime(e.bestLapMs / 1000)}</span>
      </div>
    `).join('');
  }

  private escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c] || c));
  }

  showCountdown(text: string): void {
    this.countdown.textContent = text;
    this.countdown.style.display = 'block';
    this.countdown.classList.remove('pop');
    void this.countdown.offsetWidth;
    this.countdown.classList.add('pop');
  }

  hideCountdown(): void {
    this.countdown.style.display = 'none';
  }

  showLapFlash(lap: number): void {
    this.lapFlash.textContent = `第 ${lap} 圈`;
    this.lapFlash.classList.remove('show');
    void this.lapFlash.offsetWidth;
    this.lapFlash.classList.add('show');
    window.clearTimeout(this.lapFlashTimer);
    this.lapFlashTimer = window.setTimeout(() => this.lapFlash.classList.remove('show'), 1800);
  }

  showHud(): void {
    this.menu.classList.add('hidden');
    this.result.classList.add('hidden');
    this.pause.classList.add('hidden');
    this.settings.classList.add('hidden');
    this.hud.style.display = 'flex';
    this.minimap.style.display = 'block';
  }

  updateHud(data: HudData): void {
    this.rank.textContent = `${data.rank} / ${data.totalRacers}`;
    this.speed.textContent = String(Math.round(data.speedKmh));
    this.lap.textContent = `${Math.min(data.lap, data.totalLaps)} / ${data.totalLaps}`;
    this.time.textContent = formatTime(data.time);
    this.lapTime.textContent = formatTime(data.lapTime);
    this.best.textContent = data.bestLap ? formatTime(data.bestLap) : '--:--.--';
    // 档位：按速度近似换挡（参考 LibreCorsa 的档位表）
    const kmh = data.speedKmh;
    this.gear.textContent = kmh < 3 ? 'N' : String(Math.min(6, Math.floor(kmh / 32) + 1));
    const ratio = Math.min(1, data.nitroCharges / 3);
    this.nitroBar.style.width = `${ratio * 100}%`;
    this.nitroText.textContent = `${data.nitroCharges} / 3`;
    this.nitroBar.classList.toggle('active', data.nitroActive);
    this.status.textContent = data.nitroActive ? '氮气加速中！'
      : data.boosting ? '加速带提速！' : '正常行驶';
    this.status.classList.toggle('boost', data.nitroActive || data.boosting);
  }

  updateMiniMap(cars: MapCar[], lap: number, totalLaps: number): void {
    this.miniMap.render(cars, lap, totalLaps);
  }

  showPause(): void {
    this.pause.classList.remove('hidden');
    this.settings.classList.add('hidden');
  }

  showSettings(): void {
    this.pause.classList.add('hidden');
    this.settings.classList.remove('hidden');
  }

  hidePause(): void {
    this.pause.classList.add('hidden');
    this.settings.classList.add('hidden');
  }

  isPauseVisible(): boolean {
    return !this.pause.classList.contains('hidden') || !this.settings.classList.contains('hidden');
  }

  showResult(data: ResultData): void {
    this.hud.style.display = 'none';
    this.minimap.style.display = 'none';
    this.pause.classList.add('hidden');
    this.settings.classList.add('hidden');
    this.result.classList.remove('hidden');
    this.resultBody.innerHTML = `
      <strong>名次：第 ${data.rank} 名 / ${data.totalRacers} 人</strong><br>
      总用时：${formatTime(data.totalTime)}<br>
      最快单圈：${data.bestLap ? formatTime(data.bestLap) : '—'}<br>
      完成圈数：${data.totalLaps}
    `;
  }

  showToast(message: string): void {
    this.toast.textContent = message;
    this.toast.classList.add('show');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toast.classList.remove('show'), 1600);
  }
}
