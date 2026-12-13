import type { AppManagedMemberSummaryDto } from '@/api/generated/app/types';
import type {
  MockActivity,
  MockDb,
  MockMember,
  MockPosition,
  MockRegistration,
  MockSession,
  MockUser,
} from './types';

/**
 * Mock 工具箱：handler 只依赖这里，不依赖 engine（避免循环引用）。
 *
 * 约定：handler 返回值就是信封里的 `data`；失败用 `throw fail.xxx()`。
 * 状态以 `ctx.db` 为准，写操作直接改 db，engine 会在非 GET 请求后持久化。
 */
export class MockError extends Error {
  constructor(
    readonly status: number,
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = 'MockError';
  }
}

export const fail = {
  badRequest: (message = '请求参数不正确', code = 40000) => new MockError(400, code, message),
  unauthorized: (message = '未登录或登录已失效', code = 40100) => new MockError(401, code, message),
  /** refresh / h5 续登失败：10007。 */
  refreshInvalid: (message = '登录状态已失效，请重新登录') => new MockError(401, 10007, message),
  loginFailed: (message = '账号或密码不正确') => new MockError(401, 10004, message),
  forbidden: (message = '没有权限执行此操作', code = 30100) => new MockError(403, code, message),
  notFound: (message = '资源不存在', code = 40400) => new MockError(404, code, message),
  conflict: (message = '操作冲突', code = 40900) => new MockError(409, code, message),
  tooManyRequests: (message = '操作太频繁，请稍后再试') => new MockError(429, 42900, message),
  notImplemented: (message = '此接口尚未在演示数据中实现') => new MockError(501, 50100, message),
};

export interface RouteContext {
  db: MockDb;
  method: string;
  path: string;
  params: Record<string, string>;
  query: Record<string, unknown>;
  body: Record<string, unknown>;
  /** multipart 请求的表单（仅 raw 路由）。 */
  formData?: FormData;
  now: Date;
  /** 当前登录用户；未登录为 null。 */
  user: MockUser | null;
  /** 当前登录用户关联的队员；没有关联为 null。 */
  member: MockMember | null;
  /** 生成带前缀的唯一 ID，如 ctx.id('reg') → 'reg-0007'。 */
  id: (prefix: string) => string;
  /** 立即持久化（engine 会在非 GET 后自动保存一次，这里用于流式多次写）。 */
  save: () => void;
}

export type RouteHandler = (ctx: RouteContext) => unknown;

/** [method, pattern, handler]；pattern 用 `:name` 表示路径参数。 */
export type RouteDef = readonly [method: string, pattern: string, handler: RouteHandler];

/** raw 路由：multipart / SVG。返回 `{ data }` 或 `{ svg }`（可异步）。 */
export interface RawResult {
  data?: unknown;
  svg?: string;
}
export type RawRouteHandler = (ctx: RouteContext) => RawResult | Promise<RawResult>;
export type RawRouteDef = readonly [method: string, pattern: string, handler: RawRouteHandler];

export function route(method: string, pattern: string, handler: RouteHandler): RouteDef {
  return [method, pattern, handler];
}
export function rawRoute(method: string, pattern: string, handler: RawRouteHandler): RawRouteDef {
  return [method, pattern, handler];
}

// ───────────────────────── 鉴权 ─────────────────────────

/** 需要登录（Bearer）。 */
export function requireUser(ctx: RouteContext): MockUser {
  if (!ctx.user) throw fail.unauthorized();
  return ctx.user;
}

/** 需要可使用队员端（关联 ACTIVE 队员）。账号级自助端点（改密/换手机）不要用它。 */
export function requireMember(ctx: RouteContext): MockMember {
  const user = requireUser(ctx);
  const member = ctx.member;
  if (!member || member.status !== 'ACTIVE') {
    const reason = !user.memberId
      ? 'MEMBER_NOT_LINKED'
      : member?.status === 'INACTIVE'
        ? 'MEMBER_INACTIVE'
        : 'MEMBER_DELETED';
    // 后端准入：canUseApp=false（未关联队员 / 停用 / 软删）一律 BizCode.FORBIDDEN = 40300，不是 RBAC 的 30100。
    throw fail.forbidden(`当前账号无法使用队员端（${reason}）`, 40300);
  }
  return member;
}

