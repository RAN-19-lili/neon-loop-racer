/**
 * 循环降雪环境音：音量随雪密度线性变化，密度 0 时静音。
 * 浏览器自动播放策略要求首次用户手势后解锁。
 */
export interface SnowAudioSystem {
  audio: HTMLAudioElement;
  setDensity(fraction: number): void;
  dispose(): void;
}

export function createSnowAudio(options: {
  src?: string;
  maxVolume?: number;
} = {}): SnowAudioSystem {
  const { src = 'audio/snowfall.mp3', maxVolume = 0.35 } = options;
  // 不预载 9MB 音频：首次进入雪地图且用户已解锁音频时才设置 src。
  const audio = new Audio();
  audio.loop = true;
  audio.preload = 'none';
  audio.volume = 0;

  let density = 0;
  let unlocked = false;
  let sourceAssigned = false;

  const refresh = (): void => {
    audio.volume = Math.max(0, Math.min(1, density)) * maxVolume;
    if (density <= 0) {
      if (!audio.paused) audio.pause();
      return;
    }
    if (!sourceAssigned) {
      audio.src = src;
      audio.load();
      sourceAssigned = true;
    }
    if (unlocked && audio.paused) {
      void audio.play().catch(() => undefined);
    }
  };

  const unlock = (): void => {
    if (unlocked) return;
    unlocked = true;
    refresh();
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
    window.removeEventListener('touchstart', unlock);
  };

  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);
  window.addEventListener('touchstart', unlock);

  return {
    audio,
    setDensity(fraction: number) {
      density = fraction;
      refresh();
    },
    dispose() {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      window.removeEventListener('touchstart', unlock);
      audio.pause();
      audio.src = '';
    },
  };
}
