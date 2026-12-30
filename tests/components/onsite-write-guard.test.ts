import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { hasOnsitePendingWrite, matchesEarlyReceiptTarget, isDefinitiveOnsiteRejection, onsiteWriteScope, onsiteWriteStorageKey, readOnsitePendingWrite, releaseOnsiteWrite, reserveOnsiteWrite } from '@/features/manage-people/onsite-write-guard';

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  const queue = new Map<string, Promise<unknown>>();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: (name: string, _options: unknown, callback: () => unknown) => {
      const prior = queue.get(name) ?? Promise.resolve();
      const current = prior.then(callback, callback);
      queue.set(name, current);
      return current;
    },
  } });
  localStorage.clear();
});
afterEach(() => { localStorage.clear(); Reflect.deleteProperty(navigator, 'locks'); vi.unstubAllGlobals(); });

describe('现场写入未确认保护', () => {
  it('回执解锁必须核对原记录类型和摘要，持锁时账号或页面变化则保留', async () => {
    const scope = await onsiteWriteScope('real', 'operator', 'activity', 'session');
    await reserveOnsiteWrite(scope, 'bulk', 'same-key', {});
    const record = readOnsitePendingWrite(scope)!;
    await expect(releaseOnsiteWrite(scope, 'same-key', { kind: 'proxy', payloadDigest: record.payloadDigest, stillCurrent: () => true })).rejects.toThrow();
    await expect(releaseOnsiteWrite(scope, 'same-key', { kind: 'bulk', payloadDigest: '0'.repeat(64), stillCurrent: () => true })).rejects.toThrow();
    expect(await releaseOnsiteWrite(scope, 'same-key', { kind: 'bulk', payloadDigest: record.payloadDigest, stillCurrent: () => false })).toBe(false);
    expect(hasOnsitePendingWrite(scope)).toBe(true);
    expect(await releaseOnsiteWrite(scope, 'same-key', { kind: 'bulk', payloadDigest: record.payloadDigest, stillCurrent: () => true })).toBe(true);
    expect(hasOnsitePendingWrite(scope)).toBe(false);
  });
  it('仅明确可证明未提交的对应接口业务拒绝可释放，其他结果保持待查', () => {
    const path = '/api/app/v1/my/managed-activities/activity/onsite/sessions/session/proxy-punch';
    const error = (code: number, status: number, extra: object = {}) => new ApiError({ code, status, message: 'test', method: 'POST', path, data: { code }, ...extra });
    expect(isDefinitiveOnsiteRejection(error(22090, 400), 'proxy', 'activity', 'session')).toBe(true);
    expect(isDefinitiveOnsiteRejection(error(22089, 409), 'proxy', 'activity', 'session')).toBe(true);
    expect(isDefinitiveOnsiteRejection(error(22088, 409), 'proxy', 'activity', 'session')).toBe(false);
    expect(isDefinitiveOnsiteRejection(error(22090, 400, { path: '/other' }), 'proxy', 'activity', 'session')).toBe(false);
    expect(isDefinitiveOnsiteRejection(error(22090, 400, { data: { code: 123 } }), 'proxy', 'activity', 'session')).toBe(false);
    expect(isDefinitiveOnsiteRejection(error(22090, 500), 'proxy', 'activity', 'session')).toBe(false);
    expect(isDefinitiveOnsiteRejection(error(-1, 0), 'proxy', 'activity', 'session')).toBe(false);
    expect(isDefinitiveOnsiteRejection(error(22090, 400), 'bulk', 'activity', 'session')).toBe(false);
  });
  it('提前离场只保存目标摘要，并验证回执对应原目标后才可安全释放', async () => {
    const scope = await onsiteWriteScope('real', 'operator', 'activity', 'session');
    await reserveOnsiteWrite(scope, 'early', 'synthetic-random-key', { participationIdentityId: 'synthetic-member-id', reason: 'private reason' });
    const record = readOnsitePendingWrite(scope)!;
    expect(JSON.stringify(record)).not.toMatch(/synthetic-member-id|private reason/);
    expect(await matchesEarlyReceiptTarget(record, 'synthetic-member-id')).toBe(true);
    expect(await matchesEarlyReceiptTarget(record, 'another-member-id')).toBe(false);
    await expect(releaseOnsiteWrite(scope, record.operationKey, { kind: 'early', payloadDigest: record.payloadDigest, targetDigest: '0'.repeat(64), stillCurrent: () => true })).rejects.toThrow();
    expect(hasOnsitePendingWrite(scope)).toBe(true);
    expect(await releaseOnsiteWrite(scope, record.operationKey, { kind: 'early', payloadDigest: record.payloadDigest, targetDigest: record.targetDigest, stillCurrent: () => true })).toBe(true);
  });
  it('提前离场只对对应接口明确的写前拒绝解锁，冲突与不确定错误保持待查', () => {
    const path = '/api/app/v1/my/managed-activities/activity/onsite/sessions/session/early-departure-close';
    const error = (code: number, status: number, extra: object = {}) => new ApiError({ code, status, message: 'synthetic', method: 'POST', path, data: { code }, ...extra });
    expect(isDefinitiveOnsiteRejection(error(22095, 400), 'early', 'activity', 'session')).toBe(true);
    expect(isDefinitiveOnsiteRejection(error(22093, 409), 'early', 'activity', 'session')).toBe(true);
    expect(isDefinitiveOnsiteRejection(error(22089, 409), 'early', 'activity', 'session')).toBe(true);
    expect(isDefinitiveOnsiteRejection(error(22088, 409), 'early', 'activity', 'session')).toBe(false);
    expect(isDefinitiveOnsiteRejection(error(22093, 500), 'early', 'activity', 'session')).toBe(false);
    expect(isDefinitiveOnsiteRejection(error(22093, 409, { path: '/other' }), 'early', 'activity', 'session')).toBe(false);
    expect(isDefinitiveOnsiteRejection(error(22093, 409, { data: { code: 100 } }), 'early', 'activity', 'session')).toBe(false);
  });
  it('同账号同场次并发只允许一次，其他账号/场次独立，确定回执后才释放', async () => {
    const one = await onsiteWriteScope('real', 'secret-user', 'activity', 'session');
    const otherUser = await onsiteWriteScope('real', 'another-user', 'activity', 'session');
    const otherSession = await onsiteWriteScope('real', 'secret-user', 'activity', 'other-session');
    const payload = { target: 'member-opaque', reason: 'private reason', location: { latitude: 22.5, longitude: 114.1 } };
    const outcomes = await Promise.all([
      reserveOnsiteWrite(one, 'proxy', 'first-key', payload),
      reserveOnsiteWrite(one, 'proxy', 'second-key', payload),
    ]);
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(hasOnsitePendingWrite(one)).toBe(true);
    expect(hasOnsitePendingWrite(otherUser)).toBe(false);
    expect(hasOnsitePendingWrite(otherSession)).toBe(false);
    const key = onsiteWriteStorageKey(one);
    const stored = localStorage.getItem(key)!;
    expect(key + stored).not.toMatch(/secret-user|activity|session|member-opaque|private reason|22\.5|114\.1/);
    const winningKey = outcomes[0] ? 'first-key' : 'second-key';
    const losingKey = outcomes[0] ? 'second-key' : 'first-key';
    await expect(releaseOnsiteWrite(one, losingKey)).rejects.toThrow();
    expect(hasOnsitePendingWrite(one)).toBe(true);
    await releaseOnsiteWrite(one, winningKey);
    expect(hasOnsitePendingWrite(one)).toBe(false);
    expect(await reserveOnsiteWrite(one, 'proxy', 'third-key', payload)).toBe(true);
  });

  it('存储或同步能力不可用时不允许发送前预留', async () => {
    const scope = await onsiteWriteScope('real', 'operator', 'activity', 'session');
    Reflect.deleteProperty(navigator, 'locks');
    await expect(reserveOnsiteWrite(scope, 'proxy', 'key', {})).rejects.toThrow();
    expect(hasOnsitePendingWrite(scope)).toBe(false);
  });
});

