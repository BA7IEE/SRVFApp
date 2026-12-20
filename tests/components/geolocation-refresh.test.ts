import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useGeolocation } from '@/lib/hooks';

type Pending = { ok: PositionCallback; fail: PositionErrorCallback; options: PositionOptions };

function device() {
  const pending: Pending[] = [];
  vi.stubGlobal('navigator', {
    geolocation: {
      getCurrentPosition(ok: PositionCallback, fail: PositionErrorCallback, options: PositionOptions) {
        pending.push({ ok, fail, options });
      },
    },
  });
  const { result } = renderHook(useGeolocation);
  async function request() {
    await act(async () => { result.current.request(); });
    return pending.shift()!;
  }
  return { result, request };
}

function point(accuracy: number) {
  return { coords: { latitude: 22.5, longitude: 114, accuracy } } as GeolocationPosition;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('现场重新定位', () => {
  it('请求新位置，保留原精度和超时要求', async () => {
    const { result, request } = device();
    const first = await request();
    await act(async () => first.ok(point(8)));
    const next = await request();
    expect(next.options).toEqual({ enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 });
    await act(async () => next.ok(point(17)));
    expect(result.current.position?.accuracy).toBe(17);
  });

  it('重新定位期间和被拒后都不给现场人员或队员返回上个位置', async () => {
    const { result, request } = device();
    const first = await request();
    await act(async () => first.ok(point(8)));
    expect(result.current.position?.accuracy).toBe(8);
    const next = await request();
    expect(result.current.state).toBe('locating');
    expect(result.current.position).toBeNull();
    await act(async () => next.fail({ code: 1 } as GeolocationPositionError));
    expect(result.current.state).toBe('denied');
    expect(result.current.position).toBeNull();
  });

  it('较早的定位结果或错误晚到时不覆盖最新一轮', async () => {
    const { result, request } = device();
    const old = await request();
    const slow = await request();
    const latest = await request();
    await act(async () => latest.ok(point(17)));
    await act(async () => old.ok(point(8)));
    await act(async () => slow.fail({ code: 3 } as GeolocationPositionError));
    expect(result.current.state).toBe('ready');
    expect(result.current.position?.accuracy).toBe(17);
    expect(result.current.error).toBeNull();
  });
});
