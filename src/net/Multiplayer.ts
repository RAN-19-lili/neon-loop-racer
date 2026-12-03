/**
 * 联机对战网络层：WebSocket 房间连接、远程车状态缓存与插值。
 * 设计原则：联机不可用（后端未启动 / 网络断开）时静默降级为单机，
 * 绝不影响本地驾驶、碰撞、圈数、名次判定——这是玩法红线。
 *
 * 本地开发默认连 ws://127.0.0.1:4100/ws；
 * 线上由 index.html 注入 window.__MP_API__ 指向公网后端。
 */
import * as THREE from 'three';

declare global {
  interface Window {
    __MP_API__?: string;
    __MP_SHARECODE__?: string;
  }
}

export interface PeerCar {
  id: number;
  name: string;
  color: number;
  x: number; z: number; yaw: number;
  speed: number;
  /** 全局进度（圈数-1 + 弧长比例），用于统一名次 */
  progress: number;
  lap: number;
  nitro: number;
}

export type ConnectionState = 'offline' | 'connecting' | 'connected' | 'error';

interface ServerMessage {
  type: string;
  id?: number;
  room?: string;
  msg?: string;
  players?: PeerCar[];
  player?: { id: number; name: string; color: number };
}

/** 把服务端状态数组规整成 PeerCar（字段容错） */
function normalizePlayers(list: unknown): PeerCar[] {
  if (!Array.isArray(list)) return [];
  return list.map((raw: Record<string, unknown>) => ({
    id: Number(raw.id) || 0,
    name: String(raw.name ?? '车手').slice(0, 12),
    color: Number(raw.color) || 0x4cc9f0,
    x: Number(raw.x) || 0,
    z: Number(raw.z) || 0,
    yaw: Number(raw.yaw) || 0,
    speed: Number(raw.speed) || 0,
    progress: Number(raw.progress) || 0,
    lap: Number(raw.lap) || 1,
    nitro: Number(raw.nitro) || 0,
  }));
}

function wsUrl(): string {
  if (window.__MP_API__) {
    const base = window.__MP_API__.replace(/\/$/, '');
    const code = window.__MP_SHARECODE__;
    return `${base}/ws${code ? `?sharecode=${encodeURIComponent(code)}` : ''}`;
  }
  return 'ws://127.0.0.1:4100/ws';
}

/**
 * 联机客户端。外部只需：connect() → join() → 每帧 update() → 渲染 peers。
 * 所有网络异常都吞掉并置 offline，由 Game 决定是否提示。
 */
export class Multiplayer {
  private ws: WebSocket | null = null;
  private reconnectTimer = 0;
  private stateValue: ConnectionState = 'offline';

  readonly peers = new Map<number, PeerCar>();
  private readonly targets = new Map<number, { x: number; z: number; yaw: number }>();
  private myId = 0;
  private myRoom = '';
  private myName = '';
  private myColor = 0x4cc9f0;
  private lastStateSent = 0;
  private readonly sendInterval = 1 / 20; // 20Hz 上报

  onStateChange?: (state: ConnectionState, message?: string) => void;
  onPeersChanged?: () => void;

  get state(): ConnectionState { return this.stateValue; }
  get room(): string { return this.myRoom; }
  get id(): number { return this.myId; }
  get connected(): boolean { return this.stateValue === 'connected'; }

  private setState(s: ConnectionState, msg?: string): void {
    if (this.stateValue === s && !msg) return;
    this.stateValue = s;
    this.onStateChange?.(s, msg);
  }

  connect(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    this.setState('connecting');
    try {
      const ws = new WebSocket(wsUrl());
      this.ws = ws;
      ws.onopen = () => {
        this.setState('connected');
        // 服务端重启/网络闪断后自动重新加入原房间（房间与名单已在服务端持久化）
        if (this.myRoom) this.sendJoin(this.myRoom, this.myName, this.myColor);
      };
      ws.onmessage = (e) => this.handleMessage(e.data);
      ws.onerror = () => { /* close 事件里统一处理 */ };
      ws.onclose = () => {
        this.ws = null;
        this.peers.clear();
        this.targets.clear();
        this.setState('offline');
        this.onPeersChanged?.();
        // 只在主动连接过（有房间意图）时自动重连
        if (this.myRoom) {
          window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = window.setTimeout(() => this.connect(), 3000);
        }
      };
    } catch {
      this.setState('error', '无法创建联机连接');
    }
  }

