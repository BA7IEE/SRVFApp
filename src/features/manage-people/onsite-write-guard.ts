/**
 * Prevent a second onsite write while a previous receipt is unknown, including
 * reloads and other tabs on the same browser. No member identity, location,
 * reason or request body is stored. Correction lookup needs the opaque event ID.
 */
import { isApiError } from '@/api/errors';

const PREFIX = 'srvf.onsite.pending.v1.';
export const ONSITE_WRITE_CHANGED = 'srvf:onsite-write-changed';

export interface OnsitePendingWrite {
  version: 1;
  kind: 'proxy' | 'bulk' | 'early' | 'correction' | 'import';
  operationKey: string;
  payloadDigest: string;
  targetDigest?: string;
  correction?: { targetEventId: string; actionCode: 'void' | 'replace' };
  importPreviewId?: string;
}

/**
 * Only explicit server business rejections proved to occur before commit (or
 * roll back the surrounding transaction) are safe to release. A gateway error,
 * idempotency conflict, unknown envelope, timeout or 5xx is still uncertain.
 */
export function isDefinitiveOnsiteRejection(
  error: unknown,
  kind: Exclude<OnsitePendingWrite['kind'], 'correction' | 'import'>,
  activityId: string,
  sessionId: string,
): boolean {
  if (!isApiError(error) || error.method !== 'POST' || !error.data || typeof error.data !== 'object') return false;
  const body = error.data as { code?: unknown };
  if (body.code !== error.code) return false;
  const suffix = kind === 'proxy' ? 'proxy-punch' : kind === 'early' ? 'early-departure-close' : 'bulk-punch-jobs';
  if (error.path !== `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${sessionId}/${suffix}`) return false;
  // Proxy: all checks run before event creation in the same transaction.
  // Bulk: validation and selection failures occur before commit or roll back the job.
  const safe = kind === 'early'
    ? new Map([[40000, 400], [22076, 400], [22095, 400], [22089, 409], [22093, 409], [30100, 403]])
    : kind === 'proxy'
    ? new Map([[40000, 400], [22076, 400], [22090, 400], [22091, 400], [22089, 409], [22092, 409], [22093, 409], [22094, 409], [30100, 403]])
    : new Map([[40000, 400], [22076, 400], [30100, 403]]);
  return safe.get(error.code) === error.status;
}

async function digest(value: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('当前环境无法安全核验操作，请更换浏览器。');
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function onsiteWriteScope(source: string, accountId: string, activityId: string, sessionId: string): Promise<string> {
  if (!accountId || !activityId || !sessionId) throw new Error('当前账号或场次未确认，暂不能操作。');
  return digest(JSON.stringify(['onsite-v1', location.origin, source, accountId, activityId, sessionId]));
}

// 旧清零请求可能永久没有回执。原键不动，另一位队员的单笔操作用独立槽，
// 仍由同一场次的 Web Lock 串行，先核新单，再回到旧单。
function independentKey(scope: string) {
  return PREFIX + scope + '.independent';
}

export function onsiteStorageChanged(scope: string, key: string | null): boolean {
  return key === null || key === onsiteWriteStorageKey(scope) || key === independentKey(scope);
}

export function hasOnsitePendingWrite(scope: string): boolean {
  return localStorage.getItem(PREFIX + scope) !== null || localStorage.getItem(independentKey(scope)) !== null;
}

/** Read only the stored opaque operation key, failing closed on damaged records. */
export function readOnsitePendingWrite(scope: string): OnsitePendingWrite | null {
  const independent = localStorage.getItem(independentKey(scope));
  const raw = independent ?? localStorage.getItem(PREFIX + scope);
  if (raw === null) return null;
  let record: Partial<OnsitePendingWrite>;
  try { record = JSON.parse(raw) as Partial<OnsitePendingWrite>; } catch { throw new Error('待确认操作信息异常。'); }
  if (!record || (independent !== null && record.kind !== 'proxy' && record.kind !== 'correction') || record.version !== 1 || !['proxy', 'bulk', 'early', 'correction', 'import'].includes(record.kind ?? '') ||
      typeof record.operationKey !== 'string' || !record.operationKey || record.operationKey.length > 128 ||
      typeof record.payloadDigest !== 'string' || !/^[0-9a-f]{64}$/.test(record.payloadDigest) ||
      (record.kind === 'early' && (typeof record.targetDigest !== 'string' || !/^[0-9a-f]{64}$/.test(record.targetDigest))) ||
      (record.kind === 'correction' && !validCorrection(record.correction)) ||
      (record.kind === 'import' && !validImportPreviewId(record.importPreviewId))) {
    throw new Error('待确认操作信息异常。');
  }
  return record as OnsitePendingWrite;
}

function validCorrection(value: OnsitePendingWrite['correction']): boolean {
  return !!value && typeof value.targetEventId === 'string' && !!value.targetEventId &&
    (value.actionCode === 'void' || value.actionCode === 'replace');
}

function validImportPreviewId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
}

