import * as THREE from 'three';
import type { GroundType, RoadStyle } from '../config/maps';

/**
 * 程序化 Canvas 纹理：所有贴图均在运行时生成，不加载外部图片。
 * 生成器使用固定种子的 PRNG，保证同一张纹理在任意机器上完全一致。
 */

const ROOT_SEED = 0x51a7c0de;

let maxAnisotropy = 8;
const textureCache = new Map<string, THREE.Texture>();
const cachedTextures = new Set<THREE.Texture>();

type Random = () => number;

interface CanvasPair {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

interface TextureOptions {
  repeat?: boolean;
  srgb?: boolean;
}

function mulberry32(seed: number): Random {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hex(color: number): string {
  return `#${(color >>> 0 & 0xffffff).toString(16).padStart(6, '0')}`;
}

function mixHex(a: number, b: number, t: number): number {
  const ar = a >>> 16 & 0xff;
  const ag = a >>> 8 & 0xff;
  const ab = a & 0xff;
  const br = b >>> 16 & 0xff;
  const bg = b >>> 8 & 0xff;
  const bb = b & 0xff;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const bl = Math.round(ab + (bb - ab) * t);
  return (r << 16) | (g << 8) | bl;
}

function rgba(color: number, alpha: number): string {
  const r = color >>> 16 & 0xff;
  const g = color >>> 8 & 0xff;
  const b = color & 0xff;
  return `rgba(${r},${g},${b},${alpha})`;
}

function mk(width: number, height: number): CanvasPair {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('ProceduralTextures: 2D canvas context unavailable');
  return { canvas, ctx };
}

function toTexture(canvas: HTMLCanvasElement, options: TextureOptions = {}): THREE.Texture {
  // 所有程序化纹理统一使用 RepeatWrapping / SRGBColorSpace / anisotropy；
  // repeat 选项仅保留给后续特殊贴图扩展，不改变当前包装与色彩空间约定。
  void options;
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  cachedTextures.add(texture);
  return texture;
}

function cached(key: string, factory: () => THREE.Texture): THREE.Texture {
  const existing = textureCache.get(key);
  if (existing) return existing;
  const texture = factory();
  textureCache.set(key, texture);
  return texture;
}

/** 设置全局最大各向异性；同时更新已经生成并缓存的纹理。 */
export function setMaxAnisotropy(value: number): void {
  maxAnisotropy = Math.max(1, Math.floor(value));
  for (const texture of cachedTextures) {
    texture.anisotropy = maxAnisotropy;
    texture.needsUpdate = true;
  }
}

function noiseFill(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  base: number,
  amount: number,
  rnd: Random,
  size = 2,
  count = 0,
): void {
  ctx.fillStyle = hex(base);
  ctx.fillRect(0, 0, width, height);
  const total = count || (width * height) / 6;
  for (let i = 0; i < total; i++) {
    const value = (rnd() - 0.5) * amount;
    ctx.fillStyle = value > 0
      ? `rgba(255,255,255,${value})`
      : `rgba(0,0,0,${-value})`;
    const s = size * (0.5 + rnd());
    ctx.fillRect(rnd() * width, rnd() * height, s, s);
  }
}

function speckle(ctx: CanvasRenderingContext2D, width: number, height: number, rnd: Random, count: number, color: number, maxAlpha: number, size = 2): void {
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = rgba(color, rnd() * maxAlpha);
    ctx.fillRect(rnd() * width, rnd() * height, size, size);
  }
}

/** 路面：u 横跨整个路宽，v 沿路方向（一张约 24 米）。 */
export function getRoadTexture(style: RoadStyle): THREE.Texture {
  return cached(`road-${style}`, () => {
    const width = 512;
    const height = 1024;
    const { canvas, ctx } = mk(width, height);
    const rnd = mulberry32(ROOT_SEED ^ 7);

    if (style === 'asphalt') {
      noiseFill(ctx, width, height, 0x474b55, 0.16, rnd, 2);
      for (const x of [0.3, 0.7]) {
        const gradient = ctx.createLinearGradient(width * x - 40, 0, width * x + 40, 0);
        gradient.addColorStop(0, 'rgba(0,0,0,0)');
        gradient.addColorStop(0.5, 'rgba(0,0,0,0.12)');
        gradient.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = gradient;
        ctx.fillRect(width * x - 40, 0, 80, height);
      }
      ctx.fillStyle = hex(0xf2f2f2);
      ctx.fillRect(14, 0, 8, height);
      ctx.fillRect(width - 22, 0, 8, height);
      ctx.fillStyle = hex(0xe8c33a);
      ctx.fillRect(width / 2 - 5, 0, 4, height);
      ctx.fillRect(width / 2 + 1, 0, 4, height);
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      for (let y = 0; y < height; y += 256) {
        ctx.fillRect(width * 0.25 - 3, y, 6, 128);
        ctx.fillRect(width * 0.75 - 3, y, 6, 128);
      }
      ctx.fillStyle = hex(0x2aa8ff);
      ctx.fillRect(0, 0, 8, height);
      ctx.fillRect(width - 8, 0, 8, height);
    } else if (style === 'flagstone') {
      ctx.fillStyle = hex(0x9d9587);
      ctx.fillRect(0, 0, width, height);
      const cellW = 64;
      const cellH = 56;
      for (let y = -cellH; y < height + cellH; y += cellH) {
        const offset = ((y / cellH) & 1) * cellW * 0.5;
        for (let x = -cellW; x < width + cellW; x += cellW) {
          const jitter = () => (rnd() - 0.5) * 14;
          const x0 = x + offset + 3;
          const y0 = y + 3;
          const x1 = x + offset + cellW - 3;
          const y1 = y + cellH - 3;
          const light = 168 + rnd() * 32;
          ctx.fillStyle = `rgb(${light},${light - 10 - rnd() * 8},${light - 26 - rnd() * 10})`;
          ctx.beginPath();
          ctx.moveTo(x0 + jitter(), y0 + jitter() * 0.5);
          ctx.lineTo(x1 + jitter(), y0 + jitter() * 0.5);
          ctx.lineTo(x1 + jitter() * 0.5, y1 + jitter());
          ctx.lineTo(x0 + jitter() * 0.5, y1 + jitter());
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.08)';
          ctx.fillRect(x0 + 6, y0 + 4, cellW * 0.4, 3);
        }
      }
      speckle(ctx, width, height, rnd, 4000, 0x000000, 0.08, 2);
      ctx.fillStyle = hex(0x2f7fd8);
      ctx.fillRect(0, 0, 14, height);
      ctx.fillRect(width - 14, 0, 14, height);
      ctx.fillStyle = hex(0xf5f3ee);
      ctx.fillRect(14, 0, 6, height);
      ctx.fillRect(width - 20, 0, 6, height);
    } else if (style === 'sandstone') {
      ctx.fillStyle = hex(0xc9a36a);
      ctx.fillRect(0, 0, width, height);
      const blockW = 128;
      const blockH = 96;
      for (let y = 0; y < height; y += blockH) {
        const offset = ((y / blockH) & 1) * blockW * 0.5;
        for (let x = -blockW; x < width + blockW; x += blockW) {
          const shade = rnd() * 22;
          ctx.fillStyle = `rgb(${222 - shade},${188 - shade},${128 - shade})`;
          ctx.fillRect(x + offset + 2, y + 2, blockW - 4, blockH - 4);
          ctx.strokeStyle = 'rgba(120,80,40,0.25)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          let cx = x + offset + rnd() * blockW;
          let cy = y + rnd() * blockH;
          ctx.moveTo(cx, cy);
          for (let k = 0; k < 4; k++) {
            cx += (rnd() - 0.5) * 30;
            cy += (rnd() - 0.5) * 30;
            ctx.lineTo(cx, cy);
          }
          ctx.stroke();
        }
      }
      for (let i = 0; i < 6000; i++) {
        ctx.fillStyle = rnd() > 0.5 ? 'rgba(255,240,200,0.12)' : 'rgba(90,60,30,0.12)';
        ctx.fillRect(rnd() * width, rnd() * height, 2, 2);
      }
      ctx.fillStyle = hex(0x5b3f9e);
      ctx.fillRect(0, 0, 18, height);
      ctx.fillRect(width - 18, 0, 18, height);
      ctx.fillStyle = hex(0xf3e3b5);
      ctx.fillRect(18, 0, 5, height);
      ctx.fillRect(width - 23, 0, 5, height);
    } else if (style === 'cyber') {
      noiseFill(ctx, width, height, 0x141824, 0.24, rnd, 2);
      // 湿沥青：纵向反光带 + 零散积水的霓虹倒影
      for (const [x, color] of [[0.18, 'rgba(0,229,255,0.16)'], [0.52, 'rgba(255,42,109,0.13)'], [0.82, 'rgba(123,97,255,0.14)']] as const) {
        const g = ctx.createLinearGradient(width * x - 46, 0, width * x + 46, 0);
        g.addColorStop(0, 'rgba(0,0,0,0)');
        g.addColorStop(0.5, color);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(width * x - 46, 0, 92, height);
      }
      for (let y = 0; y < height; y += 128) {
        const puddle = ctx.createRadialGradient(width * (0.25 + rnd() * 0.5), y + 48, 4, width * 0.5, y + 48, 180);
        puddle.addColorStop(0, 'rgba(120,200,255,0.14)');
        puddle.addColorStop(1, 'rgba(120,200,255,0)');
        ctx.fillStyle = puddle;
        ctx.fillRect(0, y, width, 128);
      }
      ctx.fillStyle = 'rgba(0,229,255,0.9)';
      ctx.fillRect(0, 0, 10, height);
      ctx.fillStyle = 'rgba(255,42,109,0.9)';
      ctx.fillRect(width - 10, 0, 10, height);
      ctx.fillStyle = 'rgba(235,245,255,0.8)';
      for (let y = 0; y < height; y += 220) ctx.fillRect(width / 2 - 4, y, 8, 110);
      speckle(ctx, width, height, rnd, 5000, 0xffffff, 0.09, 2);
    } else {
      ctx.fillStyle = hex(0x3c4a66);
      ctx.fillRect(0, 0, width, height);
      for (let y = 0; y < height; y += 24) {
        for (let x = 0; x < width; x += 24) {
          const offset = ((y / 24) & 1) * 12;
          ctx.fillStyle = 'rgba(160,190,230,0.18)';
          ctx.save();
          ctx.translate(x + offset, y);
          ctx.rotate(Math.PI / 4);
          ctx.fillRect(-6, -1.5, 12, 3);
          ctx.restore();
        }
      }
      ctx.strokeStyle = 'rgba(20,28,45,0.8)';
      ctx.lineWidth = 3;
      for (let y = 0; y <= height; y += 256) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }
      for (const x of [width / 3, (2 * width) / 3]) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
      speckle(ctx, width, height, rnd, 3000, 0xffffff, 0.08, 2);
      const gradient = ctx.createLinearGradient(0, 0, 40, 0);
      gradient.addColorStop(0, 'rgba(240,248,255,0.95)');
      gradient.addColorStop(1, 'rgba(240,248,255,0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 40, height);
      ctx.save();
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 40, height);
      ctx.restore();
      ctx.fillStyle = hex(0x39c5ff);
      ctx.fillRect(22, 0, 6, height);
      ctx.fillRect(width - 28, 0, 6, height);
    }

    return toTexture(canvas);
  });
}

