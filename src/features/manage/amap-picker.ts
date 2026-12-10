export type MapCoordinateSystem = 'wgs84' | 'gcj02' | 'bd09';

interface NumericCoordinate {
  longitude: number;
  latitude: number;
}

export interface MapLocation extends NumericCoordinate {
  address: string;
  coordinateSystem: 'wgs84';
  source: NumericCoordinate & { coordinateSystem: 'gcj02' };
}

export interface SavedMapLocation {
  longitude?: number | null;
  latitude?: number | null;
  coordinateSystem?: MapCoordinateSystem;
}

interface MapPoint {
  getLng(): number;
  getLat(): number;
}

type Coordinates = [number, number];

interface MapInstance {
  setZoomAndCenter(zoom: number, center: Coordinates): void;
  on(type: 'click', listener: (event: { lnglat: MapPoint }) => void): void;
  destroy(): void;
}

interface MarkerInstance {
  setMap(map: MapInstance | null): void;
  setPosition(point: Coordinates): void;
  getPosition(): MapPoint;
  on(type: 'dragend', listener: () => void): void;
}

interface SearchResult {
  poiList?: { pois: { id: string; name: string; address: string; location?: MapPoint }[] };
}

interface AMapSdk {
  Map: new (container: HTMLElement, options: { zoom: number; viewMode: '2D' }) => MapInstance;
  Marker: new (options: { draggable: boolean }) => MarkerInstance;
  PlaceSearch: new (options: { pageSize: number }) => {
    search(query: string, callback: (status: string, result: SearchResult) => void): void;
  };
  Geocoder: new () => {
    getAddress(
      point: Coordinates,
      callback: (status: string, result: { regeocode?: { formattedAddress: string } }) => void,
    ): void;
  };
}

export interface MapSearchResult {
  id: string;
  label: string;
  address: string;
  point: Coordinates;
}

export interface LocationMap {
  search(query: string): Promise<MapSearchResult[]>;
  select(result: MapSearchResult): void;
  locate(): void;
  destroy(): void;
}

type MapWindow = Window & {
  AMap?: AMapSdk;
  _AMapSecurityConfig?: { serviceHost: string };
  srvfActivityMapReady?: () => void;
};

const sdkWindow = () => window as MapWindow;
const webKey = import.meta.env.VITE_AMAP_WEB_KEY ?? '';
const servicePath = import.meta.env.VITE_AMAP_SERVICE_HOST ?? '';
let pendingSdk: Promise<AMapSdk> | undefined;

export function mapConfigured(): boolean {
  return (
    typeof webKey === 'string' &&
    webKey.trim().length > 0 &&
    typeof servicePath === 'string' &&
    servicePath.startsWith('/') &&
    !servicePath.startsWith('//') &&
    !servicePath.includes('\\')
  );
}

function loadMap(): Promise<AMapSdk> {
  if (!mapConfigured()) return Promise.reject(new Error('地图服务尚未配置'));
  const host = sdkWindow();
  if (host.AMap?.Geocoder && host.AMap.PlaceSearch) return Promise.resolve(host.AMap);
  if (pendingSdk) return pendingSdk;

  pendingSdk = new Promise<AMapSdk>((resolve, reject) => {
    const script = document.createElement('script');
    const timeout = window.setTimeout(failed, 12000);
    function failed() {
      window.clearTimeout(timeout);
      delete host.srvfActivityMapReady;
      script.remove();
      reject(new Error('地图加载失败，请稍后重试'));
    }
    host._AMapSecurityConfig = { serviceHost: new URL(servicePath, window.location.origin).href };
    host.srvfActivityMapReady = () => {
      const sdk = host.AMap;
      if (!sdk?.PlaceSearch || !sdk.Geocoder) {
        failed();
        return;
      }
      window.clearTimeout(timeout);
      delete host.srvfActivityMapReady;
      resolve(sdk);
    };
    const source = new URL('https://webapi.amap.com/maps');
    source.search = new URLSearchParams({
      v: '2.0',
      key: webKey,
      plugin: 'AMap.PlaceSearch,AMap.Geocoder',
      callback: 'srvfActivityMapReady',
    }).toString();
    script.async = true;
    script.src = source.href;
    script.onerror = failed;
    document.head.append(script);
  }).catch((error: unknown) => {
    pendingSdk = undefined;
    throw error;
  });
  return pendingSdk;
}

/** Points from AMap are GCJ-02. Apply the API's existing projection model before writing WGS84. */
export function normalizeMapSelection(point: NumericCoordinate): NumericCoordinate | null {
  if (!isGlobalCoordinate(point) || !isInsideChinaTransformEnvelope(point)) return null;
  const result = gcj02ToWgs84(point);
  return (
    result && {
      longitude: Number(result.longitude.toFixed(7)),
      latitude: Number(result.latitude.toFixed(7)),
    }
  );
}