  private handleMessage(data: unknown): void {
    let msg: ServerMessage;
    try { msg = JSON.parse(String(data)); } catch { return; }
    if (msg.type === 'error') {
      this.setState('error', msg.msg || '联机错误');
      return;
    }
    if (msg.type === 'joined') {
      this.myId = Number(msg.id) || 0;
      this.myRoom = String(msg.room ?? '');
      this.peers.clear();
      normalizePlayers(msg.players).forEach((p) => {
        if (p.id !== this.myId) { this.peers.set(p.id, p); this.targets.set(p.id, { x: p.x, z: p.z, yaw: p.yaw }); }
      });
      this.setState('connected');
      this.onPeersChanged?.();
      return;
    }
    if (msg.type === 'peers') {
      const incoming = normalizePlayers(msg.players);
      const seen = new Set<number>();
      for (const p of incoming) {
        if (p.id === this.myId) continue;
        seen.add(p.id);
        const prev = this.peers.get(p.id);
        if (prev) {
          // 保留平滑用的位置，更新其他字段
          prev.name = p.name; prev.color = p.color;
          prev.speed = p.speed; prev.progress = p.progress;
          prev.lap = p.lap; prev.nitro = p.nitro;
          this.targets.set(p.id, { x: p.x, z: p.z, yaw: p.yaw });
        } else {
          this.peers.set(p.id, p);
          this.targets.set(p.id, { x: p.x, z: p.z, yaw: p.yaw });
          this.onPeersChanged?.();
        }
      }
      for (const id of [...this.peers.keys()]) {
        if (!seen.has(id)) { this.peers.delete(id); this.targets.delete(id); this.onPeersChanged?.(); }
      }
      return;
    }
    if (msg.type === 'peer_join' && msg.player) {
      // peers 广播会补全状态；这里仅触发 UI 刷新
      this.onPeersChanged?.();
    }
  }

  /** 加入/创建房间。room 为空时由服务端分配随机数（前端生成 4 位码） */
  join(room: string, name: string, color: number): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.connect();
      // 等待 open 后再 join
      const tryJoin = () => {
        if (this.ws?.readyState === WebSocket.OPEN) this.sendJoin(room, name, color);
        else if (this.stateValue !== 'offline') window.setTimeout(tryJoin, 150);
      };
      window.setTimeout(tryJoin, 150);
      return;
    }
    this.sendJoin(room, name, color);
  }

  private sendJoin(room: string, name: string, color: number): void {
    this.myName = name;
    this.myColor = color;
    this.ws?.send(JSON.stringify({ type: 'join', room, name, color }));
  }

  leave(): void {
    window.clearTimeout(this.reconnectTimer);
    this.myRoom = '';
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'leave' }));
    }
    this.peers.clear();
    this.targets.clear();
    this.onPeersChanged?.();
  }

  /** 每个渲染帧调用：按 dt 上报自身状态，并对远程车做指数平滑插值 */
  update(dt: number, self: { x: number; z: number; yaw: number; speed: number; progress: number; lap: number; nitro: number }): void {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.lastStateSent += dt;
    if (this.lastStateSent >= this.sendInterval) {
      this.lastStateSent = 0;
      this.ws.send(JSON.stringify({ type: 'state', ...self }));
    }
    // 指数平滑：alpha 与帧率无关，网络抖动被吸收
    const alpha = 1 - Math.exp(-8 * dt);
    for (const [id, car] of this.peers) {
      const t = this.targets.get(id);
      if (!t) continue;
      car.x += (t.x - car.x) * alpha;
      car.z += (t.z - car.z) * alpha;
      // 角度按最短路径插值
      let diff = t.yaw - car.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      car.yaw += diff * alpha;
    }
  }

  /** 生成 4 位房间码（大写字母+数字，排除易混淆字符） */
  static generateRoom(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < 4; i++) out += chars[Math.floor(Math.random() * chars.length)];
    return out;
  }
}
