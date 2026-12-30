import type {
  EffectiveComparisonDto as Preview,
  EffectiveOverviewDto as Overview,
  EffectivePreviewDto as Request,
  EffectiveTargetDto as Target,
} from '@/api/client';
import { linked, readSchedule, scheduleChanges, scheduleValues } from './effective-schedule';

const nonblank = (s: unknown) => typeof s === 'string' && !!s.trim();
const coordinate = (value: string) => nonblank(value) && Number.isFinite(Number(value));

function validRow(row: Overview) {
  return !!row &&
    typeof row.startAt === 'string' && typeof row.endAt === 'string' &&
    Date.parse(row.startAt) < Date.parse(row.endAt) &&
    (row.capacity === null || (Number.isSafeInteger(row.capacity) && row.capacity > 0)) &&
    typeof row.location === 'string' && typeof row.locationSupplement === 'string' &&
    ((row.locationLongitude === null && row.locationLatitude === null) ||
      (row.locationLongitude !== null && row.locationLatitude !== null &&
        coordinate(row.locationLongitude) && coordinate(row.locationLatitude)));
}

export function validTarget(t: Target, id: string) {
  return !!t && t.activityId === id && t.statusCode === 'published' &&
    nonblank(t.title) && nonblank(t.organizationId) && nonblank(t.organizationName) &&
    typeof t.isOnline === 'boolean' && validRow(t.overview) &&
    Array.isArray(t.sessions) && t.sessions.length > 0 &&
    t.sessions.every((s) => !!s && nonblank(s.sessionId) && nonblank(s.name) && validRow(readSchedule(t, s.sessionId))) &&
    new Set(t.sessions.map((s) => s.sessionId)).size === t.sessions.length;
}

function sameSubject(t: Target, next: Target) {
  return validTarget(next, t.activityId) && next.organizationId === t.organizationId &&
    next.organizationName === t.organizationName && next.isOnline === t.isOnline && next.title === t.title &&
    next.sessions.length === t.sessions.length &&
    t.sessions.every((a) => next.sessions.some((b) => a.sessionId === b.sessionId && a.name === b.name));
}

// 按服务端时间点、十进制坐标和场次 ID 校对，不能把缺省和清空混作一个值。
function sameRow(a: Overview, b: Overview) {
  return Date.parse(a.startAt) === Date.parse(b.startAt) && Date.parse(a.endAt) === Date.parse(b.endAt) &&
    a.capacity === b.capacity && a.location === b.location && a.locationSupplement === b.locationSupplement &&
    (a.locationLongitude === null) === (b.locationLongitude === null) &&
    Number(a.locationLongitude) === Number(b.locationLongitude) &&
    Number(a.locationLatitude) === Number(b.locationLatitude);
}

export function sameSchedule(t: Target, next: Target) {
  return sameSubject(t, next) && sameRow(t.overview, next.overview) &&
    t.sessions.every(({ sessionId }) => sameRow(readSchedule(t, sessionId), readSchedule(next, sessionId)));
}

function expected(t: Target, { activityChange, change }: Request): Target {
  const point = (value: number | null | undefined, old: string | null) =>
    value === undefined ? old : value === null ? null : String(value);
  const root = t.overview;
  return {
    ...t,
    overview: {
      ...root, ...activityChange,
      locationLongitude: point(activityChange?.locationLongitude, root.locationLongitude),
      locationLatitude: point(activityChange?.locationLatitude, root.locationLatitude),
    },
    sessions: t.sessions.map((s) => s.sessionId === change?.sessionId ? {
      ...s, ...change,
      longitude: point(change.longitude, s.longitude),
      latitude: point(change.latitude, s.latitude),
    } : s),
  };
}

export function describeChange(t: Target, dto: Request, preview: Preview) {
  if (!preview || !nonblank(preview.snapshotHash) || !Number.isSafeInteger(preview.recipientCount) ||
      preview.recipientCount < 0 || !sameSchedule(t, { ...preview, overview: preview.previousOverview, sessions: preview.before }) ||
      !sameSchedule(expected(t, dto), preview)) return null;
  const rows = scheduleChanges(preview);
  if (!rows.length) return null;
  const capacityOnly = rows.every((row) => row.changes.every(({ label }) => label === '名额'));
  const count = preview.recipientCount;
  if (capacityOnly && count !== 0) return null;
  // 只用预览返回的去重人数。集合说明、坐标也属于地点变化。
  const notice = capacityOnly
    ? '只调整名额，不发送时间或地点变更通知'
    : count === 0 ? '目前没有需要通知的报名者'
      : (dto.activityChange ? '整场' : '本场次') + '预计通知 ' + count + ' 名报名者（含待审和候补）';
  return { rows, notice };
}

export function changeValue({ label, before, after }: { label: string; before: string; after: string }) {
  if ((label === '开始' || label === '结束') && before.slice(0, 10) === after.slice(0, 10)) return after.slice(11);
  return after;
}

export function currentChanges(t: Target, preview: Preview, current: Target) {
  if (!sameSubject(t, current)) return null;
  // 当前整场和场次已不相同，就算预览时合并过，也逐项读回。
  const rows = scheduleChanges(preview);
  const session = current.sessions[0];
  if (rows[0]?.together && !linked(current)) {
    rows[0].name = '整场安排';
    rows.push({ id: session.sessionId, name: session.name, changes: rows[0].changes, together: false });
  }
  return rows.map(({ id, name, changes }) => {
    const values = scheduleValues(readSchedule(current, id));
    const parts = changes.map(({ label, before }) => {
      return label + ' ' + changeValue({ label, before, after: values[label] });
    });
    return { id, name, text: parts.join('、') };
  });
}
