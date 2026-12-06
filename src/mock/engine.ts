import type { ApiEnvelope, FetchRequest } from '@/api/generated/shared/types';
import { ApiError } from '@/api/errors';
import { getSettings } from '@/api/settings';
import { MockError, type RawRouteDef, type RawRouteHandler, type RouteContext, type RouteDef, type RouteHandler } from './kit';
import { rawRoutes, routes } from './routes';
import { createSeed, DB_VERSION } from './seed';
import type { MockDb } from './types';

const STORAGE_KEY = 'srvf.mock.db';
/** 演示数据超过 12 小时自动重新播种，保证「进行中活动」「待办」始终新鲜。 */
const SEED_TTL_MS = 12 * 60 * 60 * 1000;

let db: MockDb | null = null;

function loadDb(): MockDb | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MockDb;
    if (parsed.version !== DB_VERSION) return null;
    if (Date.now() - new Date(parsed.seededAt).getTime() > SEED_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function getDb(): MockDb {
  if (!db) db = loadDb() ?? createSeed();
  return db;
}

export function saveDb(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(getDb()));
  } catch {
    /* 存储已满或被禁用：演示数据仅保留在内存 */
  }
}

/** 恢复出厂演示数据（设置页「重置演示数据」）。 */
export function resetDb(): MockDb {
  db = createSeed();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
  saveDb();
  return db;
}

interface Compiled {
  method: string;
  segs: string[];
  handler: RouteHandler | RawRouteHandler;
}

function compile(defs: readonly (RouteDef | RawRouteDef)[]): Compiled[] {
  return defs.map(([method, pattern, handler]) => ({
    method: method.toUpperCase(),
    segs: pattern.split('/').filter(Boolean),
    handler,
  }));
}

const compiledRoutes = compile(routes);
const compiledRaw = compile(rawRoutes);

/** 逐段匹配，静态段优先于参数段，支持回溯。 */
function match(table: Compiled[], method: string, parts: string[]): { handler: Compiled['handler']; params: Record<string, string> } | null {
  const pool = table.filter((entry) => entry.method === method.toUpperCase());
  const params: Record<string, string> = {};

  const walk = (index: number, candidates: Compiled[]): Compiled | null => {
    if (index === parts.length) return candidates.find((entry) => entry.segs.length === parts.length) ?? null;
    // 同一层可能有多个静态段相同的路由（/me 与 /me/capabilities），要逐个尝试。
    for (const entry of candidates.filter((candidate) => candidate.segs[index] === parts[index])) {
      const hit = walk(index + 1, [entry]);
      if (hit) return hit;
    }
    for (const entry of candidates) {
      const segment = entry.segs[index];
      if (segment?.startsWith(':')) {
        const name = segment.slice(1);
        params[name] = decodeURIComponent(parts[index]);
        const hit = walk(index + 1, [entry]);
        if (hit) return hit;
        delete params[name];
      }
    }
    return null;
  };

  const hit = walk(0, pool);
  return hit ? { handler: hit.handler, params: { ...params } } : null;
}

function toApiError(error: unknown, request: FetchRequest): unknown {
  if (error instanceof MockError) {
    return new ApiError({
      code: error.code,
      status: error.status,
      message: error.message,
      method: request.method,
      path: request.path,
    });
  }
  return error;
}

/** 同步分发（测试用）：无延迟，直接返回 data 或抛 ApiError。 */
export async function dispatch(request: FetchRequest, formData?: FormData): Promise<{ data: unknown; svg?: string }> {
  const store = getDb();
  const parts = request.path.split('/').filter(Boolean);
  const hit = match(formData ? compiledRaw : compiledRoutes, request.method, parts);
  if (!hit) {
    throw new ApiError({
      code: 40400,
      status: 404,
      message: `未找到接口 ${request.method} ${request.path}`,
      method: request.method,
      path: request.path,
    });
  }
  const user = store.users.find((candidate) => candidate.id === store.session.userId) ?? null;
  const member = user?.memberId ? (store.members.find((candidate) => candidate.id === user.memberId) ?? null) : null;
  const ctx: RouteContext = {
    db: store,
    method: request.method.toUpperCase(),
    path: request.path,
    params: hit.params,
    query: request.query ?? {},
    body: (request.body ?? {}) as Record<string, unknown>,
    formData,
    now: new Date(),
    user,
    member,
    id: (prefix) => {
      store.counters[prefix] = (store.counters[prefix] ?? 0) + 1;
      return `${prefix}-${String(store.counters[prefix]).padStart(4, '0')}`;
    },
    save: saveDb,
  };
  try {
    const result = await hit.handler(ctx);
    if (ctx.method !== 'GET') saveDb();
    if (formData) return result as { data: unknown; svg?: string };
    return { data: result ?? null };
  } catch (error) {
    throw toApiError(error, request);
  }
}

async function latency(): Promise<void> {
  const ms = getSettings().mockLatency;
  if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms * (0.6 + Math.random() * 0.8)));
}

export async function mockJson(request: FetchRequest): Promise<ApiEnvelope<unknown>> {
  await latency();
  const result = await dispatch(request);
  return { code: 0, message: 'ok', data: result.data ?? null };
}

export async function mockForm(path: string, formData: FormData): Promise<ApiEnvelope<unknown>> {
  await latency();
  const result = await dispatch({ method: 'POST', path }, formData);
  return { code: 0, message: 'ok', data: result.data ?? null };
}

export async function mockSvg(path: string): Promise<string> {
  await latency();
  const result = await dispatch({ method: 'POST', path }, new FormData());
  if (!result.svg) {
    throw new ApiError({ code: -2, status: 500, message: '二维码生成失败', method: 'POST', path });
  }
  return result.svg;
}
