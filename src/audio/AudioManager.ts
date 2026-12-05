/**
 * 轻量 WebAudio 音效/BGM：全部程序化合成，不加载音频资源。
 * 只在首次用户交互后 resume；浏览器拦截或无声卡时静默降级，不抛错。
 */
export class AudioManager {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private engineOsc: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;
  private driftGain: GainNode | null = null;
  private muted = false;
  private nextNoteTime = 0;
  private noteIndex = 0;
  private unlocked = false;

  private readonly bgmNotes = [220, 261.63, 329.63, 392, 329.63, 261.63, 196, 246.94];

  constructor() {
    const unlock = () => {
      this.resume();
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    // 按钮点击音：只监听 UI 按钮，不干扰键盘驾驶
    document.addEventListener('click', (event) => {
      if ((event.target as HTMLElement | null)?.closest('button')) this.playClick();
    });
  }

  private resume(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
      return;
    }
    try {
      const Ctor = window.AudioContext
        ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      const ctx = new Ctor();
      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.6;
      master.connect(ctx.destination);

      // 引擎：锯齿波 + 低通，频率/音量随车速和油门变化
      const engineOsc = ctx.createOscillator();
      engineOsc.type = 'sawtooth';
      engineOsc.frequency.value = 62;
      const engineFilter = ctx.createBiquadFilter();
      engineFilter.type = 'lowpass';
      engineFilter.frequency.value = 520;
      const engineGain = ctx.createGain();
      engineGain.gain.value = 0;
      engineOsc.connect(engineFilter).connect(engineGain).connect(master);
      engineOsc.start();

      // 漂移胎响：循环白噪 + 带通，平时增益为 0
      const noise = ctx.createBufferSource();
      const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      noise.buffer = buffer;
      noise.loop = true;
      const driftFilter = ctx.createBiquadFilter();
      driftFilter.type = 'bandpass';
      driftFilter.frequency.value = 1800;
      driftFilter.Q.value = 0.8;
      const driftGain = ctx.createGain();
      driftGain.gain.value = 0;
      noise.connect(driftFilter).connect(driftGain).connect(master);
      noise.start();

      this.ctx = ctx;
      this.master = master;
      this.engineOsc = engineOsc;
      this.engineFilter = engineFilter;
      this.engineGain = engineGain;
      this.driftGain = driftGain;
      this.nextNoteTime = ctx.currentTime + 0.2;
      this.unlocked = true;
    } catch {
      this.ctx = null;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx && this.master) {
      this.master.gain.setTargetAtTime(muted ? 0 : 0.6, this.ctx.currentTime, 0.05);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  /** 每帧：引擎音高/音量、漂移噪声与轻量 BGM */
  update(speed: number, throttle: number, nitro: boolean, drifting: boolean, _dt: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.unlocked || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const active = !this.muted;
    const speedFactor = Math.min(1, speed / 45);

    if (this.engineOsc && this.engineFilter && this.engineGain) {
      this.engineOsc.frequency.setTargetAtTime(
        62 + speedFactor * 240 + (nitro ? 45 : 0) + throttle * 25, now, 0.08,
      );
      this.engineFilter.frequency.setTargetAtTime(420 + speedFactor * 900, now, 0.1);
      this.engineGain.gain.setTargetAtTime(active ? 0.025 + throttle * 0.035 + (nitro ? 0.02 : 0) : 0, now, 0.08);
    }
    if (this.driftGain) {
      this.driftGain.gain.setTargetAtTime(active && drifting ? 0.035 : 0, now, 0.08);
    }

    if (active) this.scheduleBgm(now);
  }

  private scheduleBgm(now: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    if (this.nextNoteTime < now) this.nextNoteTime = now + 0.05;
    while (this.nextNoteTime < now + 0.3) {
      const freq = this.bgmNotes[this.noteIndex % this.bgmNotes.length];
      this.note(freq, this.nextNoteTime, 0.22, 'triangle', 0.018);
      if (this.noteIndex % 4 === 0) this.note(freq / 2, this.nextNoteTime, 0.35, 'sine', 0.012);
      this.noteIndex++;
      this.nextNoteTime += 0.28;
    }
  }

  private note(freq: number, at: number, duration: number, type: OscillatorType, volume: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || this.muted) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, at);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(volume, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    osc.connect(gain).connect(this.master);
    osc.start(at);
    osc.stop(at + duration + 0.02);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
  }

  private noiseBurst(duration: number, freq: number, volume: number, type: BiquadFilterType = 'highpass'): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || ctx.state !== 'running' || this.muted) return;
    const now = ctx.currentTime;
    const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * duration), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    src.connect(filter).connect(gain).connect(this.master);
    src.start(now);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
  }

  playClick(): void {
    if (!this.unlocked) this.resume();
    this.note(660, this.ctx?.currentTime ?? 0, 0.06, 'square', 0.03);
  }

  playNitro(): void {
    this.noiseBurst(0.5, 1200, 0.08);
    this.note(880, this.ctx?.currentTime ?? 0, 0.18, 'sawtooth', 0.035);
  }

  playBoost(): void {
    this.note(520, this.ctx?.currentTime ?? 0, 0.12, 'square', 0.045);
  }

  playPickup(): void {
    const at = this.ctx?.currentTime ?? 0;
    this.note(880, at, 0.1, 'sine', 0.05);
    this.note(1320, at + 0.08, 0.14, 'sine', 0.04);
  }

  playCountdownGo(): void {
    this.note(1046, this.ctx?.currentTime ?? 0, 0.22, 'square', 0.05);
  }

  playFinish(): void {
    const at = this.ctx?.currentTime ?? 0;
    [523, 659, 784, 1046].forEach((freq, i) => this.note(freq, at + i * 0.11, 0.3, 'triangle', 0.05));
  }
}
