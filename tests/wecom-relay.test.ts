import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const html = readFileSync('ops/wecom-callback.html', 'utf8');
const relay = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
if (!relay) throw new Error('缺少独立回调脚本');
const runRelay = new Function('window', 'URLSearchParams', relay) as (window: unknown, params: typeof URLSearchParams) => void;
const state = 'a'.repeat(64);

function relayFor(search: string, saved: unknown, blocked = false, historyBlocked = false) {
  const status = { textContent: '' };
  const replace = vi.fn();
  const replaceState = vi.fn(() => {
    if (historyBlocked) throw new Error('history blocked');
  });
  runRelay({
    location: { search, pathname: '/auth/wecom/callback', replace },
    history: { replaceState },
    document: { getElementById: (id: string) => id === 'relay-status' ? status : null },
    sessionStorage: { getItem: () => {
      if (blocked) throw new Error('storage blocked');
      return saved === undefined ? null : JSON.stringify(saved);
    } },
  }, URLSearchParams);
  return { replace, replaceState, status };
}

describe('企业微信回调中转', () => {
  it.each([
    ['?client=srvf-app&code=one&state=' + state + '&next=%2Fold', 'code=one&state=' + state],
    ['?client=srvf-app', ''],
    ['?client=srvf-app&code=one&state=x&state=y', ''],
    ['?client=srvf-app&code=one&code=two&state=' + state, ''],
    ['?client=srvf-app&error=cancel&state=' + state, ''],
    ['?client=srvf-app&code=' + 'x'.repeat(513) + '&state=' + state, ''],
  ])('routes the fixed App client without reading browser intent (%s)', (query, fragment) => {
    const result = relayFor(query, undefined, true);
    expect(result.replaceState).toHaveBeenCalledWith(null, '', '/auth/wecom/callback');
    expect(result.replace).toHaveBeenCalledWith('/#/wecom-return?' + fragment);
  });

  it.each(['?client=https%3A%2F%2Fexample.org', '?client=srvf-app&client=legacy'])(
    'drops parameters for unknown or ambiguous clients (%s)',
    (query) => {
      expect(relayFor(query, undefined).replace).toHaveBeenCalledWith('/#/wecom-return?');
    },
  );

  it('历史持续不可写时先无参重进桥页，再显示静态提示，不循环或引导到路由', () => {
    const query = '?client=srvf-app&code=one&state=' + state;
    const first = relayFor(query, { intent: 'login', state }, false, true);
    expect(first.replace).toHaveBeenCalledExactlyOnceWith('/auth/wecom/callback');
    const retry = relayFor('', undefined, true, true);
    expect(retry.replace).not.toHaveBeenCalled();
    expect(retry.status.textContent).toContain('重新发起授权或扫码');
    expect(retry.status.textContent).not.toContain(state);
  });

  it('明确拒绝授权时不转交混入的票据', () => {
    const query = '?client=srvf-app&code=one&state=' + state + '&error=access_denied';
    expect(relayFor(query, { intent: 'login', state }).replace).toHaveBeenCalledWith('/#/wecom-return?');
  });

  it('非法或重复 client 不能借用同页的旧授权意图', () => {
    for (const query of ['client=unknown', 'client=srvf-app&client=srvf-app']) {
      const result = relayFor('?' + query + '&code=one&state=' + state, { intent: 'login', state });
      expect(result.replace).toHaveBeenCalledWith('/#/wecom-return?');
    }
  });

  it.each(['login', 'bind', 'bind-self'])('无客户端标记的 %s 只转交必要参数', (intent) => {
    const result = relayFor('?next=https%3A%2F%2Finvalid.test&code=one&state=' + state, { intent, state });
    expect(result.replace).toHaveBeenCalledWith('/#/wecom-return?code=one&state=' + state);
  });

  it('仅当前页签 state 一致时进入新端，并先清除地址中的授权参数', () => {
    const result = relayFor(`?code=one&state=${state}`, { intent: 'login', state });
    expect(result.replaceState).toHaveBeenCalledWith(null, '', '/auth/wecom/callback');
    expect(result.replace).toHaveBeenCalledWith(`/#/wecom-return?code=one&state=${state}`);
  });

  it('缺少原窗口、state 不匹配和重复参数均提示重新发起', () => {
    for (const search of [`?code=one&state=${state}`, `?code=one&state=${state}&state=${state}`]) {
      const result = relayFor(search, { intent: 'login', state: 'b'.repeat(64) });
      expect(result.replace).toHaveBeenCalledWith('/#/wecom-return?');
    }
    expect(relayFor(`?code=one&state=${state}`, undefined).replace)
      .toHaveBeenCalledWith('/#/wecom-return?');
  });
});