export function getCurbTexture(a: number, b: number): THREE.Texture {
  const key = `curb-${a}-${b}`;
  return cached(key, () => {
    const { canvas, ctx } = mk(64, 256);
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = hex(i % 2 ? b : a);
      ctx.fillRect(0, i * 64, 64, 64);
    }
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.fillRect(0, 0, 6, 256);
    return toTexture(canvas);
  });
}

export function getCheckerTexture(): THREE.Texture {
  return cached('checker', () => {
    const nx = 8;
    const ny = 2;
    const { canvas, ctx } = mk(nx * 32, ny * 32);
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        ctx.fillStyle = (x + y) % 2 ? hex(0x111111) : hex(0xffffff);
        ctx.fillRect(x * 32, y * 32, 32, 32);
      }
    }
    const texture = toTexture(canvas);
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestMipmapLinearFilter;
    texture.needsUpdate = true;
    return texture;
  });
}

/** 护栏贴图：一张覆盖约 16 米。 */
export function getWallTexture(style: string): THREE.Texture {
  return cached(`wall-${style}`, () => {
    const width = 1024;
    const height = 128;
    const { canvas, ctx } = mk(width, height);
    const rnd = mulberry32(ROOT_SEED ^ 3);

    if (style === 'city') {
      const columns = [0x1565c0, 0xfafafa, 0xe53935, 0xfafafa];
      const text = ['SPEED', 'SPEEDQQ.COM', 'NITRO', 'SPEEDQQ.COM'];
      const textColors = [0xffffff, 0x1565c0, 0xffffff, 0xe53935];
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = hex(columns[i]);
        ctx.fillRect(i * 256, 0, 256, height);
      }
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = hex(textColors[i]);
        ctx.font = i % 2
          ? 'bold 34px Arial, sans-serif'
          : 'italic bold 60px Arial Black, Arial, sans-serif';
        ctx.fillText(text[i], i * 256 + 128, height / 2 + 2);
      }
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(0, height - 10, width, 10);
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      ctx.fillRect(0, 0, width, 5);
    } else if (style === 'aegean') {
      ctx.fillStyle = hex(0xf4f1ea);
      ctx.fillRect(0, 0, width, height);
      speckle(ctx, width, height, rnd, 3000, 0x968c78, 0.1, 3);
      ctx.fillStyle = hex(0x2d6fc4);
      ctx.fillRect(0, 0, width, 18);
      ctx.strokeStyle = hex(0x3a82d6);
      ctx.lineWidth = 5;
      for (let x = 0; x < width; x += 64) {
        ctx.strokeRect(x + 8, 30, 48, 60);
        ctx.beginPath();
        ctx.moveTo(x + 8, 30);
        ctx.lineTo(x + 56, 90);
        ctx.moveTo(x + 56, 30);
        ctx.lineTo(x + 8, 90);
        ctx.stroke();
      }
      ctx.fillStyle = hex(0xd8d2c4);
      ctx.fillRect(0, height - 22, width, 22);
    } else if (style === 'egypt') {
      ctx.fillStyle = hex(0xd2ad6f);
      ctx.fillRect(0, 0, width, height);
      for (let y = 20; y < height; y += 36) {
        for (let x = 0; x < width; x += 96) {
          const offset = ((y / 36) | 0) % 2 ? 48 : 0;
          ctx.strokeStyle = 'rgba(110,70,30,0.45)';
          ctx.lineWidth = 2;
          ctx.strokeRect(x + offset, y, 96, 36);
        }
      }
      ctx.fillStyle = hex(0x4f3a96);
      ctx.fillRect(0, 0, width, 20);
      ctx.fillStyle = hex(0xe8c547);
      ctx.fillRect(0, 20, width, 4);
      ctx.fillStyle = 'rgba(80,45,20,0.55)';
      for (let x = 30; x < width; x += 120) {
        ctx.beginPath();
        ctx.arc(x, 70, 12, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillRect(x + 22, 56, 6, 30);
        ctx.beginPath();
        ctx.moveTo(x + 40, 88);
        ctx.lineTo(x + 52, 56);
        ctx.lineTo(x + 64, 88);
        ctx.fill();
        ctx.fillRect(x + 72, 66, 22, 5);
      }
    } else if (style === 'snow') {
      const colors = [0xc62828, 0x1e4fb0, 0xc62828, 0x1e4fb0];
      const text = ['SPEED', 'Victory', 'SPEED', 'Victory'];
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < 4; i++) {
        const gradient = ctx.createLinearGradient(0, 0, 0, height);
        gradient.addColorStop(0, hex(colors[i]));
        gradient.addColorStop(1, hex(0x0b1636));
        ctx.fillStyle = gradient;
        ctx.fillRect(i * 256, 0, 256, height);
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.font = 'italic bold 54px Arial Black, Arial, sans-serif';
        ctx.fillText(text[i], i * 256 + 128, height / 2 + 6);
      }
      ctx.fillStyle = hex(0xf5fbff);
      ctx.fillRect(0, 0, width, 14);
    } else if (style === 'cyber') {
      noiseFill(ctx, width, height, 0x10131f, 0.2, rnd, 3);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const words = ['NEON CITY', '夜城', 'SPEEDQQ', 'NIGHT RACE'];
      const colors = ['#00e5ff', '#ff2a6d', '#7b61ff', '#ffd23f'];
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = colors[i];
        ctx.globalAlpha = 0.18;
        ctx.fillRect(i * 256, 0, 256, height);
        ctx.globalAlpha = 1;
        ctx.font = 'bold 46px "Microsoft YaHei", Arial, sans-serif';
        ctx.fillText(words[i], i * 256 + 128, height / 2 + 4);
      }
      ctx.fillStyle = 'rgba(0,229,255,0.85)';
      ctx.fillRect(0, 0, width, 5);
      ctx.fillStyle = 'rgba(255,42,109,0.85)';
      ctx.fillRect(0, height - 6, width, 6);
    } else {
      noiseFill(ctx, width, height, 0x88909c, 0.14, rnd, 4);
      ctx.fillStyle = hex(0xf2f4f8);
      ctx.fillRect(0, 0, width, 8);
    }

    return toTexture(canvas);
  });
}

