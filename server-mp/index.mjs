/**
 * Neon Loop Racer · 联机对战后端（零外部依赖）
 * ------------------------------------------------------------------
 * 原生实现 RFC6455 WebSocket 握手与文本帧解析，无需 ws 等第三方包。
 * 功能：房间码（4 位）加入、20Hz 车辆状态广播、断线自动清理、存活检测。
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
 */
import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT) || 4100;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const TICK_MS = 50;          // 20Hz 广播
const STALE_MS = 15000;      // 15 秒无状态视为掉线
const MAX_PLAYERS = 8;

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
/** @type {Map<string, Map<number, object>>} room -> (id -> player) */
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
  }));
}

function broadcast(room, obj, excludeId) {
  const data = textFrame(JSON.stringify(obj));
  const members = rooms.get(room);
  if (!members) return;
  for (const p of members.values()) {
    if (p.id === excludeId) continue;
    try { p.ws.write(data); } catch { /* 单个连接异常不影响其他玩家 */ }
  }
}

function removePlayer(p) {
  if (!p.room) return;
  const members = rooms.get(p.room);
  if (members) {
    members.delete(p.id);
    if (members.size === 0) rooms.delete(p.room);
    else broadcast(p.room, { type: 'peer_leave', id: p.id });
  }
  p.room = null;
  try { p.ws.end(); } catch { /* ignore */ }
}

/* ------------------------------ HTTP + WS 服务 ------------------------------ */
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/api/health') {
    const payload = JSON.stringify({
      ok: true, service: 'neon-loop-racer-multiplayer',
      rooms: rooms.size, players: [...rooms.values()].reduce((n, r) => n + r.size, 0),
      time: Date.now(),
    });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Content-Length': Buffer.byteLength(payload),
    });
    res.end(payload);
    return;
  }
  const payload = JSON.stringify({ ok: false, error: 'Not Found' });
  res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(payload);
});

server.on('upgrade', (req, socket) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== '/ws') { socket.destroy(); return; }
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  const accept = acceptKey(key);
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );

  const player = {
    id: nextId++, ws: socket, room: null, name: '', color: 0x4cc9f0,
    x: 0, z: 0, yaw: 0, speed: 0, progress: 0, lap: 1, nitro: 0,
    lastSeen: Date.now(), buf: Buffer.alloc(0),
  };
  socket.setNoDelay(true);

  const sendError = (msg) => {
    try { socket.write(textFrame(JSON.stringify({ type: 'error', msg }))); } catch { /* ignore */ }
  };

  socket.on('data', (chunk) => {
    player.buf = Buffer.concat([player.buf, chunk]);
    // 循环解析：一个 TCP 包可能含多帧，或一帧被拆成多个包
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
        if (player.room === room) continue;
        removePlayer(player);
        let members = rooms.get(room);
        if (!members) { members = new Map(); rooms.set(room, members); }
        if (members.size >= MAX_PLAYERS) { sendError('房间已满'); continue; }
        player.room = room;
        player.name = sanitizeName(msg.name);
        player.color = sanitizeColor(msg.color);
        player.lap = 1; player.progress = 0;
        members.set(player.id, player);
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
        continue;
      }

      if (msg.type === 'leave') { removePlayer(player); continue; }
    }
  });

  const cleanup = () => removePlayer(player);
  socket.on('close', cleanup);
  socket.on('error', cleanup);
});

// 定期广播房间快照 + 踢掉超时玩家
setInterval(() => {
  const now = Date.now();
  for (const [room, members] of rooms) {
    for (const p of [...members.values()]) {
      if (now - p.lastSeen > STALE_MS) removePlayer(p);
    }
    if (members.size > 0) broadcast(room, { type: 'peers', players: roomPlayers(room) });
  }
}, TICK_MS);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[联机后端] http://0.0.0.0:${PORT}  WebSocket: ws://0.0.0.0:${PORT}/ws`);
});