// ───────────────────────── 查询参数 ─────────────────────────

export function qStr(query: Record<string, unknown>, key: string): string | undefined {
  const value = query[key];
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number') return String(value);
  return undefined;
}

export function qNum(query: Record<string, unknown>, key: string, fallback: number): number {
  const value = query[key];
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export function qList(query: Record<string, unknown>, key: string): string[] {
  const value = query[key];
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === 'string' && value) return value.split(',').filter(Boolean);
  return [];
}

export function pageOf<T>(items: T[], query: Record<string, unknown>, defaultSize = 20) {
  const page = Math.max(1, qNum(query, 'page', 1));
  const pageSize = Math.max(1, Math.min(200, qNum(query, 'pageSize', defaultSize)));
  const start = (page - 1) * pageSize;
  return { items: items.slice(start, start + pageSize), total: items.length, page, pageSize };
}

export function sortBy<T>(items: T[], key: (item: T) => number | string, desc = false): T[] {
  return [...items].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    if (ka === kb) return 0;
    return (ka < kb ? -1 : 1) * (desc ? -1 : 1);
  });
}

// ───────────────────────── 查找 ─────────────────────────

export function findActivity(db: MockDb, id: string): MockActivity {
  const activity = db.activities.find((a) => a.id === id && !a.deletedAt);
  if (!activity) throw fail.notFound('活动不存在', 20001);
  return activity;
}

export function findSession(db: MockDb, activityId: string, sessionId: string): MockSession {
  const session = db.sessions.find((s) => s.id === sessionId && s.activityId === activityId && !s.deletedAt);
  if (!session) throw fail.notFound('场次不存在');
  return session;
}

export function findPosition(db: MockDb, activityId: string, positionId: string): MockPosition {
  const position = db.positions.find(
    (p) => p.id === positionId && p.activityId === activityId && !p.deletedAt,
  );
  if (!position) throw fail.notFound('岗位不存在');
  return position;
}

export function findMember(db: MockDb, memberId: string | null | undefined): MockMember | undefined {
  return memberId ? db.members.find((m) => m.id === memberId) : undefined;
}

export function activeSessions(db: MockDb, activityId: string): MockSession[] {
  return sortBy(
    db.sessions.filter((s) => s.activityId === activityId && !s.deletedAt),
    (s) => s.sortOrder,
  );
}

export function activePositions(db: MockDb, activityId: string, sessionId?: string | null): MockPosition[] {
  return sortBy(
    db.positions.filter(
      (p) =>
        p.activityId === activityId && !p.deletedAt && (sessionId === undefined || p.sessionId === sessionId),
    ),
    (p) => p.sortOrder,
  );
}

export function activeRegistrations(db: MockDb, activityId: string): MockRegistration[] {
  return db.registrations.filter((r) => r.activityId === activityId && !r.deletedAt);
}

export function organizationName(db: MockDb, organizationId: string | null | undefined): string {
  return db.organizations.find((o) => o.id === organizationId)?.name ?? '—';
}

// ───────────────────────── 责任关系 ─────────────────────────

export function isInitiator(activity: MockActivity, memberId: string): boolean {
  return activity.initiatorMemberId === memberId;
}
export function isOwner(activity: MockActivity, memberId: string): boolean {
  return activity.ownerMemberId === memberId;
}
export function activeCollaborator(db: MockDb, activityId: string, memberId: string) {
  return db.collaborators.find(
    (c) =>
      c.activityId === activityId &&
      c.memberId === memberId &&
      c.status === 'active' &&
      c.responsibilityType === 'collaborator',
  );
}
/** 发起人 / 负责人 / 在任协办。 */
export function isManager(db: MockDb, activity: MockActivity, memberId: string): boolean {
  return (
    isInitiator(activity, memberId) ||
    isOwner(activity, memberId) ||
    !!activeCollaborator(db, activity.id, memberId)
  );
}
export function canManageRegistrations(db: MockDb, activity: MockActivity, memberId: string): boolean {
  if (isOwner(activity, memberId)) return true;
  return !!activeCollaborator(db, activity.id, memberId)?.canManageRegistrations;
}
export function canManageAttendance(db: MockDb, activity: MockActivity, memberId: string): boolean {
  if (isOwner(activity, memberId)) return true;
  return !!activeCollaborator(db, activity.id, memberId)?.canManageAttendance;
}

