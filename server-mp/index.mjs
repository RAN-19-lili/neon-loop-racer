/**
 * Neon Loop Racer · 联机对战后端（零外部依赖 + SQLite 房间持久化）
 * ------------------------------------------------------------------
 * 原生实现 RFC6455 WebSocket 握手与文本帧解析，无需 ws 等第三方包。
 * 房间与成员名单持久化到 node:sqlite（server-mp/data/rooms.sqlite），
 * 进程重启后自动恢复房间码、成员与最后位置，前端重连会自动重新加入。
 *
 * 启动：node server-mp/index.mjs
 * 端口：默认 4100，可用环境变量 PORT 覆盖；绑定 0.0.0.0 供沙箱部署。
 *
 * 客户端协议（JSON 文本帧）：
 *   上行 join   { type:'join', room, name, color }       加入/创建房间
 *   上行 state  { type:'state', x,z,yaw,speed,progress,lap,nitro }  本车状态
 *   上行 leave  { type:'leave' }                         主动离开
 *   下行 joined { type:'joined', id, room, players:[] }  加入成功
 *   下行 peers  { type:'peers', players:[...] }          房间内所有车（20Hz）
 *   下行 peer_join / peer_leave { type, player/id }      成员变动
 *   下行 error  { type:'error', msg }
 *
 * 持久化可调环境变量：
 *   OFFLINE_TTL_HOURS  离线成员保留小时数（默认 24）
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const PORT = Number(process.env.PORT) || 4100;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const TICK_MS = 50;                                   // 20Hz 广播
const STALE_MS = 15000;                               // 15 秒无状态视为掉线（转为离线保留）
const OFFLINE_TTL_MS = (Number(process.env.OFFLINE_TTL_HOURS) || 24) * 3600 * 1000;
const MAX_PLAYERS = 8;                                // 同时在线人数上限
const SAVE_THROTTLE_MS = 1000;                        // 状态写库节流（避免每帧写盘）

/* ------------------------------ SQLite 持久化 ------------------------------ */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'rooms.sqlite');
const db = new DatabaseSync(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS rooms (
    code       TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS players (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    room       TEXT NOT NULL,
    name       TEXT NOT NULL,
    color      INTEGER NOT NULL,
    x          REAL NOT NULL DEFAULT 0,
    z          REAL NOT NULL DEFAULT 0,
    yaw        REAL NOT NULL DEFAULT 0,
    speed      REAL NOT NULL DEFAULT 0,
    progress   REAL NOT NULL DEFAULT 0,
    lap        INTEGER NOT NULL DEFAULT 1,
    nitro      REAL NOT NULL DEFAULT 0,
    joined_at  INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    online     INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_players_room ON players(room);
`);

const sqlUpsertRoom = db.prepare(`
  INSERT INTO rooms(code, created_at, updated_at) VALUES(?,?,?)
  ON CONFLICT(code) DO UPDATE SET updated_at=excluded.updated_at
`);
const sqlUpsertPlayer = db.prepare(`
  INSERT INTO players(id,room,name,color,x,z,yaw,speed,progress,lap,nitro,joined_at,updated_at,online)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(id) DO UPDATE SET
    room=excluded.room, name=excluded.name, color=excluded.color,
    x=excluded.x, z=excluded.z, yaw=excluded.yaw, speed=excluded.speed,
    progress=excluded.progress, lap=excluded.lap, nitro=excluded.nitro,
    updated_at=excluded.updated_at, online=excluded.online
`);
const sqlDeletePlayer = db.prepare('DELETE FROM players WHERE id=?');
const sqlDeleteRoom = db.prepare('DELETE FROM rooms WHERE code=?');

function saveRoom(code) {
  sqlUpsertRoom.run(code, Date.now(), Date.now());
}
function savePlayer(p, force = false) {
  if (!force && !p.online) return;
  const now = Date.now();
  if (!force && now - p.savedAt < SAVE_THROTTLE_MS) return;
  p.savedAt = now;
  p.updatedAt = now;
  sqlUpsertPlayer.run(
    p.id, p.room, p.name, p.color, p.x, p.z, p.yaw, p.speed,
    p.progress, p.lap, p.nitro, p.joinedAt, now, p.online ? 1 : 0,
  );
}

/* ------------------------------ WebSocket 帧工具 ------------------------------ */
function acceptKey(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

/** 解析一个客户端帧（客户端必须 mask）。数据不全返回 null。 */
function parseFrame(buf) {
  if (buf.length < 2) return null;
  const b0 = buf[0], b1 = buf[1];
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let len = b1 & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2); offset = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    const big = buf.readBigUInt64BE(2);
    if (big > 8n * 1024n) return { invalid: true };
    len = Number(big); offset = 10;
  }
  if (!masked || len > 8 * 1024) return { invalid: true };
  if (buf.length < offset + 4 + len) return null;
  const mask = buf.subarray(offset, offset + 4);
  const payload = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) payload[i] = buf[offset + 4 + i] ^ mask[i & 3];
  return { opcode, payload, consumed: offset + 4 + len };
}

/** 构造服务端文本帧（服务端不 mask） */
function textFrame(str) {
  const payload = Buffer.from(str, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2); header[0] = 0x81; header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4); header[0] = 0x81; header[1] = 126; header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10); header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/* ------------------------------ 房间状态 ------------------------------ */
/** @type {Map<string, Map<number, object>>} room -> (id -> player)，含离线持久化成员 */
const rooms = new Map();
let nextId = 1;

function sanitizeName(v) {
  return String(v ?? '无名车手').trim().slice(0, 12) || '无名车手';
}
function sanitizeColor(v) {
  const n = Number(v);
  return Number.isFinite(n) ? (n & 0xffffff) : 0x4cc9f0;
}
function sanitizeRoom(v) {
  const s = String(v ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  return s.length === 4 ? s : null;
}
function roomPlayers(room) {
  return [...(rooms.get(room)?.values() ?? [])].map((p) => ({
    id: p.id, name: p.name, color: p.color,
    x: p.x, z: p.z, yaw: p.yaw, speed: p.speed,
    progress: p.progress, lap: p.lap, nitro: p.nitro,
    online: p.online,
  }));
}
function onlineCount(room) {
  return [...(rooms.get(room)?.values() ?? [])].filter((p) => p.online).length;
}

function broadcast(room, obj, excludeId) {
  const data = textFrame(JSON.stringify(obj));
  const members = rooms.get(room);
  if (!members) return;
  for (const p of members.values()) {
    if (p.id === excludeId || !p.online || !p.ws) continue;
    try { p.ws.write(data); } catch { /* 单个连接异常不影响其他玩家 */ }
  }
}

/** 从数据库恢复房间与成员；离线成员保留最后位置，重启后仍出现在房间里 */
function loadPersisted() {
  for (const row of db.prepare('SELECT code FROM rooms').all()) rooms.set(row.code, new Map());
  const rows = db.prepare('SELECT * FROM players ORDER BY updated_at DESC').all();
  for (const row of rows) {
    let members = rooms.get(row.room);
    if (!members) { members = new Map(); rooms.set(row.room, members); }
    const p = {
      id: row.id, ws: null, room: row.room, name: row.name, color: row.color,
      x: row.x, z: row.z, yaw: row.yaw, speed: row.speed,
      progress: row.progress, lap: row.lap, nitro: row.nitro,
      lastSeen: 0, updatedAt: row.updated_at, joinedAt: row.joined_at,
      savedAt: row.updated_at, online: false, buf: Buffer.alloc(0),
    };
    members.set(p.id, p);
    nextId = Math.max(nextId, p.id + 1);
  }
  // 重启后所有成员都置为离线（数据库里可能残留 online=1）
  db.prepare('UPDATE players SET online=0').run();
  for (const code of rooms.keys()) saveRoom(code);
  console.log(`[联机后端] 从 SQLite 恢复 ${rooms.size} 个房间、${rows.length} 名成员`);
}
loadPersisted();

/** 断线/离开：保留成员记录（离线），不删房间；hard=true 时才真正删除 */
function removePlayer(p, hard = false) {
  if (!p.room) return;
  const room = p.room;
  const wasOnline = p.online;
  const members = rooms.get(room);
  if (members) {
    members.delete(p.id);
    if (wasOnline) broadcast(room, { type: 'peer_leave', id: p.id });
  }
  if (hard) {
    sqlDeletePlayer.run(p.id);
  } else {
    // 断线时强制落库最后一帧，避免写库节流把最后位置/进度丢掉
    p.online = false;
    savePlayer(p, true);
    // 离线成员重新放回房间，供重连后恢复名单与最后位置
    if (members) members.set(p.id, p);
  }
  p.room = null;
  p.ws = null;
  p.lastSeen = 0;
}

/* ------------------------------ HTTP + WS 服务 ------------------------------ */
function jsonResponse(res, code, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/api/health') {
    jsonResponse(res, 200, {
      ok: true, service: 'neon-loop-racer-multiplayer',
      rooms: rooms.size,
      players: [...rooms.values()].reduce((n, r) => n + r.size, 0),
      online: [...rooms.values()].reduce((n, r) => n + [...r.values()].filter((p) => p.online).length, 0),
      persisted: true, db: DB_PATH, time: Date.now(),
    });
    return;
  }
  if (url.pathname === '/api/rooms') {
    jsonResponse(res, 200, {
      ok: true,
      rooms: [...rooms.entries()].map(([code, members]) => ({
        code,
        players: [...members.values()].map((p) => ({
          id: p.id, name: p.name, color: p.color, online: p.online,
          lap: p.lap, progress: p.progress, updatedAt: p.updatedAt,
        })),
      })),
    });
    return;
  }
  jsonResponse(res, 404, { ok: false, error: 'Not Found' });
});

server.on('upgrade', (req, socket) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== '/ws') { socket.destroy(); return; }
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
  );

  const player = {
    id: 0, ws: socket, room: null, name: '', color: 0x4cc9f0,
    x: 0, z: 0, yaw: 0, speed: 0, progress: 0, lap: 1, nitro: 0,
    lastSeen: Date.now(), updatedAt: Date.now(), joinedAt: Date.now(),
    savedAt: 0, online: false, buf: Buffer.alloc(0),
  };
  socket.setNoDelay(true);

  const sendError = (msg) => {
    try { socket.write(textFrame(JSON.stringify({ type: 'error', msg }))); } catch { /* ignore */ }
  };

  socket.on('data', (chunk) => {
    player.buf = Buffer.concat([player.buf, chunk]);
    for (;;) {
      const frame = parseFrame(player.buf);
      if (!frame) break;
      if (frame.invalid) { socket.destroy(); return; }
      player.buf = player.buf.subarray(frame.consumed);

      if (frame.opcode === 0x8) { removePlayer(player); return; } // close
      if (frame.opcode === 0x9) { // ping -> pong
        try { socket.write(Buffer.concat([Buffer.from([0x8a, 0]), frame.payload])); } catch { /* ignore */ }
        continue;
      }
      if (frame.opcode !== 0x1) continue; // 只处理文本帧

      player.lastSeen = Date.now();
      let msg;
      try { msg = JSON.parse(frame.payload.toString('utf8')); } catch { continue; }
      if (!msg || typeof msg.type !== 'string') continue;

      if (msg.type === 'join') {
        const room = sanitizeRoom(msg.room);
        if (!room) { sendError('房间码无效'); continue; }
        const name = sanitizeName(msg.name);
        const color = sanitizeColor(msg.color);
        if (player.room === room) continue;

        let members = rooms.get(room);
        if (!members) { members = new Map(); rooms.set(room, members); saveRoom(room); }
        if (onlineCount(room) >= MAX_PLAYERS) { sendError('房间已满'); continue; }

        // 优先复用同名离线成员（重启/重连后 id 与名单保持稳定）
        let adopted = null;
        let newest = -1;
        for (const p of members.values()) {
          if (p.online) continue;
          if (p.name.toLowerCase() !== name.toLowerCase()) continue;
          if (p.updatedAt > newest) { newest = p.updatedAt; adopted = p; }
        }
        if (adopted) {
          player.id = adopted.id;
          player.joinedAt = adopted.joinedAt;
        } else {
          player.id = nextId++;
          player.joinedAt = Date.now();
        }
        player.room = room;
        player.name = name;
        player.color = color;
        player.lap = 1; player.progress = 0;
        player.online = true;
        player.lastSeen = Date.now();
        members.set(player.id, player);
        savePlayer(player, true);
        socket.write(textFrame(JSON.stringify({
          type: 'joined', id: player.id, room, players: roomPlayers(room),
        })));
        broadcast(room, {
          type: 'peer_join',
          player: { id: player.id, name: player.name, color: player.color },
        }, player.id);
        continue;
      }

      if (msg.type === 'state') {
        if (!player.room) continue;
        const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
        player.x = num(msg.x); player.z = num(msg.z);
        player.yaw = num(msg.yaw); player.speed = num(msg.speed);
        player.progress = num(msg.progress); player.lap = Math.max(1, Math.round(num(msg.lap, 1)));
        player.nitro = num(msg.nitro);
        savePlayer(player);
        continue;
      }

      if (msg.type === 'leave') { removePlayer(player); continue; }
    }
  });

  const cleanup = () => removePlayer(player);
  socket.on('close', cleanup);
  socket.on('error', cleanup);
});

// 定期广播房间快照；在线超时转离线保留，离线超 TTL 才清理
setInterval(() => {
  const now = Date.now();
  for (const [room, members] of rooms) {
    for (const p of [...members.values()]) {
      if (p.online && now - p.lastSeen > STALE_MS) removePlayer(p); // 转离线，不删名单
      else if (!p.online && now - p.updatedAt > OFFLINE_TTL_MS) removePlayer(p, true);
    }
    if (onlineCount(room) > 0) broadcast(room, { type: 'peers', players: roomPlayers(room) });
    if (members.size === 0) { rooms.delete(room); sqlDeleteRoom.run(room); }
  }
}, TICK_MS);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[联机后端] http://0.0.0.0:${PORT}  WebSocket: ws://0.0.0.0:${PORT}/ws`);
  console.log(`[数据库] ${DB_PATH}`);
});
