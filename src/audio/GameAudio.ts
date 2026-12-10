/**
 * 全部音效与背景音乐都由 WebAudio 实时合成，不加载任何外部音频文件。
 * 迁移自 qq-speed/src/audio.js，使用 TS strict 类型重写。
 */

export type SfxName =
  | 'count' | 'go' | 'nitro' | 'small' | 'double' | 'gauge' | 'crash'
  | 'scrape' | 'lap' | 'finish' | 'pad' | 'land' | 'item' | 'missile'
  | 'boom' | 'banana' | 'shield' | 'click' | 'wrong';

export interface Song {
  name: string;
  bpm: number;
  root: number;
  prog: number[][];
  lead: number[];
  bassPat: number[];
  style: number;
}

const NOTE = (n: number): number => 440 * Math.pow(2, (n - 69) / 12);

const SONGS: readonly Song[] = [
  { name: '极速都市', bpm: 128, root: 57, prog: [[0, 3, 7], [-4, 0, 3], [3, 7, 10], [-2, 2, 5]], lead: [0, 7, 12, 7, 10, 7, 3, 7], bassPat: [1, 0, 1, 1, 0, 1, 1, 0], style: 0 },
  { name: '爱琴海之风', bpm: 118, root: 62, prog: [[0, 4, 7], [-3, 0, 4], [5, 9, 12], [7, 11, 14]], lead: [12, 11, 7, 4, 7, 11, 12, 14], bassPat: [1, 0, 0, 1, 1, 0, 1, 0], style: 1 },
  { name: '法老的试炼', bpm: 132, root: 55, prog: [[0, 3, 7], [1, 5, 8], [0, 3, 7], [-2, 1, 5]], lead: [0, 1, 4, 5, 7, 8, 7, 4], bassPat: [1, 1, 0, 1, 1, 0, 1, 1], style: 2 },
  { name: '冰雪狂飙', bpm: 140, root: 60, prog: [[0, 4, 7], [7, 11, 14], [9, 12, 16], [5, 9, 12]], lead: [7, 12, 16, 12, 14, 12, 11, 7], bassPat: [1, 0, 1, 0, 1, 1, 1, 0], style: 3 },
  { name: '霓虹夜城', bpm: 146, root: 59, prog: [[0, 3, 7], [-2, 3, 7], [5, 8, 12], [-4, 0, 5]], lead: [0, 3, 7, 10, 7, 12, 10, 7], bassPat: [1, 1, 0, 1, 1, 1, 0, 1], style: 4 },
];

type AudioWindow = Window & { webkitAudioContext?: typeof AudioContext };

