import { fromDateTimeLocal, toDateTimeLocal } from '@/lib/format';

// 旧稿可能含秒。展示和编辑只省略末尾的零，不把未修改的时刻截到整分。
export function draftTime(iso?: string | null) {
  const value = toDateTimeLocal(iso, 'millisecond');
  if (value.endsWith(':00.000')) return value.slice(0, 16);
  if (value.endsWith('.000')) return value.slice(0, 19);
  return value.replace(/0+$/, '');
}

// datetime-local 可把 .120 简写成 .12。解析前补足三位，保留原来的 120 毫秒。
export function fromDraftTime(value: string) {
  return fromDateTimeLocal(value.replace(/\.\d{1,2}$/, (fraction) => fraction.padEnd(4, '0')));
}

export function deadlineLabel(iso?: string | null) {
  return iso ? draftTime(iso).replace('T', ' ') : '随活动结束';
}

// 是否已过截止由服务端在办理时判断。20030 也可能是其它状态冲突。
export function publicationTimeIssue(code: number) {
  if (code === 20123) return '报名已截止，请核对草稿的报名截止时间。';
  if (code === 20016) return '报名截止时间不能晚于活动结束时间。';
  if (code === 20030) return '当前活动状态不允许发布，请核对活动进度和结束时间。';
  return null;
}