function mapCenter(saved: SavedMapLocation): NumericCoordinate | null {
  if (saved.longitude == null || saved.latitude == null) return null;
  const point = { longitude: saved.longitude, latitude: saved.latitude };
  if (!isGlobalCoordinate(point)) return null;
  if (saved.coordinateSystem === 'gcj02') return point;
  if (saved.coordinateSystem === 'bd09') return bd09ToGcj02(point);
  return isInsideChinaTransformEnvelope(point) ? wgs84ToGcj02(point) : point;
}

export async function openLocationMap(
  container: HTMLElement,
  saved: SavedMapLocation,
  update: (selection: MapLocation | null, message?: string) => void,
): Promise<LocationMap> {
  const sdk = await loadMap();
  if (!container.isConnected) throw new Error('地图选择窗口已关闭');
  const map = new sdk.Map(container, { zoom: 13, viewMode: '2D' });
  const marker = new sdk.Marker({ draggable: true });
  const search = new sdk.PlaceSearch({ pageSize: 8 });
  const geocoder = new sdk.Geocoder();
  let generation = 0;
  let closed = false;

  function move(point: Coordinates, center: boolean) {
    const request = ++generation;
    marker.setPosition(point);
    marker.setMap(map);
    if (center) map.setZoomAndCenter(17, point);
    update(null, '正在获取图钉地址');
    const source = { longitude: point[0], latitude: point[1] };
    const wgs84 = normalizeMapSelection(source);
    if (!wgs84) {
      update(null, '该点暂不能转换为签到坐标，请另选地点');
      return;
    }
    geocoder.getAddress(point, (status, result) => {
      if (closed || request !== generation) return;
      const address = result?.regeocode?.formattedAddress?.trim();
      if (status !== 'complete' || !address) {
        update(null, '暂未查到图钉地址，请移动图钉或重新搜索');
        return;
      }
      update({
        ...wgs84,
        address,
        coordinateSystem: 'wgs84',
        source: { ...source, coordinateSystem: 'gcj02' },
      });
    });
  }

  function locate() {
    if (!navigator.geolocation) {
      update(null, '定位不可用，请搜索地点或直接在地图上选点');
      return;
    }
    const request = ++generation;
    update(null, '正在定位');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (closed || request !== generation) return;
        const wgs = { longitude: coords.longitude, latitude: coords.latitude };
        const point = isInsideChinaTransformEnvelope(wgs) ? wgs84ToGcj02(wgs) : wgs;
        move([point.longitude, point.latitude], true);
      },
      () => {
        if (closed || request !== generation) return;
        update(null, '定位未成功，请搜索地点或在地图上选点');
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }

  const fromPoint = (point: MapPoint): Coordinates => [point.getLng(), point.getLat()];
  marker.on('dragend', () => move(fromPoint(marker.getPosition()), false));
  map.on('click', ({ lnglat }) => move(fromPoint(lnglat), false));
  const initial = mapCenter(saved);
  if (initial) move([initial.longitude, initial.latitude], true);
  else locate();

  return {
    search(query) {
      return new Promise((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new Error('搜索超时，请稍后重试')), 10000);
        search.search(query, (status, result) => {
          window.clearTimeout(timeout);
          if (status !== 'complete' && status !== 'no_data') {
            reject(new Error('地点搜索失败，请稍后重试'));
            return;
          }
          const results = (result?.poiList?.pois ?? []).flatMap((item) =>
            item.location
              ? [{ id: item.id, label: item.name, address: item.address, point: fromPoint(item.location) }]
              : [],
          );
          resolve(results);
        });
      });
    },
    select(result) {
      move(result.point, true);
    },
    locate,
    destroy() {
      closed = true;
      marker.setMap(null);
      map.destroy();
    },
  };
}

// Shared projection formulas mirror the API activity place coordinate projection.
const CHINA_TRANSFORM_ENVELOPE = {
  minLongitude: 72.004,
  maxLongitude: 137.8347,
  minLatitude: 0.8293,
  maxLatitude: 55.8271,
} as const;

const GLOBAL_MIN_LONGITUDE = -180;
const GLOBAL_MAX_LONGITUDE = 180;
const GLOBAL_MIN_LATITUDE = -90;
const GLOBAL_MAX_LATITUDE = 90;
const PI = Math.PI;
const GCJ_AXIS = 6_378_245;
const GCJ_ECCENTRICITY_SQUARED = 0.006693421622965943;
const BD09_X_PI = (PI * 3000) / 180;
const INVERSE_MAX_ITERATIONS = 30;
const INVERSE_CONVERGENCE_DEGREES = 1e-10;

function isGlobalCoordinate({ longitude, latitude }: NumericCoordinate): boolean {
  return (
    Number.isFinite(longitude) &&
    Number.isFinite(latitude) &&
    longitude >= GLOBAL_MIN_LONGITUDE &&
    longitude <= GLOBAL_MAX_LONGITUDE &&
    latitude >= GLOBAL_MIN_LATITUDE &&
    latitude <= GLOBAL_MAX_LATITUDE
  );
}