export class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private sfx: GainNode | null = null;
  private music: GainNode | null = null;
  private noise: AudioBuffer | null = null;

  private engGain: GainNode | null = null;
  private engFilter: BiquadFilterNode | null = null;
  private eng1: OscillatorNode | null = null;
  private eng2: OscillatorNode | null = null;
  private skidSrc: AudioBufferSourceNode | null = null;
  private skidFilter: BiquadFilterNode | null = null;
  private skidGain: GainNode | null = null;
  private windSrc: AudioBufferSourceNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  private schedTimer: number | null = null;
  private nextNoteTime = 0;
  private step = 0;
  private playing = false;
  private musicOn = true;
  private sfxOn = true;
  private muted = false;
  private song = 0;
  private disposed = false;

  get songs(): readonly Song[] { return SONGS; }

  /** 首次用户手势后调用；重复调用只 resume，不重建音频图 */
  init(): void {
    if (this.disposed) return;
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
      return;
    }
    const AC = window.AudioContext ?? (window as AudioWindow).webkitAudioContext;
    if (!AC) return;
    let ctx: AudioContext | null = null;
    try {
      ctx = new AC();
      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.8;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.ratio.value = 4;
      master.connect(comp).connect(ctx.destination);
      const sfx = ctx.createGain();
      sfx.gain.value = 0.9;
      sfx.connect(master);
      const music = ctx.createGain();
      music.gain.value = this.musicOn ? 0.32 : 0;
      music.connect(master);

      // 白噪声缓冲：胎噪、风噪及各类冲击音共用
      const len = Math.floor(ctx.sampleRate * 2);
      const noise = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

      // 引擎：锯齿 + 方波，经低通后进入 sfx 总线
      const engGain = ctx.createGain();
      engGain.gain.value = 0;
      const engFilter = ctx.createBiquadFilter();
      engFilter.type = 'lowpass';
      engFilter.frequency.value = 900;
      engFilter.Q.value = 4;
      const eng1 = ctx.createOscillator();
      eng1.type = 'sawtooth';
      const eng2 = ctx.createOscillator();
      eng2.type = 'square';
      const g2 = ctx.createGain();
      g2.gain.value = 0.35;
      eng1.connect(engFilter);
      eng2.connect(g2).connect(engFilter);
      engFilter.connect(engGain).connect(sfx);
      eng1.start();
      eng2.start();

      // 漂移胎噪：循环白噪 + 带通
      const skidSrc = ctx.createBufferSource();
      skidSrc.buffer = noise;
      skidSrc.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2300;
      bp.Q.value = 3;
      const skidGain = ctx.createGain();
      skidGain.gain.value = 0;
      skidSrc.connect(bp).connect(skidGain).connect(sfx);
      skidSrc.start();

      // 氮气持续呼啸：循环白噪 + 低 Q 带通
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = noise;
      windSrc.loop = true;
      const hp = ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.value = 700;
      hp.Q.value = 0.7;
      const windGain = ctx.createGain();
      windGain.gain.value = 0;
      windSrc.connect(hp).connect(windGain).connect(sfx);
      windSrc.start();

      this.master = master;
      this.compressor = comp;
      this.sfx = sfx;
      this.music = music;
      this.noise = noise;
      this.engGain = engGain;
      this.engFilter = engFilter;
      this.eng1 = eng1;
      this.eng2 = eng2;
      this.skidSrc = skidSrc;
      this.skidFilter = bp;
      this.skidGain = skidGain;
      this.windSrc = windSrc;
      this.windFilter = hp;
      this.windGain = windGain;
      this.ctx = ctx;
      this.nextNoteTime = ctx.currentTime + 0.1;
      // 16 分音符前瞻调度；dispose 时清理
      this.schedTimer = window.setInterval(() => this.schedule(), 25);
    } catch {
      if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => undefined);
      this.ctx = null;
      this.schedTimer = null;
    }
  }

  /** speedRatio 已按最高速归一化；speed=0 且无油门/氮气时自然静音 */
  setEngine(
    speedRatio: number,
    throttle: number,
    boosting: boolean,
    drifting: boolean,
    active = true,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.eng1 || !this.eng2 || !this.engFilter || !this.engGain
      || !this.skidGain || !this.skidFilter || !this.windGain || !this.windFilter) return;
    const t = ctx.currentTime;
    const ratio = Math.max(0, Math.min(1, speedRatio));
    const thr = Math.max(0, Math.min(1, throttle));
    // 模拟换挡：每档转速在 0.3 ~ 1 之间循环
    const gears = 6;
    const g = Math.min(gears - 1, Math.floor(ratio * gears * 0.999));
    const inGear = ratio * gears - g;
    const rpm = 0.3 + inGear * 0.7 * (0.75 + g * 0.05);
    const base = 55 + rpm * 130 + (boosting ? 35 : 0);
    const running = active && (ratio > 0.001 || thr > 0 || boosting);
    this.eng1.frequency.setTargetAtTime(base, t, 0.05);
    this.eng2.frequency.setTargetAtTime(base * 0.5, t, 0.05);
    this.engFilter.frequency.setTargetAtTime(500 + rpm * 1600 + (thr > 0 ? 500 : 0), t, 0.08);
    this.engGain.gain.setTargetAtTime(running ? 0.085 + (thr > 0 ? 0.05 : 0) : 0, t, 0.1);
    this.skidGain.gain.setTargetAtTime(drifting && running ? 0.13 : 0, t, 0.05);
    this.skidFilter.frequency.setTargetAtTime(1800 + ratio * 1200, t, 0.1);
    this.windGain.gain.setTargetAtTime(running ? ratio * 0.05 + (boosting ? 0.18 : 0) : 0, t, 0.15);
  }

  silence(): void {
    this.setEngine(0, 0, false, false, false);
  }

  /** 主音量：供 AudioManager 的静音开关使用 */
  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx && this.master) {
      this.master.gain.setTargetAtTime(muted ? 0 : 0.8, this.ctx.currentTime, 0.05);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  // ---------- 合成原语 ----------
  tone(
    freq: number,
    dur: number,
    type: OscillatorType = 'sine',
    vol = 0.3,
    slide = 0,
    delay = 0,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.sfxOn || !this.sfx) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq * slide), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.sfx);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  noiseBurst(
    dur: number,
    freq: number,
    q: number,
    vol: number,
    type: BiquadFilterType = 'bandpass',
    sweep = 0,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.sfxOn || !this.sfx || !this.noise) return;
    const t = ctx.currentTime;
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweep) f.frequency.exponentialRampToValueAtTime(freq * sweep, t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(this.sfx);
    s.start(t, Math.random());
    s.stop(t + dur + 0.05);
  }

  play(name: SfxName, arg = 0): void {
    if (!this.ctx) return;
    switch (name) {
      case 'count': this.tone(660, 0.25, 'square', 0.18); break;
      case 'go':
        this.tone(1320, 0.6, 'square', 0.2);
        this.tone(990, 0.6, 'square', 0.1);
        break;
      case 'nitro':
        this.noiseBurst(0.9, 300, 0.8, 0.9, 'lowpass', 8);
        this.tone(90, 0.5, 'sawtooth', 0.25, 2.5);
        break;
      case 'small':
        this.noiseBurst(0.35, 900, 1, 0.6, 'bandpass', 3);
        this.tone(420, 0.18, 'triangle', 0.18, 2);
        break;
      case 'double':
        this.tone(880, 0.12, 'square', 0.12);
        this.tone(1320, 0.2, 'square', 0.12, 1, 0.08);
        break;
      case 'gauge':
        [1047, 1319, 1568].forEach((f, i) => this.tone(f, 0.18, 'triangle', 0.2, 1, i * 0.06));
        break;
      case 'crash':
        this.noiseBurst(0.35, 400, 0.8, Math.min(1, 0.3 + arg * 0.03), 'lowpass', 0.3);
        this.tone(70, 0.25, 'sine', 0.4, 0.5);
        break;
      case 'scrape': this.noiseBurst(0.12, 3000, 2, 0.12); break;
      case 'lap': [784, 988, 1175].forEach((f, i) => this.tone(f, 0.22, 'square', 0.12, 1, i * 0.1)); break;
      case 'finish':
        [523, 659, 784, 1047, 784, 1047].forEach((f, i) => this.tone(f, 0.3, 'square', 0.13, 1, i * 0.13));
        break;
      case 'pad':
        this.noiseBurst(0.4, 1500, 1, 0.5, 'bandpass', 3);
        this.tone(600, 0.25, 'sawtooth', 0.1, 2);
        break;
      case 'land':
        this.tone(80, 0.2, 'sine', 0.4, 0.6);
        this.noiseBurst(0.15, 300, 1, 0.3, 'lowpass');
        break;
      case 'item':
        this.tone(880, 0.08, 'square', 0.12);
        this.tone(1175, 0.12, 'square', 0.12, 1, 0.07);
        break;
      case 'missile': this.noiseBurst(1.0, 500, 1, 0.5, 'bandpass', 4); break;
      case 'boom':
        this.noiseBurst(0.8, 200, 0.7, 1, 'lowpass', 0.2);
        this.tone(55, 0.6, 'sine', 0.5, 0.4);
        break;
      case 'banana': this.tone(300, 0.3, 'triangle', 0.25, 0.4); break;
      case 'shield': [660, 880, 1100].forEach((f, i) => this.tone(f, 0.25, 'sine', 0.15, 1, i * 0.05)); break;
      case 'click': this.tone(1200, 0.05, 'square', 0.08); break;
      case 'wrong': this.tone(220, 0.3, 'square', 0.1); break;
    }
  }

  // ---------- BGM：16 分音符前瞻调度 ----------
  setSong(i: number): string {
    this.song = ((Math.trunc(i) % SONGS.length) + SONGS.length) % SONGS.length;
    this.step = 0;
    if (this.ctx) this.nextNoteTime = this.ctx.currentTime + 0.1;
    return SONGS[this.song].name;
  }

  startMusic(): void {
    if (!this.ctx) return;
    this.playing = true;
    this.nextNoteTime = this.ctx.currentTime + 0.1;
  }

  stopMusic(): void {
    this.playing = false;
  }

  toggleMusic(): boolean {
    this.musicOn = !this.musicOn;
    if (this.ctx && this.music) {
      this.music.gain.setTargetAtTime(this.musicOn ? 0.32 : 0, this.ctx.currentTime, 0.1);
      if (this.musicOn) this.nextNoteTime = this.ctx.currentTime + 0.1;
    }
    return this.musicOn;
  }

  schedule(): void {
    const ctx = this.ctx;
    if (!ctx || !this.playing || !this.musicOn) return;
    const song = SONGS[this.song];
    const spb = 60 / song.bpm / 4; // 16 分音符
    // 后台标签页定时器被节流，回来后不要把积压音符一次性补发
    if (this.nextNoteTime < ctx.currentTime - 0.2) this.nextNoteTime = ctx.currentTime + 0.05;
    while (this.nextNoteTime < ctx.currentTime + 0.12) {
      this.playStep(song, this.step, this.nextNoteTime, spb);
      this.nextNoteTime += spb;
      this.step++;
    }
  }

  playStep(song: Song, step: number, t: number, spb: number): void {
    if (!this.ctx || !this.music) return;
    const bar = Math.floor(step / 16) % 4;
    const s16 = step % 16;
    const chord = song.prog[bar];
    const root = song.root;
    // 底鼓
    if (s16 % 4 === 0) {
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.frequency.setValueAtTime(150, t);
      o.frequency.exponentialRampToValueAtTime(40, t + 0.12);
      g.gain.setValueAtTime(0.9, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      o.connect(g).connect(this.music);
      o.start(t);
      o.stop(t + 0.2);
    }
    // 军鼓 / 拍手
    if (s16 === 4 || s16 === 12) this.musicNoise(t, 0.12, 1800, 0.35, 'bandpass');
    // 踩镲
    if (s16 % 2 === 1 || song.style === 3 || song.style === 4) {
      this.musicNoise(t, 0.03, 8000, s16 % 4 === 2 ? 0.18 : 0.1, 'highpass');
    }
    // 贝斯
    const bi = Math.floor(s16 / 2);
    if (s16 % 2 === 0 && song.bassPat[bi % 8]) {
      const n = root - 24 + chord[0] + (bi % 4 === 3 ? 12 : 0);
      this.musicTone(t, NOTE(n), spb * 1.8, 'sawtooth', 0.22, 600);
    }
    // 和弦垫（每小节）
    if (s16 === 0) {
      for (const c of chord) {
        this.musicTone(t, NOTE(root + c), spb * 15, song.style === 1 ? 'triangle' : 'sawtooth', 0.045, 1400, true);
      }
    }
    // 琶音主旋律
    if (s16 % 2 === 0) {
      const li = (s16 / 2 + bar * 2) % song.lead.length;
      const n = root + 12 + chord[0] + song.lead[li];
      this.musicTone(t, NOTE(n), spb * 1.6, song.style === 2 ? 'triangle' : 'square', 0.06, 3000);
    }
  }

  private musicTone(
    t: number,
    f: number,
    dur: number,
    type: OscillatorType,
    vol: number,
    cutoff: number,
    pad = false,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.music) return;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = f;
    const fl = ctx.createBiquadFilter();
    fl.type = 'lowpass';
    fl.frequency.value = cutoff;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + (pad ? 0.2 : 0.01));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(fl).connect(g).connect(this.music);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private musicNoise(t: number, dur: number, f: number, vol: number, type: BiquadFilterType): void {
    const ctx = this.ctx;
    if (!ctx || !this.music || !this.noise) return;
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    const fl = ctx.createBiquadFilter();
    fl.type = type;
    fl.frequency.value = f;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(fl).connect(g).connect(this.music);
    s.start(t, Math.random() * 1.5);
    s.stop(t + dur + 0.02);
  }

  /** 清理调度定时器、停止常驻音源并关闭 AudioContext */
  dispose(): void {
    this.disposed = true;
    this.playing = false;
    if (this.schedTimer !== null) {
      window.clearInterval(this.schedTimer);
      this.schedTimer = null;
    }
    for (const source of [this.eng1, this.eng2, this.skidSrc, this.windSrc]) {
      try {
        source?.stop();
      } catch {
        // 已停止的音源忽略
      }
    }
    const ctx = this.ctx;
    this.ctx = null;
    this.master = null;
    this.compressor = null;
    this.sfx = null;
    this.music = null;
    this.noise = null;
    this.engGain = null;
    this.engFilter = null;
    this.eng1 = null;
    this.eng2 = null;
    this.skidSrc = null;
    this.skidFilter = null;
    this.skidGain = null;
    this.windSrc = null;
    this.windFilter = null;
    this.windGain = null;
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => undefined);
  }
}
