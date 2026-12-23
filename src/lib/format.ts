import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.locale('zh-cn');

/** 平台所有业务日期按北京时间口径（账本日、每日封顶等）。 */
export const TZ = 'Asia/Shanghai';

export function bj(input?: string | number | Date | null) {
  return dayjs(input ?? undefined).tz(TZ);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function fmtDate(iso?: string | null): string {
  if (!iso) return '—';
  return bj(iso).format('YYYY-MM-DD');
}

export function fmtDateShort(iso?: string | null): string {
  if (!iso) return '—';
  return bj(iso).format('M月D日');
}

export function fmtTime(iso?: string | null): string {
  if (!iso) return '—';
  return bj(iso).format('HH:mm');
}

export function fmtDateTime(iso?: string | null): string {
  if (!iso) return '—';
  return bj(iso).format('YYYY-MM-DD HH:mm');
}

export function fmtDateTimeShort(iso?: string | null): string {
  if (!iso) return '—';
  return bj(iso).format('M月D日 HH:mm');
}

/** 同一天只显示一次日期：12月6日 14:30–17:00；跨天：12月6日 14:30 – 12月7日 09:00 */
export function fmtRange(start?: string | null, end?: string | null): string {
  if (!start) return '—';
  const s = bj(start);
  if (!end) return s.format('M月D日 HH:mm');
  const e = bj(end);
  if (s.isSame(e, 'day')) return `${s.format('M月D日 HH:mm')}–${e.format('HH:mm')}`;
  return `${s.format('M月D日 HH:mm')} – ${e.format('M月D日 HH:mm')}`;
}

/** 相对时间：3 天后 / 2 小时前 / 刚刚 */
export function fmtRelative(iso?: string | null): string {
  if (!iso) return '—';
  const target = bj(iso);
  const diffMin = target.diff(dayjs(), 'minute');
  const abs = Math.abs(diffMin);
  if (abs < 1) return '刚刚';
  const suffix = diffMin > 0 ? '后' : '前';
  if (abs < 60) return `${abs} 分钟${suffix}`;
  if (abs < 60 * 24) return `${Math.round(abs / 60)} 小时${suffix}`;
  if (abs < 60 * 24 * 30) return `${Math.round(abs / (60 * 24))} 天${suffix}`;
  return target.format('YYYY-MM-DD');
}

export function fmtWeekday(iso?: string | null): string {
  if (!iso) return '';
  return bj(iso).format('dddd');
}

/** 北京日 YYYY-MM-DD */
export function beijingDay(iso?: string | null): string {
  return bj(iso).format('YYYY-MM-DD');
}

export function todayBeijing(): string {
  return bj().format('YYYY-MM-DD');
}

export function daysAgoBeijing(days: number): string {
  return bj().subtract(days, 'day').format('YYYY-MM-DD');
}

/** 12.5 → "12.5"；12.00 → "12"；最多两位小数，去掉多余的 0 */
export function fmtDecimal(value?: string | number | null, maxScale = 2): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return String(value);
  const fixed = n.toFixed(maxScale);
  return fixed.replace(/\.?0+$/, '');
}

/** 秒 → 小时（保留两位，去尾零） */
export function secondsToHours(seconds?: number | string | null): number {
  const n = typeof seconds === 'string' ? Number(seconds) : seconds;
  if (n === null || n === undefined || !Number.isFinite(n)) return 0;
  // 直接换成百分之一小时，避免 3618 秒经过 1.005 的浮点误差被舍成 1.00。
  return Math.round(n / 36) / 100;
}

export function fmtHoursFromSeconds(seconds?: number | string | null): string {
  return fmtDecimal(secondsToHours(seconds), 2);
}

/** 秒 → "2 小时 30 分" */
export function fmtDuration(seconds?: number | string | null): string {
  const n = typeof seconds === 'string' ? Number(seconds) : seconds;
  if (n === null || n === undefined || !Number.isFinite(n) || n <= 0) return '0 分';
  const h = Math.floor(n / 3600);
  const m = Math.round((n % 3600) / 60);
  if (h > 0 && m > 0) return `${h} 小时 ${m} 分`;
  if (h > 0) return `${h} 小时`;
  return `${m} 分`;
}

export function fmtNumber(value?: number | string | null): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return String(value);
  return new Intl.NumberFormat('zh-CN').format(n);
}

export function fmtBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 距离米 → "86 米" / "1.2 公里" */
export function fmtDistance(meters?: string | number | null): string {
  const n = typeof meters === 'string' ? Number(meters) : meters;
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  if (n < 1000) return `${Math.round(n)} 米`;
  return `${(n / 1000).toFixed(1)} 公里`;
}

/** 截断长标识：a1b2c3…9f0e */
export function shortId(value?: string | null, head = 8, tail = 4): string {
  if (!value) return '—';
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** datetime-local 输入值（北京时间） */
export function toDateTimeLocal(iso?: string | null, precision: 'minute' | 'millisecond' = 'minute'): string {
  if (!iso) return '';
  return bj(iso).format(precision === 'millisecond' ? 'YYYY-MM-DDTHH:mm:ss.SSS' : 'YYYY-MM-DDTHH:mm');
}

/** datetime-local 输入值（北京时间）→ ISO */
export function fromDateTimeLocal(value: string): string {
  if (!value) return '';
  return dayjs.tz(value, TZ).toDate().toISOString();
}

export function isPast(iso?: string | null): boolean {
  return !!iso && bj(iso).isBefore(dayjs());
}

export function isFuture(iso?: string | null): boolean {
  return !!iso && bj(iso).isAfter(dayjs());
}