export async function withOnsiteWriteLock<T>(scope: string, run: () => T): Promise<T> {
  if (!navigator.locks) throw new Error('当前浏览器不支持安全的操作同步，请更换浏览器。');
  return navigator.locks.request(`srvf:onsite:write:${scope}`, { mode: 'exclusive' }, run);
}

export async function reserveOnsiteWrite(
  scope: string,
  kind: OnsitePendingWrite['kind'],
  operationKey: string,
  payload: unknown,
  correction?: OnsitePendingWrite['correction'],
  importPreviewId?: string,
): Promise<boolean> {
  if (kind === 'import' && !validImportPreviewId(importPreviewId)) throw new Error('待确认导入预览无效。');
  if (kind === 'correction' && !validCorrection(correction)) throw new Error('待更正事件未确认。');
  if (typeof crypto.randomUUID !== 'function') throw new Error('当前浏览器无法安全生成操作标识。');
  const salt = crypto.randomUUID();
  const payloadDigest = await digest(JSON.stringify([salt, kind, payload]));
  const targetId = kind === 'early' && typeof payload === 'object' && payload !== null && 'participationIdentityId' in payload ? payload.participationIdentityId : undefined;
  if (kind === 'early' && (typeof targetId !== 'string' || !targetId)) throw new Error('待处理队员未确认。');
  const targetDigest = kind === 'early' ? await digest(JSON.stringify(['early-target-v1', operationKey, targetId])) : undefined;
  return withOnsiteWriteLock(scope, async () => {
    const pending = readOnsitePendingWrite(scope);
    if (pending) {
      if (pending.kind !== 'early' || pending.operationKey === operationKey ||
          typeof payload !== 'object' || !payload || !('participationIdentityId' in payload) ||
          typeof payload.participationIdentityId !== 'string' || !payload.participationIdentityId.trim()) return false;
      const checkout = kind === 'proxy' && 'actionCode' in payload && payload.actionCode === 'check_out';
      if (!checkout && kind !== 'correction') return false;
      if (await matchesEarlyReceiptTarget(pending, payload.participationIdentityId)) return false;
    }
    const storageKey = pending ? independentKey(scope) : onsiteWriteStorageKey(scope);
    // Discard the random salt. A stored digest cannot be checked against guesses
    // of low-entropy coordinates or reasons; it is only a non-reversible marker.
    const record: OnsitePendingWrite = { version: 1, kind, operationKey, payloadDigest, ...(targetDigest ? { targetDigest } : {}) };
    if (kind === 'correction') record.correction = correction;
    if (kind === 'import') record.importPreviewId = importPreviewId;
    const serialized = JSON.stringify(record);
    localStorage.setItem(storageKey, serialized);
    if (localStorage.getItem(storageKey) !== serialized) throw new Error('无法保存操作状态，未发起提交。');
    window.dispatchEvent(new Event(ONSITE_WRITE_CHANGED));
    return true;
  });
}

export async function releaseOnsiteWrite(
  scope: string,
  operationKey: string,
  expected?: Pick<OnsitePendingWrite, 'kind' | 'payloadDigest' | 'targetDigest' | 'correction' | 'importPreviewId'> & { stillCurrent: () => boolean },
): Promise<boolean> {
  return withOnsiteWriteLock(scope, () => {
    const record = readOnsitePendingWrite(scope);
    if (!record || record.operationKey !== operationKey) throw new Error('待确认操作已变化。');
    const storageKey = localStorage.getItem(independentKey(scope)) === null ? onsiteWriteStorageKey(scope) : independentKey(scope);
    if (expected && (record.kind !== expected.kind || record.payloadDigest !== expected.payloadDigest || (expected.kind === 'early' && record.targetDigest !== expected.targetDigest))) throw new Error('待确认操作已变化。');
    if (expected?.kind === 'correction' && (record.correction?.targetEventId !== expected.correction?.targetEventId || record.correction?.actionCode !== expected.correction?.actionCode)) throw new Error('待确认事件已变化。');
    if (expected?.kind === 'import' && record.importPreviewId !== expected.importPreviewId) throw new Error('待确认导入预览已变化。');
    if (expected && !expected.stillCurrent()) return false;
    localStorage.removeItem(storageKey);
    if (localStorage.getItem(storageKey) !== null) throw new Error('无法更新操作状态。');
    window.dispatchEvent(new Event(ONSITE_WRITE_CHANGED));
    return true;
  });
}

export function onsiteWriteStorageKey(scope: string): string {
  return PREFIX + scope;
}

/** 对只读回执中的目标进行单向核对；不在浏览器存储人员 ID。 */
export async function matchesEarlyReceiptTarget(record: OnsitePendingWrite, identityId: string): Promise<boolean> {
  if (record.kind !== 'early' || !record.targetDigest || !identityId) return false;
  return await digest(JSON.stringify(['early-target-v1', record.operationKey, identityId])) === record.targetDigest;
}
