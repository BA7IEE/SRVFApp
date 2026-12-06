import { getSettings } from '@/api/settings';

export type PunchAction = 'check_in' | 'check_out';

/**
 * 演示扫码：仅当数据源是内置 Mock 时，从演示库取该场次当前动作的可用二维码 token。
 * 真实模式直接返回 null，绝不读演示库。
 */
export async function readDemoQrToken(
  activityId: string,
  sessionId: string,
  action: PunchAction,
): Promise<string | null> {
  if (getSettings().source !== 'mock') return null;
  const { getDb } = await import('@/mock/engine');
  const now = Date.now();
  const credential = getDb().qrCredentials.find(
    (item) =>
      item.activityId === activityId &&
      item.sessionId === sessionId &&
      item.actionCode === action &&
      item.statusCode === 'active' &&
      Date.parse(item.validFrom) <= now &&
      Date.parse(item.validUntil) >= now,
  );
  return credential?.token ?? null;
}

/** 演示定位：仅 Mock 模式可用，取演示签到点坐标。 */
export async function readDemoPosition(): Promise<{
  longitude: number;
  latitude: number;
  accuracy: number;
} | null> {
  if (getSettings().source !== 'mock') return null;
  const { DEMO_VENUE } = await import('@/mock/domain/punch');
  return { longitude: DEMO_VENUE.longitude, latitude: DEMO_VENUE.latitude, accuracy: 12 };
}
