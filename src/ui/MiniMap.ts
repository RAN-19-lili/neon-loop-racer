import { GAME_CONFIG } from '../config/game';
import { LAYOUTS, MAPS, type MapId } from '../config/maps';

/** 路线图上的一辆车 */
export interface MapCar {
  x: number;
  z: number;
  yaw: number;
  color: string;
  /** 玩家车用更大圆点 + 朝向箭头 */
  isPlayer?: boolean;
}

/**
 * HUD 实时路线图：把赛道 2D 俯视轮廓画成简约路线图，并实时标出赛车位置。
 *
 * 图形学考点：世界坐标 → 画布坐标的仿射变换（平移 + 等比缩放 + Y 翻转）。
 * 赛道点以 XZ 平面存储，画布 y 轴向下，故 z 需取反；
 * 用包围盒居中 + 统一 scale 保证赛道不变形（等比投影）。
 */
export class MiniMap {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly width: number;
  private readonly height: number;
  /** 世界 → 画布的变换参数 */
  private scale = 1;
  private offsetX = 0;
  private offsetY = 0;
  private points: ReadonlyArray<readonly [number, number]> = LAYOUTS.city.points;
  private name = MAPS.city.name;

  constructor(canvas: HTMLCanvasElement, mapId: MapId = 'city') {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('路线图画布 2D 上下文创建失败');
    this.ctx = ctx;
    this.width = canvas.width;
    this.height = canvas.height;
    this.setTrack(mapId);
  }

  /** 切换地图后重算包围盒与等比缩放，标题也同步更新 */
  setTrack(mapId: MapId): void {
    this.points = LAYOUTS[mapId]?.points ?? LAYOUTS.city.points;
    this.name = MAPS[mapId]?.name ?? MAPS.city.name;

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of this.points) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    const spanX = Math.max(1e-3, maxX - minX);
    const spanZ = Math.max(1e-3, maxZ - minZ);
    const padding = 16;
    this.scale = Math.min(
      (this.width - padding * 2) / spanX,
      (this.height - padding * 2 - 18) / spanZ,
    );
    this.offsetX = this.width / 2 - ((minX + maxX) / 2) * this.scale;
    this.offsetY = (this.height - 18) / 2 + ((minZ + maxZ) / 2) * this.scale;
    // 菜单里 render() 不会逐帧调用；切图时立即重画，避免缩略图停留在上一张赛道。
    this.render([], 1, GAME_CONFIG.totalLaps);
  }

  /** 世界 XZ → 画布像素（z 取反，因为画布 y 向下） */
  private project(x: number, z: number): [number, number] {
    return [x * this.scale + this.offsetX, -z * this.scale + this.offsetY];
  }

  /** 绘制路线图：赛道轮廓 + 起终点 + 所有赛车实时位置 */
  render(cars: MapCar[], lap: number, totalLaps: number): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    // 背景
    ctx.fillStyle = 'rgba(6, 12, 24, 0.82)';
    ctx.fillRect(0, 0, this.width, this.height);

    // 标题
    ctx.fillStyle = '#8fb8d8';
    ctx.font = 'bold 11px "Segoe UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(this.name, 10, 14);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#ffd166';
    ctx.fillText(`LAP ${Math.min(lap, totalLaps)}/${totalLaps}`, this.width - 10, 14);

    // 赛道轮廓：用闭合路径描边，双线模拟沥青路
    ctx.beginPath();
    this.points.forEach(([x, z], i) => {
      const [px, py] = this.project(x, z);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    // 外描边（路缘色）
    ctx.strokeStyle = 'rgba(255, 90, 130, 0.55)';
    ctx.lineWidth = 7;
    ctx.stroke();
    // 内描边（沥青色）
    ctx.strokeStyle = 'rgba(190, 214, 235, 0.9)';
    ctx.lineWidth = 4;
    ctx.stroke();

    // 起点标记（第一个控制点）
    const [sx, sy] = this.project(this.points[0][0], this.points[0][1]);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(sx - 3, sy - 3, 6, 6);

    // 赛车位置：AI 先画，玩家最后画（保证玩家在最上层）
    const sorted = [...cars].sort((a, b) => Number(!!a.isPlayer) - Number(!!b.isPlayer));
    for (const car of sorted) {
      const [px, py] = this.project(car.x, car.z);
      if (car.isPlayer) {
        // 玩家：带朝向箭头的醒目圆点
        ctx.save();
        ctx.translate(px, py);
        // 车头世界方向经 yaw 旋转为 (-sin yaw, -cos yaw)；画布 y 轴向下且 z 取反，
        // 投影后方向为 (-sin yaw, +cos yaw)。箭头初始指向画布上方 (0,-9)，
        // canvas.rotate 为顺时针，解出旋转角 = yaw + π（旧写法 -yaw+π 会在转弯时反向）。
        const angle = car.yaw + Math.PI;
        ctx.rotate(angle);
        ctx.fillStyle = '#ff2d95';
        ctx.beginPath();
        ctx.moveTo(0, -9);   // 箭头尖端（车头）
        ctx.lineTo(5.5, 6);
        ctx.lineTo(0, 3);
        ctx.lineTo(-5.5, 6);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.restore();
      } else {
        // AI：小圆点
        ctx.fillStyle = car.color;
        ctx.beginPath();
        ctx.arc(px, py, 3.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.5)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
  }
}
