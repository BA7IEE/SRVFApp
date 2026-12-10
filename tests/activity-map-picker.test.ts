// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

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