export function getGroundTexture(type: GroundType): THREE.Texture {
  return cached(`ground-${type}`, () => {
    const size = 512;
    const { canvas, ctx } = mk(size, size);
    const rnd = mulberry32(ROOT_SEED ^ 11);

    if (type === 'grass') {
      noiseFill(ctx, size, size, 0x5fae4a, 0.18, rnd, 3);
      for (let i = 0; i < 9000; i++) {
        ctx.fillStyle = rnd() > 0.5 ? 'rgba(120,190,80,0.35)' : 'rgba(40,110,40,0.3)';
        ctx.fillRect(rnd() * size, rnd() * size, 1.5, 4);
      }
    } else if (type === 'sand') {
      noiseFill(ctx, size, size, 0xe2bf82, 0.12, rnd, 3);
      ctx.strokeStyle = 'rgba(170,120,60,0.18)';
      ctx.lineWidth = 3;
      for (let i = 0; i < 26; i++) {
        const y = rnd() * size;
        ctx.beginPath();
        ctx.moveTo(0, y);
        for (let x = 0; x <= size; x += 32) ctx.lineTo(x, y + Math.sin(x * 0.03 + i) * 8);
        ctx.stroke();
      }
    } else if (type === 'snow') {
      noiseFill(ctx, size, size, 0xdde8f4, 0.1, rnd, 4);
      for (let i = 0; i < 800; i++) {
        ctx.fillStyle = `rgba(170,200,235,${rnd() * 0.25})`;
        ctx.beginPath();
        ctx.arc(rnd() * size, rnd() * size, 2 + rnd() * 10, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (type === 'aegean') {
      noiseFill(ctx, size, size, 0xb7b27e, 0.2, rnd, 3);
      for (let i = 0; i < 400; i++) {
        ctx.fillStyle = rnd() > 0.5 ? 'rgba(120,150,70,0.45)' : 'rgba(200,190,160,0.45)';
        ctx.beginPath();
        ctx.arc(rnd() * size, rnd() * size, 2 + rnd() * 7, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (type === 'cyber') {
      noiseFill(ctx, size, size, 0x0b0e18, 0.22, rnd, 3);
      ctx.strokeStyle = 'rgba(0,229,255,0.08)';
      ctx.lineWidth = 1;
      for (let i = 0; i <= size; i += 32) {
        ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, size); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(size, i); ctx.stroke();
      }
      for (let i = 0; i < 26; i++) {
        const x = rnd() * size, y = rnd() * size, r = 8 + rnd() * 34;
        const g = ctx.createRadialGradient(x, y, 1, x, y, r);
        g.addColorStop(0, rnd() > 0.5 ? 'rgba(255,42,109,0.16)' : 'rgba(0,229,255,0.16)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
      }
    } else {
      ctx.fillStyle = hex(0xc9c4ba);
      ctx.fillRect(0, 0, size, size);
      for (let y = 0; y < size; y += 32) {
        for (let x = 0; x < size; x += 32) {
          const light = 190 + rnd() * 30;
          ctx.fillStyle = `rgb(${light},${light - 4},${light - 12})`;
          ctx.fillRect(x + 1, y + 1, 30, 30);
        }
      }
    }

    return toTexture(canvas);
  });
}

function scaleFacadeUV(geometry: THREE.BufferGeometry, width: number, height: number, depth: number, tileW: number, tileH: number): void {
  const uv = geometry.getAttribute('uv');
  if (!uv) return;
  const dimensions: Array<[number, number]> = [
    [depth, height], [depth, height], [width, depth], [width, depth], [width, height], [width, height],
  ];
  for (let face = 0; face < 6; face++) {
    for (let v = 0; v < 4; v++) {
      const index = face * 4 + v;
      if (index >= uv.count) return;
      if (face === 2 || face === 3) {
        uv.setXY(index, 0.02, 0.98);
      } else {
        uv.setXY(index, uv.getX(index) * (dimensions[face][0] / tileW), uv.getY(index) * (dimensions[face][1] / tileH));
      }
    }
  }
  uv.needsUpdate = true;
}

export function getFacadeTexture(kind: string): THREE.Texture {
  return cached(`facade-${kind}`, () => {
    const width = 256;
    const height = 512;
    const { canvas, ctx } = mk(width, height);
    const rnd = mulberry32((ROOT_SEED ^ (kind.length * 17 + 5)) >>> 0);

    if (kind === 'glass') {
      const gradient = ctx.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, hex(0x6fb6ec));
      gradient.addColorStop(1, hex(0x2d6aa8));
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, width, height);
      for (let y = 0; y < height; y += 24) {
        ctx.fillStyle = 'rgba(255,255,255,0.25)';
        ctx.fillRect(0, y, width, 2);
      }
      for (let x = 0; x < width; x += 32) {
        ctx.fillStyle = 'rgba(20,50,90,0.5)';
        ctx.fillRect(x, 0, 3, height);
      }
      for (let i = 0; i < 40; i++) {
        ctx.fillStyle = `rgba(255,255,255,${rnd() * 0.25})`;
        ctx.fillRect(((rnd() * 8) | 0) * 32 + 3, ((rnd() * 21) | 0) * 24 + 2, 29, 22);
      }
    } else if (kind === 'office') {
      ctx.fillStyle = hex(0xe9e3d6);
      ctx.fillRect(0, 0, width, height);
      for (let y = 10; y < height; y += 32) {
        for (let x = 10; x < width; x += 30) {
          const roll = rnd();
          ctx.fillStyle = roll > 0.85 ? hex(0xfff4c2) : roll > 0.5 ? hex(0x5b87b8) : hex(0x476f9c);
          ctx.fillRect(x, y, 20, 20);
        }
      }
    } else if (kind === 'modern') {
      ctx.fillStyle = hex(0xd7dde6);
      ctx.fillRect(0, 0, width, height);
      for (let y = 0; y < height; y += 40) {
        ctx.fillStyle = hex(0x3f6fa3);
        ctx.fillRect(0, y + 8, width, 26);
        ctx.fillStyle = 'rgba(255,255,255,0.3)';
        ctx.fillRect(0, y + 10, width, 4);
      }
    } else if (kind === 'aegean') {
      ctx.fillStyle = hex(0xf7f5f0);
      ctx.fillRect(0, 0, width, height);
      speckle(ctx, width, height, rnd, 2000, 0xa09682, 0.08, 3);
      for (let y = 40; y < height; y += 128) {
        for (let x = 30; x < width; x += 110) {
          ctx.fillStyle = hex(0x2466b8);
          ctx.beginPath();
          ctx.moveTo(x, y + 70);
          ctx.lineTo(x, y + 20);
          ctx.arc(x + 25, y + 20, 25, Math.PI, 0);
          ctx.lineTo(x + 50, y + 70);
          ctx.fill();
          ctx.fillStyle = hex(0x9ec8f0);
          ctx.fillRect(x + 8, y + 22, 34, 40);
          ctx.fillStyle = hex(0x2466b8);
          ctx.fillRect(x + 23, y + 18, 4, 46);
        }
      }
    } else if (kind === 'egypt') {
      ctx.fillStyle = hex(0xd9b77a);
      ctx.fillRect(0, 0, width, height);
      for (let y = 0; y < height; y += 32) {
        for (let x = 0; x < width; x += 64) {
          ctx.strokeStyle = 'rgba(120,80,40,0.4)';
          ctx.strokeRect(x + (((y / 32) & 1) * 32), y, 64, 32);
        }
      }
    } else if (kind === 'lodge') {
      ctx.fillStyle = hex(0x7a4a2a);
      ctx.fillRect(0, 0, width, height);
      for (let y = 0; y < height; y += 20) {
        ctx.fillStyle = y % 40 ? hex(0x8b5a36) : hex(0x6d3f22);
        ctx.fillRect(0, y, width, 18);
      }
      for (let y = 60; y < height; y += 140) {
        for (let x = 40; x < width; x += 110) {
          ctx.fillStyle = hex(0xffd36b);
          ctx.fillRect(x, y, 44, 50);
          ctx.strokeStyle = hex(0x3a2210);
          ctx.lineWidth = 5;
          ctx.strokeRect(x, y, 44, 50);
        }
      }
    } else {
      noiseFill(ctx, width, height, 0x9aa4b4, 0.16, rnd, 4);
      for (let y = 32; y < height; y += 64) {
        ctx.fillStyle = 'rgba(255,255,255,0.18)';
        ctx.fillRect(0, y, width, 20);
      }
    }

    return toTexture(canvas);
  });
}

export function getBillboardTexture(text: string, color = 0xff7a00): THREE.Texture {
  return cached(`billboard-${text}-${color}`, () => {
    const { canvas, ctx } = mk(512, 256);
    const gradient = ctx.createLinearGradient(0, 0, 512, 256);
    gradient.addColorStop(0, hex(color));
    gradient.addColorStop(1, hex(mixHex(color, 0xffffff, 0.55)));
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 512, 256);
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    for (let i = 0; i < 6; i++) ctx.fillRect(-40 + i * 110, 0, 40, 256);
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, 502, 246);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'italic 900 78px "Arial Black", Arial, sans-serif';
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = 8;
    ctx.fillText(text, 256, 128);
    ctx.shadowBlur = 0;
    return toTexture(canvas, { repeat: false });
  });
}

export function getBoostPadTexture(color: number): THREE.Texture {
  return cached(`boost-${color}`, () => {
    const { canvas, ctx } = mk(256, 512);
    ctx.clearRect(0, 0, 256, 512);
    ctx.fillStyle = 'rgba(10,30,60,0.55)';
    ctx.fillRect(0, 0, 256, 512);
    ctx.shadowColor = hex(color);
    ctx.shadowBlur = 24;
    ctx.fillStyle = hex(color);
    for (let i = 0; i < 4; i++) {
      const y = 480 - i * 120;
      ctx.beginPath();
      ctx.moveTo(28, y);
      ctx.lineTo(128, y - 80);
      ctx.lineTo(228, y);
      ctx.lineTo(228, y - 36);
      ctx.lineTo(128, y - 116);
      ctx.lineTo(28, y - 36);
      ctx.closePath();
      ctx.fill();
    }
    ctx.shadowBlur = 0;
    ctx.strokeStyle = hex(color);
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, 248, 504);
    return toTexture(canvas, { repeat: false });
  });
}

export function getSoftDotTexture(): THREE.Texture {
  return cached('soft-dot', () => {
    const { canvas, ctx } = mk(64, 64);
    const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.35, 'rgba(255,255,255,0.7)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 64);
    return toTexture(canvas, { repeat: false });
  });
}

export function getTextTexture(text: string, color = 0xffffff, bg?: number): THREE.Texture {
  const background = bg === undefined ? 'none' : hex(bg);
  return cached(`text-${text}-${color}-${background}`, () => {
    const width = 512;
    const height = 128;
    const { canvas, ctx } = mk(width, height);
    if (bg !== undefined) {
      ctx.fillStyle = hex(bg);
      ctx.fillRect(0, 0, width, height);
    }
    ctx.font = 'italic 900 80px "Arial Black", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = 10;
    ctx.strokeText(text, width / 2, height / 2 + 2);
    ctx.fillStyle = hex(color);
    ctx.fillText(text, width / 2, height / 2 + 2);
    return toTexture(canvas, { repeat: false });
  });
}

// 供外部按需缩放建筑立面 UV；保留为内部工具导出以外的副作用辅助。
export { scaleFacadeUV };
