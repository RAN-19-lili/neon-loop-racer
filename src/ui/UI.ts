import './ui.css';
import { MiniMap, type MapCar } from './MiniMap';

export interface HudData {
  speedKmh: number;
  lap: number;
  totalLaps: number;
  time: number;
  bestLap: number | null;
  rank: number;
  totalRacers: number;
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

/** 纯 DOM 实现的菜单 / 倒计时 / HUD / 结算界面 */
export class UI {
  onStart?: () => void;
  onRestart?: () => void;
  onMenu?: () => void;

  private readonly menu: HTMLElement;
  private readonly countdown: HTMLElement;
  private readonly lapFlash: HTMLElement;
  private readonly hud: HTMLElement;
  private readonly result: HTMLElement;
  private readonly toast: HTMLElement;
  private readonly menuBest: HTMLElement;
  private readonly rank: HTMLElement;
  private readonly speed: HTMLElement;
  private readonly lap: HTMLElement;
  private readonly time: HTMLElement;
  private readonly best: HTMLElement;
  private readonly resultBody: HTMLElement;
  private readonly minimap: HTMLElement;
  private readonly miniMap: MiniMap;
  private toastTimer = 0;
  private lapFlashTimer = 0;

  constructor(root: HTMLElement) {
    root.innerHTML = `
      <div class="panel" id="menu">
        <h1>NEON LOOP RACER</h1>
        <p>低模环岛竞速 · 与 4 名 AI 对手争夺名次 · 完成 3 圈冲线</p>
        <p class="hint">WASD / 方向键 驾驶　空格 手刹漂移　R 回正</p>
        <p class="best" id="menuBest"></p>
        <button id="startBtn">开始比赛</button>
      </div>
      <div class="countdown" id="countdown"></div>
      <div class="lap-flash" id="lapFlash"></div>
      <div class="hud" id="hud">
        <div class="hud-item">名次<b id="hudRank">1 / 5</b></div>
        <div class="hud-item">速度<b id="hudSpeed">0 km/h</b></div>
        <div class="hud-item">圈数<b id="hudLap">1 / 3</b></div>
        <div class="hud-item">用时<b id="hudTime">00:00.00</b></div>
        <div class="hud-item">最快圈<b id="hudBest">--:--.--</b></div>
      </div>
      <div class="minimap" id="minimap">
        <canvas id="minimapCanvas" width="260" height="200"></canvas>
      </div>
      <div class="toast" id="toast"></div>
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
    this.toast = this.el('toast');
    this.menuBest = this.el('menuBest');
    this.rank = this.el('hudRank');
    this.speed = this.el('hudSpeed');
    this.lap = this.el('hudLap');
    this.time = this.el('hudTime');
    this.best = this.el('hudBest');
    this.resultBody = this.el('resultBody');
    this.minimap = this.el('minimap');
    this.miniMap = new MiniMap(this.el('minimapCanvas') as HTMLCanvasElement);

    this.el('startBtn').addEventListener('click', () => this.onStart?.());
    this.el('restartBtn').addEventListener('click', () => this.onRestart?.());
    this.el('menuBtn').addEventListener('click', () => this.onMenu?.());
  }

  private el(id: string): HTMLElement {
    const node = document.getElementById(id);
    if (!node) throw new Error(`UI 元素不存在: ${id}`);
    return node;
  }

  /** 隐藏所有面板（俯视观察模式用，仅查看场景，不影响玩法） */
  hideAll(): void {
    this.menu.classList.add('hidden');
    this.result.classList.add('hidden');
    this.hud.style.display = 'none';
    this.minimap.style.display = 'none';
    this.countdown.style.display = 'none';
    this.lapFlash.classList.remove('show');
  }

  showMenu(bestLap: number | null): void {
    this.menu.classList.remove('hidden');
    this.result.classList.add('hidden');
    this.hud.style.display = 'none';
    this.minimap.style.display = 'none';
    this.countdown.style.display = 'none';
    this.lapFlash.classList.remove('show');
    this.menuBest.textContent = bestLap ? `本地最快圈：${formatTime(bestLap)}` : '暂无本地记录';
  }

  showCountdown(text: string): void {
    this.countdown.textContent = text;
    this.countdown.style.display = 'block';
  }

  hideCountdown(): void {
    this.countdown.style.display = 'none';
  }

  /** 每次经过起点闪出「第 N 圈」大字提示，字号与位置与倒计时错开 */
  showLapFlash(lap: number): void {
    this.lapFlash.textContent = `第 ${lap} 圈`;
    this.lapFlash.classList.remove('show');
    // 强制重排，保证连续过线时动画能重新播放
    void this.lapFlash.offsetWidth;
    this.lapFlash.classList.add('show');
    window.clearTimeout(this.lapFlashTimer);
    this.lapFlashTimer = window.setTimeout(() => this.lapFlash.classList.remove('show'), 1800);
  }

  showHud(): void {
    this.menu.classList.add('hidden');
    this.result.classList.add('hidden');
    this.hud.style.display = 'flex';
    this.minimap.style.display = 'block';
  }

  updateHud(data: HudData): void {
    this.rank.textContent = `${data.rank} / ${data.totalRacers}`;
    this.speed.textContent = `${Math.round(data.speedKmh)} km/h`;
    this.lap.textContent = `${Math.min(data.lap, data.totalLaps)} / ${data.totalLaps}`;
    this.time.textContent = formatTime(data.time);
    this.best.textContent = data.bestLap ? formatTime(data.bestLap) : '--:--.--';
  }

  /** 每帧刷新路线图：传入所有赛车的世界坐标与朝向 */
  updateMiniMap(cars: MapCar[], lap: number, totalLaps: number): void {
    this.miniMap.render(cars, lap, totalLaps);
  }

  showResult(data: ResultData): void {
    this.hud.style.display = 'none';
    this.minimap.style.display = 'none';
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