function isInsideChinaTransformEnvelope({ longitude, latitude }: NumericCoordinate): boolean {
  return (
    longitude >= CHINA_TRANSFORM_ENVELOPE.minLongitude &&
    longitude <= CHINA_TRANSFORM_ENVELOPE.maxLongitude &&
    latitude >= CHINA_TRANSFORM_ENVELOPE.minLatitude &&
    latitude <= CHINA_TRANSFORM_ENVELOPE.maxLatitude
  );
}

function transformLatitude(longitude: number, latitude: number): number {
  let result =
    -100 +
    2 * longitude +
    3 * latitude +
    0.2 * latitude * latitude +
    0.1 * longitude * latitude +
    0.2 * Math.sqrt(Math.abs(longitude));
  result += ((20 * Math.sin(6 * longitude * PI) + 20 * Math.sin(2 * longitude * PI)) * 2) / 3;
  result += ((20 * Math.sin(latitude * PI) + 40 * Math.sin((latitude / 3) * PI)) * 2) / 3;
  result += ((160 * Math.sin((latitude / 12) * PI) + 320 * Math.sin((latitude * PI) / 30)) * 2) / 3;
  return result;
}

function transformLongitude(longitude: number, latitude: number): number {
  let result =
    300 +
    longitude +
    2 * latitude +
    0.1 * longitude * longitude +
    0.1 * longitude * latitude +
    0.1 * Math.sqrt(Math.abs(longitude));
  result += ((20 * Math.sin(6 * longitude * PI) + 20 * Math.sin(2 * longitude * PI)) * 2) / 3;
  result += ((20 * Math.sin(longitude * PI) + 40 * Math.sin((longitude / 3) * PI)) * 2) / 3;
  result += ((150 * Math.sin((longitude / 12) * PI) + 300 * Math.sin((longitude / 30) * PI)) * 2) / 3;
  return result;
}

/**
 * 标准 WGS84 → GCJ-02 前向模型。它只供逆算的闭环使用，不是 public writer。
 */
function wgs84ToGcj02({ longitude, latitude }: NumericCoordinate): NumericCoordinate {
  let latitudeDelta = transformLatitude(longitude - 105, latitude - 35);
  let longitudeDelta = transformLongitude(longitude - 105, latitude - 35);
  const latitudeRadians = (latitude / 180) * PI;
  const sinLatitude = Math.sin(latitudeRadians);
  const magic = 1 - GCJ_ECCENTRICITY_SQUARED * sinLatitude * sinLatitude;
  const sqrtMagic = Math.sqrt(magic);

  latitudeDelta =
    (latitudeDelta * 180) / (((GCJ_AXIS * (1 - GCJ_ECCENTRICITY_SQUARED)) / (magic * sqrtMagic)) * PI);
  longitudeDelta = (longitudeDelta * 180) / ((GCJ_AXIS / sqrtMagic) * Math.cos(latitudeRadians) * PI);

  return {
    longitude: longitude + longitudeDelta,
    latitude: latitude + latitudeDelta,
  };
}

/**
 * GCJ-02 → WGS84 使用固定上限的误差迭代。超过上限或落到无效全球范围即 fail-closed；
 * 不会把原始 GCJ 坐标伪装成 WGS84 返回。
 */
function gcj02ToWgs84(source: NumericCoordinate): NumericCoordinate | null {
  let estimate = source;

  for (let iteration = 0; iteration < INVERSE_MAX_ITERATIONS; iteration += 1) {
    const forward = wgs84ToGcj02(estimate);
    const longitudeError = forward.longitude - source.longitude;
    const latitudeError = forward.latitude - source.latitude;

    if (
      Math.abs(longitudeError) <= INVERSE_CONVERGENCE_DEGREES &&
      Math.abs(latitudeError) <= INVERSE_CONVERGENCE_DEGREES
    ) {
      return estimate;
    }

    estimate = {
      longitude: estimate.longitude - longitudeError,
      latitude: estimate.latitude - latitudeError,
    };
    if (!isGlobalCoordinate(estimate)) return null;
  }

  return null;
}

function bd09ToGcj02({ longitude, latitude }: NumericCoordinate): NumericCoordinate {
  const shiftedLongitude = longitude - 0.0065;
  const shiftedLatitude = latitude - 0.006;
  const distance =
    Math.sqrt(shiftedLongitude * shiftedLongitude + shiftedLatitude * shiftedLatitude) -
    0.00002 * Math.sin(shiftedLatitude * BD09_X_PI);
  const angle =
    Math.atan2(shiftedLatitude, shiftedLongitude) - 0.000003 * Math.cos(shiftedLongitude * BD09_X_PI);
  return {
    longitude: distance * Math.cos(angle),
    latitude: distance * Math.sin(angle),
  };
}
