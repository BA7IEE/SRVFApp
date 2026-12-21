type OrganizationOption = {
  organizationId: string;
  membershipType?: string | null;
};

export function resolveOrganization(
  options: readonly OrganizationOption[],
  chosen: string,
  previous = '',
): string {
  if (chosen) return options.some((option) => option.organizationId === chosen) ? chosen : '';
  return (
    options.find((option) => option.membershipType === 'PRIMARY')?.organizationId ??
    options.find((option) => option.organizationId === previous)?.organizationId ??
    options[0]?.organizationId ??
    ''
  );
}

export function lastOrganization(key: string | null): string {
  try {
    return key ? (localStorage.getItem(key) ?? '') : '';
  } catch {
    return '';
  }
}

export function rememberOrganization(key: string | null, organizationId: string) {
  try {
    if (key && organizationId) localStorage.setItem(key, organizationId);
  } catch {
    // 浏览器禁用本地存储时仍可正常创建。
  }
}

export type LocationPoint = { longitude: number; latitude: number };

export function validPoint(point: LocationPoint | null | undefined): point is LocationPoint {
  return (
    !!point &&
    Number.isFinite(point.longitude) &&
    Math.abs(point.longitude) <= 180 &&
    Number.isFinite(point.latitude) &&
    Math.abs(point.latitude) <= 90 &&
    (point.longitude !== 0 || point.latitude !== 0)
  );
}

export function locationError(online: boolean, address: string, point?: LocationPoint | null) {
  if (online && !address.trim()) return '请填写线上参与方式';
  if (online && point) return '请清除线上活动的地图位置';
  if (!online && (!address.trim() || !validPoint(point))) return '请在地图上选点，或选择常用地点';
  if (address.trim().length > 200) return online ? '线上说明最多 200 字' : '地图地址过长，请重新选点';
  return '';
}
