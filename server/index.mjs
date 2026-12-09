/**
 * Neon Loop Racer · 排行榜后端（零外部依赖）
 * ------------------------------------------------------------------
 * 技术选型：Node.js 22 内置 http + node:sqlite，无需 npm install。
 * 为什么不用 MySQL/SpringBoot/FastAPI：课程环境无 MySQL 服务，Node 内置 SQLite
 * 一个文件即可完成「数据存储」特别加分项，且随项目一起启动最简单。
 * 数据表结构用标准 SQL，未来要迁 MySQL 只需替换连接层，SQL 语句基本通用。
 *
 * 启动：node server/index.mjs
 * 端口：默认 4000，可用环境变量 PORT 覆盖
 * 数据库：server/data/leaderboard.sqlite（自动创建）
 *
 * 接口：
 *   GET  /api/health              健康检查
 *   GET  /api/leaderboard?limit=10&mapId=&difficulty=  排行榜（按地图隔离，按总用时升序）
 *   POST /api/scores              提交成绩 JSON
 *   GET  /api/stats               统计：总场次 / 完赛数 / 最快圈
 *   OPTIONS *                    CORS 预检
 */
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'leaderboard.sqlite');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS scores (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    player       TEXT    NOT NULL,
    total_ms     INTEGER NOT NULL,
    best_lap_ms  INTEGER NOT NULL,
    rank         INTEGER NOT NULL,
    total_racers INTEGER NOT NULL,
    difficulty   TEXT    NOT NULL DEFAULT 'normal',
    created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_scores_total ON scores(total_ms);
`);

// 幂等迁移：旧库没有 map_id，历史记录保持 NULL，不混入任何地图分榜。
// 新增成绩写入时一定带 mapId，因此四张地图从此各自独立。
const scoreColumns = db.prepare('PRAGMA table_info(scores)').all();
if (!scoreColumns.some((column) => column.name === 'map_id')) {
  db.exec('ALTER TABLE scores ADD COLUMN map_id TEXT');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_scores_map_total ON scores(map_id, total_ms)');

const PORT = Number(process.env.PORT) || 4000;
const VALID_MAPS = new Set(['city', 'aegean', 'egypt', 'snow']);

/* ------------------------------ 工具函数 ------------------------------ */
const send = (res, status, body) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
};
const readBody = (req) => new Promise((resolve, reject) => {
  let raw = '';
  req.on('data', (c) => {
    raw += c;
    if (raw.length > 16 * 1024) reject(new Error('请求体过大'));
  });
  req.on('end', () => {
    try { resolve(JSON.parse(raw || '{}')); }
    catch { reject(new Error('JSON 解析失败')); }
  });
});

/* ------------------------------ 数据表操作 ------------------------------ */
function insertScore(d) {
  const stmt = db.prepare(`
    INSERT INTO scores (player, total_ms, best_lap_ms, rank, total_racers, difficulty, map_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const info = stmt.run(
    d.player, d.totalMs, d.bestLapMs, d.rank, d.totalRacers, d.difficulty, d.mapId ?? null,
  );
  return Number(info.lastInsertRowid);
}

function leaderboard(limit, difficulty, mapId) {
  const where = [];
  const args = [];
  if (VALID_MAPS.has(mapId)) {
    // 只显示本图成绩；旧记录 map_id 为 NULL，不混入任何分榜。
    where.push('map_id = ?');
    args.push(mapId);
  }
  if (difficulty) {
    where.push('difficulty = ?');
    args.push(difficulty);
  }
  args.push(limit);
  const sql = `SELECT * FROM scores${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY total_ms ASC LIMIT ?`;
  const rows = db.prepare(sql).all(...args);
  return rows.map((r, i) => ({
    id: r.id, rank: i + 1, player: r.player,
    totalMs: r.total_ms, bestLapMs: r.best_lap_ms,
    finishRank: r.rank, totalRacers: r.total_racers,
    difficulty: r.difficulty, mapId: r.map_id ?? null, createdAt: r.created_at,
  }));
}

function stats() {
  const s = db.prepare(`
    SELECT COUNT(*) AS total,
           MIN(total_ms) AS fastest,
           MIN(best_lap_ms) AS fastest_lap,
           SUM(CASE WHEN rank = 1 THEN 1 ELSE 0 END) AS wins
    FROM scores
  `).get();
  return {
    totalRuns: s.total,
    wins: s.wins || 0,
    fastestMs: s.fastest ?? null,
    fastestLapMs: s.fastest_lap ?? null,
  };
}

/* ------------------------------ HTTP 服务 ------------------------------ */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'OPTIONS') return send(res, 204, {});

  try {
    if (req.method === 'GET' && url.pathname === '/api/health') {
      return send(res, 200, { ok: true, service: 'neon-loop-racer-leaderboard', time: Date.now() });
    }

    if (req.method === 'GET' && url.pathname === '/api/leaderboard') {
      const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit')) || 10));
      const difficulty = url.searchParams.get('difficulty') || '';
      const mapId = url.searchParams.get('mapId') || '';
      return send(res, 200, {
        ok: true, limit, difficulty: difficulty || null, mapId: mapId || null,
        items: leaderboard(limit, difficulty, mapId),
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/stats') {
      return send(res, 200, { ok: true, ...stats() });
    }

    if (req.method === 'POST' && url.pathname === '/api/scores') {
      const body = await readBody(req);
      const player = String(body.player ?? '玩家').trim().slice(0, 24) || '玩家';
      const totalMs = Number(body.totalMs);
      const bestLapMs = Number(body.bestLapMs);
      const rank = Number(body.rank);
      const totalRacers = Number(body.totalRacers);
      const difficulty = ['rookie', 'normal', 'pro'].includes(body.difficulty) ? body.difficulty : 'normal';
      if (![totalMs, bestLapMs, rank, totalRacers].every(Number.isFinite) || totalMs <= 0 || bestLapMs <= 0) {
        return send(res, 400, { ok: false, error: '成绩字段无效' });
      }
      // 新客户端总是带 mapId；旧客户端不传时存 NULL，不进入任何地图分榜。
      const mapId = typeof body.mapId === 'string' && VALID_MAPS.has(body.mapId) ? body.mapId : null;
      const id = insertScore({ player, totalMs, bestLapMs, rank, totalRacers, difficulty, mapId });
      return send(res, 201, { ok: true, id });
    }

    send(res, 404, { ok: false, error: 'Not Found' });
  } catch (err) {
    send(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[排行榜后端] http://0.0.0.0:${PORT}`);
  console.log(`[数据库] ${DB_PATH}`);
});