it('旧单未核实只容许不同人的一次签退或更正，两条回执不能串单', async () => {
  const scope = await onsiteWriteScope('real', 'operator', 'activity', 'session');
  await reserveOnsiteWrite(scope, 'early', 'old-key', { participationIdentityId: 'first-member' });
  const raw = localStorage.getItem(onsiteWriteStorageKey(scope));
  const old = readOnsitePendingWrite(scope)!;
  const other = { actionCode: 'check_out', participationIdentityId: 'second-member' };
  expect(await reserveOnsiteWrite(scope, 'bulk', 'bulk', other)).toBe(false);
  expect(await reserveOnsiteWrite(scope, 'proxy', 'old-key', other)).toBe(false);
  expect(await reserveOnsiteWrite(scope, 'proxy', 'arrival', { ...other, actionCode: 'check_in' })).toBe(false);
  expect(await reserveOnsiteWrite(scope, 'proxy', 'same', { ...other, participationIdentityId: 'first-member' })).toBe(false);
  const outcomes = await Promise.all(['one','two'].map((k) => reserveOnsiteWrite(scope, 'proxy', k, other)));
  expect(outcomes.filter(Boolean)).toHaveLength(1);
  const current = readOnsitePendingWrite(scope)!;
  expect(current.kind).toBe('proxy');
  expect(localStorage.getItem(onsiteWriteStorageKey(scope))).toBe(raw);
  expect(JSON.stringify(localStorage)).not.toContain('second-member');
  await expect(releaseOnsiteWrite(scope, old.operationKey, { ...old, stillCurrent: () => true })).rejects.toThrow();
  expect(await releaseOnsiteWrite(scope, current.operationKey, { ...current, stillCurrent: () => false })).toBe(false);
  expect(readOnsitePendingWrite(scope)).toEqual(current);
  expect(await releaseOnsiteWrite(scope, current.operationKey, { ...current, stillCurrent: () => true })).toBe(true);
  expect(readOnsitePendingWrite(scope)).toEqual(old);
  const correction = { actionCode: 'void' as const, targetEventId: 'mistake' };
  expect(await reserveOnsiteWrite(scope, 'correction', 'bad', {}, correction)).toBe(false);
  expect(await reserveOnsiteWrite(scope, 'correction', 'same-person', { participationIdentityId: 'first-member', reason: '新的说明' }, correction)).toBe(false);
  expect(await reserveOnsiteWrite(scope, 'correction', 'other-event', { participationIdentityId: 'first-member' }, { targetEventId: 'another-event', actionCode: 'replace' })).toBe(false);
  expect(await reserveOnsiteWrite(scope, 'correction', 'fix', { participationIdentityId: 'third-member' }, correction)).toBe(true);
  await releaseOnsiteWrite(scope, 'fix');
  expect(readOnsitePendingWrite(scope)).toEqual(old);
  await releaseOnsiteWrite(scope, old.operationKey, { ...old, stillCurrent: () => true });
  expect(hasOnsitePendingWrite(scope)).toBe(false);
});
