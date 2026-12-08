/**
 * 兼容适配器：公开 API 保持不变，实际音频由 GameAudio 纯 WebAudio 合成。
 * 首次用户手势解锁 AudioContext；按钮点击音继续使用事件委托。
 */
import { GameAudio } from './GameAudio';

export class AudioManager {
  private readonly audio = new GameAudio();
  private unlocked = false;

  private readonly unlock = (): void => {
    this.ensureUnlocked();
  };

  private readonly handleClick = (event: MouseEvent): void => {
    if ((event.target as HTMLElement | null)?.closest('button')) this.playClick();
  };

  constructor() {
    window.addEventListener('pointerdown', this.unlock);
    window.addEventListener('keydown', this.unlock);
    // 按钮点击音：只监听 UI 按钮，不干扰键盘驾驶
    document.addEventListener('click', this.handleClick);
  }

  private ensureUnlocked(): void {
    if (!this.unlocked) {
      this.unlocked = true;
      window.removeEventListener('pointerdown', this.unlock);
      window.removeEventListener('keydown', this.unlock);
      this.audio.init();
      this.audio.startMusic();
      return;
    }
    this.audio.init();
  }

  setMuted(muted: boolean): void {
    this.audio.setMuted(muted);
  }

  isMuted(): boolean {
    return this.audio.isMuted();
  }

  /** 按地图选择四首合成 BGM 之一 */
  setSong(index: number): void {
    this.audio.setSong(index);
  }

  /** 每帧：引擎音高/音量、胎噪与风噪；菜单/暂停时 speed=0 会自然静音 */
  update(speed: number, throttle: number, nitro: boolean, drifting: boolean, _dt: number): void {
    if (this.unlocked) this.audio.init();
    this.audio.setEngine(speed / 45, throttle, nitro, drifting);
  }

  playClick(): void {
    this.ensureUnlocked();
    this.audio.play('click');
  }

  playNitro(): void {
    this.audio.play('nitro');
  }

  playBoost(): void {
    this.audio.play('pad');
  }

  playPickup(): void {
    this.audio.play('item');
  }

  playCountdownGo(): void {
    this.audio.play('go');
  }

  playFinish(): void {
    this.audio.play('finish');
  }

  /** 移除监听并停止合成器/调度定时器 */
  dispose(): void {
    window.removeEventListener('pointerdown', this.unlock);
    window.removeEventListener('keydown', this.unlock);
    document.removeEventListener('click', this.handleClick);
    this.audio.dispose();
  }
}
