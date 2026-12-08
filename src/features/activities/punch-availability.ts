import type { AppActivityPunchStateDto } from '@/api/generated/app/types';

type Availability = AppActivityPunchStateDto['actionAvailability'];
type AvailabilityView =
  | { kind: 'legacy' }
  | { kind: 'invalid' }
  | { kind: 'open' | 'not_started' | 'closed' | 'unavailable'; value: Availability };

/** 缺字段为旧接口；新字段不一致或过期时不能把旧快照当作当前许可。 */
export function punchAvailability(state: AppActivityPunchStateDto, elapsedMs: number): AvailabilityView {
  const candidate: unknown = state.actionAvailability;
  if (candidate === undefined || candidate === null) return { kind: 'legacy' };
  if (typeof candidate !== 'object') return { kind: 'invalid' };
  const value = candidate as Partial<Availability>;
  if (value.action !== state.nextAllowedAction || !['open', 'not_started', 'closed', 'unavailable'].includes(value.status ?? '')) return { kind: 'invalid' };
  const serverAt = Date.parse(state.serverTime);
  const end = typeof value.closesAt === 'string' ? Date.parse(value.closesAt) : NaN;
  const start = typeof value.opensAt === 'string' ? Date.parse(value.opensAt) : NaN;
  if (!Number.isFinite(serverAt) || !Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(elapsedMs) || elapsedMs < -1000) return { kind: 'invalid' };
  if (value.status === 'open' && (serverAt < start || serverAt > end)) return { kind: 'invalid' };
  if (value.status === 'open' && serverAt + Math.max(0, elapsedMs) > end) return { kind: 'closed', value: value as Availability };
  return { kind: value.status as Availability['status'], value: value as Availability };
}
