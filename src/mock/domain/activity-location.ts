import { locationError } from '@/lib/activity-defaults';
import { fail } from '../kit';

export function assertPlace(
  online: boolean,
  address: string,
  longitude?: number | null,
  latitude?: number | null,
  required?: boolean | null,
) {
  const point =
    longitude == null && latitude == null ? null : { longitude: longitude ?? NaN, latitude: latitude ?? NaN };
  const message = locationError(online, address, point);
  if (message) throw fail.badRequest(message, 20260);
  if (online && required) throw fail.badRequest('线上活动不能要求定位签到', 20260);
}
