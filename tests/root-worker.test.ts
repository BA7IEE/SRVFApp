import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const retire = new Function('self', readFileSync('ops/retire-scope.js', 'utf8')) as (self: unknown) => void;
const origin = 'https://app.example.test';

function setup(base: string, path = base + 'sw.js') {
  const listeners = new Map<string, (event: { waitUntil: (promise: Promise<void>) => void }) => void>();
  const calls: string[] = [];
  const worker = {
    location: { origin, href: origin + path },
    addEventListener: listeners.set.bind(listeners),
    skipWaiting: vi.fn(async () => { calls.push('skip'); }),
    clients: { claim: vi.fn(async () => { calls.push('claim'); }) },
    registration: {
      scope: origin + base,
      unregister: vi.fn(async () => { calls.push('unregister'); }),
    },
  };
  retire(worker);
  function dispatch(event: string) {
    const waitUntil = vi.fn<(promise: Promise<void>) => void>();
    listeners.get(event)?.({ waitUntil });
    expect(waitUntil).toHaveBeenCalledOnce();
    return waitUntil.mock.calls[0][0];
  }
  return { worker, calls, dispatch, listeners };
}

describe('入口切换的退役脚本', () => {
  it.each(['/', '/h5/srvfapp/'])('%s 只接管并注销，不拦截网络或刷新客户端', async (base) => {
    const { calls, listeners, dispatch } = setup(base);
    expect([...listeners.keys()]).toEqual(['install', 'activate']);
    await dispatch('install');
    await dispatch('activate');
    expect(calls).toEqual(['skip', 'claim', 'unregister']);
  });

  it('接管失败仍注销原作用域', async () => {
    const { worker, dispatch } = setup('/');
    worker.clients.claim.mockRejectedValueOnce(new Error('blocked'));
    await expect(dispatch('activate')).rejects.toThrow('blocked');
    expect(worker.registration.unregister).toHaveBeenCalledOnce();
  });

  it('挂错路径或作用域时拒绝安装', () => {
    expect(() => setup('/admin/')).toThrow('不匹配');
    expect(() => setup('/h5/srvfapp/', '/sw.js')).toThrow('不匹配');
    expect(() => setup('/', '/h5/srvfapp/sw.js')).toThrow('不匹配');
  });
});
