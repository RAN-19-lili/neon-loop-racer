import * as THREE from 'three';

interface Particle {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  life: number; maxLife: number; size: number; fade: number;
}

/**
 * 纯视觉粒子池：车尾红橙火星、加速带闪光、氮气罐拾取爆裂。
 * 固定容量 + 环形复用，不参与物理/碰撞，低画质可整体关闭。
 */
export class VisualParticles {
  readonly points: THREE.Points;
  private enabled = true;
  private readonly max: number;
  private readonly pool: Particle[] = [];
  private cursor = 0;

  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly lives: Float32Array;
  private readonly sizes: Float32Array;
  private readonly fades: Float32Array;
  private readonly positionAttr: THREE.BufferAttribute;
  private readonly colorAttr: THREE.BufferAttribute;
  private readonly lifeAttr: THREE.BufferAttribute;
  private readonly sizeAttr: THREE.BufferAttribute;
  private readonly fadeAttr: THREE.BufferAttribute;

  constructor(max = 320) {
    this.max = max;
    this.positions = new Float32Array(max * 3);
    this.colors = new Float32Array(max * 3);
    this.lives = new Float32Array(max);
    this.sizes = new Float32Array(max);
    this.fades = new Float32Array(max);
    for (let i = 0; i < max; i++) {
      this.pool.push({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 1, size: 0, fade: 1 });
    }

    const geometry = new THREE.BufferGeometry();
    this.positionAttr = new THREE.BufferAttribute(this.positions, 3);
    this.colorAttr = new THREE.BufferAttribute(this.colors, 3);
    this.lifeAttr = new THREE.BufferAttribute(this.lives, 1);
    this.sizeAttr = new THREE.BufferAttribute(this.sizes, 1);
    this.fadeAttr = new THREE.BufferAttribute(this.fades, 1);
    geometry.setAttribute('position', this.positionAttr);
    geometry.setAttribute('aColor', this.colorAttr);
    geometry.setAttribute('aLife', this.lifeAttr);
    geometry.setAttribute('aSize', this.sizeAttr);
    geometry.setAttribute('aFade', this.fadeAttr);

    const material = new THREE.ShaderMaterial({
      vertexShader: `
        attribute vec3 aColor;
        attribute float aLife;
        attribute float aSize;
        attribute float aFade;
        varying vec3 vColor;
        varying float vLife;
        varying float vFade;
        void main() {
          vColor = aColor;
          vLife = aLife;
          vFade = aFade;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = min(28.0, aSize * (0.5 + vLife * 0.5) * (300.0 / max(1.0, -mv.z)));
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vLife;
        varying float vFade;
        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float a = smoothstep(0.5, 0.05, length(uv)) * vLife * vFade;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vColor, a);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });

    this.points = new THREE.Points(geometry, material);
    this.points.frustumCulled = false;
  }

  /** 车尾火星：沿 direction 喷出，带轻微向下/横向飘散 */
  emitSparks(
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    count: number,
    color: THREE.ColorRepresentation,
    speed = 9,
  ): void {
    if (!this.enabled) return;
    const c = new THREE.Color(color);
    for (let i = 0; i < count; i++) {
      const power = speed * (0.7 + Math.random() * 0.6);
      this.spawn(
        origin.x + (Math.random() - 0.5) * 0.35,
        origin.y + (Math.random() - 0.5) * 0.2,
        origin.z + (Math.random() - 0.5) * 0.35,
        direction.x * power + (Math.random() - 0.5) * 3,
        direction.y * power + Math.random() * 1.6,
        direction.z * power + (Math.random() - 0.5) * 3,
        c, 0.28 + Math.random() * 0.26, 7 + Math.random() * 7,
      );
    }
  }

  /** 拾取/经过闪光：向四周爆裂的短命光粒 */
  emitBurst(origin: THREE.Vector3, count: number, color: THREE.ColorRepresentation): void {
    if (!this.enabled) return;
    const c = new THREE.Color(color);
    for (let i = 0; i < count; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const speed = 3 + Math.random() * 7;
      const sinPhi = Math.sin(phi);
      this.spawn(
        origin.x, origin.y, origin.z,
        sinPhi * Math.cos(theta) * speed,
        Math.cos(phi) * speed * 0.6 + 1.2,
        sinPhi * Math.sin(theta) * speed,
        c, 0.35 + Math.random() * 0.3, 9 + Math.random() * 9,
      );
    }
  }

  /** 轮胎扬尘：贴地、低透明、生命更长，随车尾向后扩散 */
  emitDust(
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    count: number,
    color: THREE.ColorRepresentation = 0x8f8678,
    speed = 2,
  ): void {
    if (!this.enabled) return;
    const c = new THREE.Color(color);
    for (let i = 0; i < count; i++) {
      const power = speed * (0.5 + Math.random() * 0.7);
      this.spawn(
        origin.x + (Math.random() - 0.5) * 0.3,
        origin.y + Math.random() * 0.12,
        origin.z + (Math.random() - 0.5) * 0.3,
        direction.x * power + (Math.random() - 0.5) * 2.2,
        0.35 + Math.random() * 0.5,
        direction.z * power + (Math.random() - 0.5) * 2.2,
        c, 0.5 + Math.random() * 0.45, 10 + Math.random() * 8, 0.20,
      );
    }
  }

  private spawn(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    color: THREE.Color, life: number, size: number, fade = 1,
  ): void {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.max;
    const p = this.pool[i];
    p.x = x; p.y = y; p.z = z;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.life = life; p.maxLife = life; p.size = size; p.fade = fade;
    this.positions[i * 3] = x;
    this.positions[i * 3 + 1] = y;
    this.positions[i * 3 + 2] = z;
    this.colors[i * 3] = color.r;
    this.colors[i * 3 + 1] = color.g;
    this.colors[i * 3 + 2] = color.b;
    this.lives[i] = 1;
    this.sizes[i] = size;
    this.fades[i] = fade;
  }

  update(dt: number): void {
    if (!this.enabled) return;
    for (let i = 0; i < this.max; i++) {
      const p = this.pool[i];
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        this.lives[i] = 0;
        this.sizes[i] = 0;
        continue;
      }
      p.vy -= 4 * dt;
      p.vx *= 0.98;
      p.vz *= 0.98;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      this.positions[i * 3] = p.x;
      this.positions[i * 3 + 1] = p.y;
      this.positions[i * 3 + 2] = p.z;
      this.lives[i] = p.life / p.maxLife;
      this.sizes[i] = p.size;
    }
    this.positionAttr.needsUpdate = true;
    this.colorAttr.needsUpdate = true;
    this.lifeAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
    this.fadeAttr.needsUpdate = true;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.points.visible = enabled;
  }

  reset(): void {
    this.lives.fill(0);
    this.sizes.fill(0);
    for (const p of this.pool) p.life = 0;
    this.lifeAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
  }
}
