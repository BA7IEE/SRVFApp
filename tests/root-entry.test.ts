import { afterEach, describe, expect, it, vi } from 'vitest';
import { restoreEncodedScanHash } from '@/app/scan-hash-compat';
import { normalizeScannedLink, shortScanUrl } from '@/features/activities/direct-scan';
import { captureWecomReturn, takeWecomReturn } from '@/features/auth/wecom-flow';

const marker = 'v2.cmx1234567890123456789012.abcdef.' + 'A'.repeat(22);

afterEach(() => {
  vi.unstubAllEnvs();
  history.replaceState(null, '', '/');
  sessionStorage.removeItem('srvf.app.wecom.intent');
  takeWecomReturn();
});

describe('根路径的扫码与企微回跳', () => {
  it.each(['#', '%23', '%2523'])('根路径重建扫码地址，分隔符 %s', (separator) => {
    vi.stubEnv('BASE_URL', '/');
    vi.stubEnv('VITE_HASH_ROUTER', 'true');
    history.replaceState(null, '', '/#/attendance/scan' + separator + marker);
    restoreEncodedScanHash('/');
    expect(location.hash).toBe('#/attendance/scan#' + marker);
    const fragment = location.hash.slice('#/attendance/scan'.length);
    expect(shortScanUrl(fragment, 'https://attendance.example.test'))
      .toBe('https://attendance.example.test/#/attendance/scan#' + marker);
  });

  it.each([
    ['#/activities/123/register?from=share', '#/activities/123/register?from=share'],
    ['#/attendance/scan%2523' + marker, '#/attendance/scan#' + marker],
  ])('直接打开根 index.html 时保留业务路径和扫码片段 %s', (original, restored) => {
    for (const path of ['/index', '/index.html']) {
      history.replaceState({ keep: 1 }, '', path + '?from=chat' + original);
      restoreEncodedScanHash('/');
      expect(location.pathname + location.search + location.hash).toBe('/' + restored);
      expect(history.state).toEqual({ keep: 1 });
    }
  });

  it.each(['login', 'bind', 'bind-self'])('授权意图 %s 匹配时清理地址并只消费一次', (intent) => {
    vi.stubEnv('BASE_URL', '/');
    vi.stubEnv('VITE_HASH_ROUTER', 'true');
    sessionStorage.setItem('srvf.app.wecom.intent', JSON.stringify({ intent, state: 'synthetic' }));
    history.replaceState(null, '', '/#/wecom-return?code=example&state=synthetic');
    captureWecomReturn();
    expect(location.pathname + location.search + location.hash).toBe('/#/auth/wecom/callback');
    expect(takeWecomReturn()).toMatchObject({ intent, code: 'example', state: 'synthetic' });
    expect(takeWecomReturn()).toBeUndefined();
    expect(sessionStorage.getItem('srvf.app.wecom.intent')).toBeNull();
  });
});

describe('应用内相机与选图的 URL 兼容', () => {
  const origin = 'https://attendance.example.test';
  const root = origin + '/#/attendance/scan';
  const old = origin + '/h5/srvfapp/#/attendance/scan';

  it.each(['#', '%23', '%2523'])('只转换已知入口和分隔符 %s，保留签名原文', separator => {
    vi.stubEnv('BASE_URL', '/');
    vi.stubEnv('VITE_HASH_ROUTER', 'true');
    for (const prefix of [root, old]) {
      expect(normalizeScannedLink(prefix + separator + marker, origin)).toBe(root + '#' + marker);
    }
  });

  it('其他来源、路径、非规范引用和普通凭证不转换，交回原校验', () => {
    vi.stubEnv('BASE_URL', '/');
    vi.stubEnv('VITE_HASH_ROUTER', 'true');
    const valid = old + '#' + marker;
    for (const raw of [
      valid.replace('https:', 'http:'), valid.replace('.test/', '.test:8443/'),
      valid.replace('.test/', '.test.example/'), valid.replace('.test/', '.test@other.test/'),
      valid.replace('srvfapp/', 'other/'), valid.replace('srvfapp/', 'srvfapp/?source=x'),
      valid + '?x=1', valid + '#extra', old + '%252523' + marker, marker, 'legacy-credential',
    ]) expect(normalizeScannedLink(raw, origin)).toBe(raw);
    vi.stubEnv('BASE_URL', '/h5/srvfapp/');
    expect(normalizeScannedLink(valid, origin)).toBe(valid);
    vi.stubEnv('BASE_URL', '/');
    vi.stubEnv('VITE_HASH_ROUTER', 'false');
    expect(normalizeScannedLink(valid, origin)).toBe(valid);
  });
});
