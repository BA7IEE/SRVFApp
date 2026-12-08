import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const html = readFileSync('ops/wecom-callback.html', 'utf8');
const relay = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
if (!relay) throw new Error('缺少独立回调脚本');
const runRelay = new Function('window', 'URLSearchParams', relay) as (window: unknown, params: typeof URLSearchParams) => void;
const state = 'a'.repeat(64);

function relayFor(search: string, saved: unknown, blocked = false) {
  const replace = vi.fn();
  const replaceState = vi.fn();
  runRelay({
    location: { search, pathname: '/auth/wecom/callback', replace },
    history: { replaceState },
    sessionStorage: { getItem: () => {
      if (blocked) throw new Error('storage blocked');
      return saved === undefined ? null : JSON.stringify(saved);
    } },
  }, URLSearchParams);
  return { replace, replaceState };
}

describe('企业微信回调中转', () => {
  it.each([
    ['?client=srvf-app&code=one&state=' + state + '&next=%2Fold', 'code=one&state=' + state],
    ['?client=srvf-app', ''],
    ['?client=srvf-app&code=one&state=x&state=y', 'code=one&state=x&state=y'],
  ])('routes the fixed App client without reading browser intent (%s)', (query, fragment) => {
    const result = relayFor(query, undefined, true);
    expect(result.replaceState).toHaveBeenCalledWith(null, '', '/auth/wecom/callback');
    expect(result.replace).toHaveBeenCalledWith('/h5/srvfapp/#/wecom-return?' + fragment);
  });

  it.each(['?client=https%3A%2F%2Fexample.org', '?client=srvf-app&client=legacy'])(
    'keeps the legacy fallback for unknown or ambiguous clients (%s)',
    (query) => {
      expect(relayFor(query, undefined).replace).toHaveBeenCalledWith('/h5/#/wecom-return' + query);
    },
  );

  it('仅当前页签 state 一致时进入新端，并先清除地址中的授权参数', () => {
    const result = relayFor(`?code=one&state=${state}`, { intent: 'login', state });
    expect(result.replaceState).toHaveBeenCalledWith(null, '', '/auth/wecom/callback');
    expect(result.replace).toHaveBeenCalledWith(`/h5/srvfapp/#/wecom-return?code=one&state=${state}`);
  });

  it('旧端授权、state 不匹配和重复参数均回原入口', () => {
    for (const search of [`?code=one&state=${state}`, `?code=one&state=${state}&state=${state}`]) {
      const result = relayFor(search, { intent: 'login', state: 'b'.repeat(64) });
      expect(result.replace).toHaveBeenCalledWith('/h5/#/wecom-return' + search);
    }
    expect(relayFor(`?code=one&state=${state}`, undefined).replace)
      .toHaveBeenCalledWith(`/h5/#/wecom-return?code=one&state=${state}`);
  });
});
