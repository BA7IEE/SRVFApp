// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { locationError, resolveOrganization } from '@/lib/activity-defaults';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.replaceChildren();
});

describe('activity map coordinates', () => {
  it('uses the same GCJ-02 to WGS84 projection as the activity API', async () => {
    const { normalizeMapSelection } = await import('@/features/manage/amap-picker');
    expect(normalizeMapSelection({ longitude: 116.4102445, latitude: 39.9164043 })).toEqual({
      longitude: 116.404,
      latitude: 39.915,
    });
    expect(normalizeMapSelection({ longitude: Infinity, latitude: 0 })).toBeNull();
    expect(normalizeMapSelection({ longitude: 144, latitude: -36 })).toBeNull();
  });

  it('does not let a stale reverse-geocode result pair old text with a new pin', async () => {
    vi.stubEnv('VITE_AMAP_WEB_KEY', 'test-only');
    vi.stubEnv('VITE_AMAP_SERVICE_HOST', '/_AMapService');
    const reverseResults: ((status: string, result: { regeocode: { formattedAddress: string } }) => void)[] =
      [];
    const destroy = vi.fn();
    vi.stubGlobal('AMap', {
      Map: class {
        setZoomAndCenter = vi.fn();
        on = vi.fn();
        destroy = destroy;
      },
      Marker: class {
        setMap = vi.fn();
        setPosition = vi.fn();
        on = vi.fn();
      },
      PlaceSearch: class {},
      Geocoder: class {
        getAddress(_point: [number, number], result: (typeof reverseResults)[number]) {
          reverseResults.push(result);
        }
      },
    });
    const node = document.createElement('div');
    document.body.append(node);
    const { openLocationMap } = await import('@/features/manage/amap-picker');
    const update = vi.fn();
    const map = await openLocationMap(node, { longitude: 116.404, latitude: 39.915 }, update);
    map.select({ id: 'new', label: '集合点', address: '', point: [114.055, 22.545] });
    reverseResults[1]('complete', { regeocode: { formattedAddress: '新集合点' } });
    reverseResults[0]('complete', { regeocode: { formattedAddress: '旧集合点' } });
    expect(update).toHaveBeenCalledTimes(3);
    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        address: '新集合点',
        coordinateSystem: 'wgs84',
        source: { longitude: 114.055, latitude: 22.545, coordinateSystem: 'gcj02' },
      }),
    );
    map.destroy();
    expect(destroy).toHaveBeenCalledOnce();
  });
});

describe('发起活动时只使用当前授权范围', () => {
  const a = { organizationId: 'a' };
  const b = { organizationId: 'b' };
  const primary = { ...b, membershipType: 'PRIMARY' };
  it('优先手动选择，再用主组织，无主组织才沿用上次仍可选的组织', () => {
    expect(resolveOrganization([a, primary], 'a', 'b')).toBe('a');
    expect(resolveOrganization([a, primary], '', 'a')).toBe('b');
    expect(resolveOrganization([a, b], '', 'b')).toBe('b');
    expect(resolveOrganization([a], '', 'lost')).toBe('a');
    expect(resolveOrganization([], '', 'b')).toBe('');
  });
  it('手选的组织失去权限后必须重新选择，不自动替换成另一组织提交', () => {
    expect(resolveOrganization([a, primary], 'lost', 'a')).toBe('');
  });
});

it('常用地点也要核对标准地址及成对坐标，线上说明不能夹带坐标', () => {
  const point = { longitude: 114.2, latitude: 22.5 };
  expect(locationError(false, '合成地址', point)).toBe('');
  expect(locationError(false, '   ', point)).toMatch(/地图/);
  expect(locationError(false, '旧地点', null)).toMatch(/地图/);
  for (const invalid of [
    { longitude: 0, latitude: 0 },
    { ...point, longitude: 181 },
    { ...point, latitude: 91 },
    { ...point, latitude: Number.NaN },
  ])
    expect(locationError(false, '旧地点', invalid)).toMatch(/地图/);
  expect(locationError(true, '线上会场', point)).toMatch(/清除/);
  expect(locationError(true, '线上会场', null)).toBe('');
});