// ───────────────────────── 投影 ─────────────────────────

export function memberLabel(db: MockDb, member: MockMember): string {
  const org = organizationName(db, member.primaryOrganizationId);
  return `${member.realName} · ${org}`;
}

/** 负责人视角的成员摘要。 */
export function memberSummary(
  db: MockDb,
  memberId: string | null | undefined,
): AppManagedMemberSummaryDto | undefined {
  const member = findMember(db, memberId);
  if (!member) return undefined;
  return {
    id: member.id,
    memberNo: member.memberNo,
    realName: member.realName,
    nickname: member.nickname,
    label: memberLabel(db, member),
    gradeCode: member.gradeCode,
  };
}

export function isFormalMember(member: MockMember | null | undefined): boolean {
  return !!member && /^level-[1-7]$/.test(member.gradeCode ?? '');
}

// ───────────────────────── 伪哈希 / 令牌 ─────────────────────────

/** 稳定的 64 位十六进制摘要，仅用于演示数据里的 contentHash / responseHash 等字段。 */
export function hash(...parts: (string | number | null | undefined)[]): string {
  const input = parts.map((p) => String(p ?? '')).join('|');
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  let out = '';
  let a = h1 >>> 0;
  let b = h2 >>> 0;
  for (let i = 0; i < 8; i += 1) {
    a = Math.imul(a ^ (a >>> 15), 2246822507) >>> 0;
    b = Math.imul(b ^ (b >>> 13), 3266489909) >>> 0;
    out += ((a ^ b) >>> 0).toString(16).padStart(8, '0');
  }
  return out;
}

function base64url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** JWT 形态的演示令牌：真实后端用服务端密钥签名，这里只保留可解码的 payload。 */
export function mockToken(payload: Record<string, unknown>): string {
  return `${base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${base64url(JSON.stringify(payload))}.mock-signature`;
}

/** 解码演示令牌 / 真实 JWT 的 payload（不验签），失败返回 null。 */
export function decodeTokenPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    const json = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(json, (c) => c.charCodeAt(0));
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * 操作键幂等：同一 operationKey + 同一意图重放，返回首次结果；
 * 同一 operationKey 换了意图，返回 21003（不要换键自动补偿未确认结果）。
 */
export function withOperationKey<T>(
  ctx: RouteContext,
  scope: string,
  key: unknown,
  intent: unknown,
  run: () => T,
  conflictCode = 21003,
): T {
  if (typeof key !== 'string' || key.length === 0) throw fail.badRequest('operationKey 必填');
  const id = `${scope}:${key}`;
  const fingerprint = JSON.stringify(intent ?? null);
  const existing = ctx.db.opKeys[id];
  if (existing) {
    if (existing.fingerprint !== fingerprint) throw fail.conflict('该操作键已用于其他请求', conflictCode);
    return existing.result as T;
  }
  const result = run();
  ctx.db.opKeys[id] = { fingerprint, result };
  return result;
}

export function operationKeyOf(body: Record<string, unknown>): string {
  const key = body.operationKey;
  if (typeof key !== 'string' || key.length === 0) throw fail.badRequest('operationKey 必填');
  return key;
}

export function assertConfirmed(body: Record<string, unknown>, message = '请先确认此操作'): void {
  if (body.confirmation !== true) throw fail.badRequest(message);
}

export function requiredString(body: Record<string, unknown>, key: string, message?: string): string {
  const value = body[key];
  if (typeof value !== 'string' || value.trim().length === 0) throw fail.badRequest(message ?? `${key} 必填`);
  return value.trim();
}
