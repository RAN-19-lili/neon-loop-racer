/**
 * 远程玩家车辆渲染：为每个联机玩家创建轻量车壳 + 车顶名牌。
 * 不参与本地物理碰撞、不参与本地计圈——只是可视化的"幽灵车"，
 * 保证联机功能不触碰驾驶/碰撞/圈数红线。
 */
import * as THREE from 'three';
import type { PeerCar } from './Multiplayer';

interface RemoteEntry {
  group: THREE.Group;
  canvas: HTMLCanvasElement;
  texture: THREE.CanvasTexture;
  label: THREE.Sprite;
  lastName: string;
}

function makeNameSprite(name: string): { canvas: HTMLCanvasElement; texture: THREE.CanvasTexture; sprite: THREE.Sprite } {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
  sprite.scale.set(4.2, 1.05, 1);
  sprite.position.y = 2.6;
  drawName(canvas, texture, name);
  return { canvas, texture, sprite };
}

function drawName(canvas: HTMLCanvasElement, texture: THREE.CanvasTexture, name: string): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = 'rgba(8, 16, 28, 0.78)';
  ctx.beginPath();
  ctx.roundRect(4, 6, 248, 52, 12);
  ctx.fill();
  ctx.strokeStyle = 'rgba(108, 220, 255, 0.85)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#eaf6ff';
  ctx.font = 'bold 30px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(name.slice(0, 10), 128, 32);
  texture.needsUpdate = true;
}

export class RemoteCars {
  private readonly entries = new Map<number, RemoteEntry>();

  constructor(private readonly scene: THREE.Scene) {}

  /** 按当前 peers 同步：新增创建、移除销毁、更新位置 */
  sync(peers: Map<number, PeerCar>): void {
    for (const [id, car] of peers) {
      let entry = this.entries.get(id);
      if (!entry) {
        entry = this.create(car);
        this.entries.set(id, entry);
        this.scene.add(entry.group);
      }
      entry.group.position.set(car.x, 0.8, car.z);
      entry.group.rotation.y = car.yaw;
      if (entry.lastName !== car.name) {
        drawName(entry.canvas, entry.texture, car.name);
        entry.lastName = car.name;
      }
    }
    for (const [id, entry] of [...this.entries]) {
      if (!peers.has(id)) {
        this.scene.remove(entry.group);
        this.dispose(entry);
        this.entries.delete(id);
      }
    }
  }

  private create(car: PeerCar): RemoteEntry {
    const group = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({
      color: car.color, metalness: 0.5, roughness: 0.35,
      emissive: car.color, emissiveIntensity: 0.35, flatShading: true,
      transparent: true, opacity: 0.92,
    });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x1a2838, metalness: 0.8, roughness: 0.2 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x101216, roughness: 0.9 });
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.55, 3.6), bodyMat);
    chassis.position.y = 0.05;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.45, 1.6), glassMat);
    cabin.position.set(0, 0.48, 0.15);
    const wing = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.09, 0.4), bodyMat);
    wing.position.set(0, 0.45, 1.62);
    const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.24, 10);
    for (const [x, z] of [[-1.0, -1.2], [1.0, -1.2], [-1.0, 1.2], [1.0, 1.2]]) {
      const wheel = new THREE.Mesh(wheelGeo, darkMat);
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(x, -0.22, z);
      group.add(wheel);
    }
    group.add(chassis, cabin, wing);
    const { canvas, texture, sprite } = makeNameSprite(car.name);
    group.add(sprite);
    return { group, canvas, texture, label: sprite, lastName: car.name };
  }

  private dispose(entry: RemoteEntry): void {
    entry.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => m.dispose());
      }
    });
    entry.texture.dispose();
    (entry.label.material as THREE.SpriteMaterial).dispose();
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      this.scene.remove(entry.group);
      this.dispose(entry);
    }
    this.entries.clear();
  }
}
