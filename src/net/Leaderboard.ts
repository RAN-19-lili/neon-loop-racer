/**
 * 排行榜网络层：把后端的 REST 接口封装成前端易用的方法。
 * 设计原则：后端不可用（未启动 / 上线后无后端）时静默降级，
 * 绝不让网络请求影响游戏主流程——这是「数据存储」加分项的安全底线。
 *
 * 后端地址默认取当前 Origin 的 4000 端口（本地开发）；
 * 上线后如后端同源部署或用反代，可用 window.__LEADERBOARD_API__ 覆盖。
 */

export interface ScoreEntry {
  id: number;
  rank: number;
  player: string;
  totalMs: number;
  bestLapMs: number;
  finishRank: number;
  totalRacers: number;
  difficulty: string;
  /** 旧后端/旧记录可能没有该字段 */
  mapId?: string | null;
  createdAt: string;
}

export interface ScoreSubmit {
  player: string;
  totalMs: number;
  bestLapMs: number;
  rank: number;
  totalRacers: number;
  difficulty: string;
  mapId: string;
}

declare global {
  interface Window {
    __LEADERBOARD_API__?: string;
    __LEADERBOARD_SHARECODE__?: string;
  }
}

function apiBase(): string {
  if (window.__LEADERBOARD_API__) return window.__LEADERBOARD_API__;
  // 本地 Vite 开发在 5173/4173，后端固定 4000；同源部署时可改成 ''。
  return `${window.location.protocol}//${window.location.hostname}:4000`;
}

/**
 * 拼出完整请求 URL。线上公网后端走 WorkBuddy 发布网关，
 * 网关要求每个请求附带 sharecode 鉴权；本地后端不需要该参数。
 */
function apiUrl(path: string): string {
  const url = new URL(path, apiBase());
  const shareCode = window.__LEADERBOARD_SHARECODE__;
  if (shareCode) url.searchParams.set('sharecode', shareCode);
  return url.toString();
}

/** 带超时的 fetch，避免后端未启动时长时间挂起 */
async function request<T>(path: string, init?: RequestInit, timeoutMs = 2500): Promise<T | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(apiUrl(path), {
      ...init,
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    });
    if (!res.ok) return null;
    const data = await res.json() as { ok?: boolean } & T;
    return data.ok === false ? null : data;
  } catch {
    // 后端不可达 / 超时 / CORS 失败：静默降级，游戏照常运行
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/** 提交一局成绩；成功返回后端分配的 id，失败返回 null（不影响结算） */
export async function submitScore(score: ScoreSubmit): Promise<number | null> {
  const data = await request<{ id: number }>('/api/scores', {
    method: 'POST',
    body: JSON.stringify(score),
  });
  return data?.id ?? null;
}

/** 拉取指定地图的排行榜；后端不可用时返回 null（用于区分「离线」与「空榜」） */
export async function fetchLeaderboard(
  limit = 10,
  mapId?: string,
  difficulty?: string,
): Promise<ScoreEntry[] | null> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (mapId) query.set('mapId', mapId);
  if (difficulty) query.set('difficulty', difficulty);
  const data = await request<{ items: ScoreEntry[] }>(`/api/leaderboard?${query}`);
  return data ? data.items : null;
}

/** 拉取全局统计；后端不可用时返回 null */
export async function fetchStats(): Promise<{
  totalRuns: number; wins: number; fastestMs: number | null; fastestLapMs: number | null;
} | null> {
  return request('/api/stats');
}
