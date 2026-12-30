import type { AppManagedActivityProjectionDto } from '@/api/generated/app/types';
import { admissionNote, recruitmentNotice, registrationLabel, registrationSummary } from './activity-recruitment';
import type {
  EffectiveComparisonDto,
  EffectivePreviewDto,
  EffectiveTargetDto,
  EffectiveOverviewDto,
} from '@/api/client';

// 首发详情只带部门编号。名称由同一编号的部门选项核对，不用预览值填补上一步缺项。
export function sameInitialPublication(
  activity: AppManagedActivityProjectionDto | EffectiveTargetDto,
  organizationName: string | undefined,
  next: EffectiveTargetDto,
) {
  const activityId = 'id' in activity ? activity.id : activity.activityId;
  return (
    activity.statusCode === 'draft' &&
    next.statusCode === 'draft' &&
    !!activityId && activityId === next.activityId &&
    !!activity.title && activity.title === next.title &&
    !!activity.organizationId && activity.organizationId === next.organizationId &&
    !!organizationName?.trim() && organizationName === next.organizationName &&
    ['internal', 'department', 'invitation'].includes(next.visibilityCode) &&
    activity.visibilityCode === next.visibilityCode &&
    Object.hasOwn(registrationLabel, next.registrationModeCode) &&
    activity.registrationModeCode === next.registrationModeCode &&
    typeof next.isPublicRegistration === 'boolean' && activity.isPublicRegistration === next.isPublicRegistration &&
    typeof next.isOnline === 'boolean' && activity.isOnline === next.isOnline &&
    typeof next.requiresInsurance === 'boolean' && activity.requiresInsurance === next.requiresInsurance
  );
}

export function timeText(iso: string) {
  return new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 16);
}
export function readSchedule(target: EffectiveTargetDto, id: string) {
  if (!id) return target.overview;
  const row = target.sessions.find((s) => s.sessionId === id);
  if (!row) throw Error('场次已变化，请重新打开');
  return {
    startAt: row.startAt,
    endAt: row.endAt,
    capacity: row.capacity,
    location: row.locationText,
    locationSupplement: row.locationSupplement,
    locationLatitude: row.latitude,
    locationLongitude: row.longitude,
  };
}
export function editSchedule(t: EffectiveTargetDto, id: string) {
  const v = readSchedule(t, id);
  return {
    ...v,
    startAt: timeText(v.startAt),
    endAt: timeText(v.endAt),
    capacity: v.capacity?.toString() ?? '',
  };
}
export type ScheduleForm = ReturnType<typeof editSchedule>;
export function linked(t: EffectiveTargetDto) {
  if (t.sessions.length !== 1) return false;
  const row = readSchedule(t, t.sessions[0].sessionId);
  return (Object.keys(row) as (keyof EffectiveOverviewDto)[]).every((k) => row[k] === t.overview[k]);
}
export function requestFor(t: EffectiveTargetDto, id: string, v: ScheduleForm): EffectivePreviewDto {
  if (t.statusCode === 'draft') return { intent: 'publish_now' };
  const base = editSchedule(t, id);
  const patch: NonNullable<EffectivePreviewDto['activityChange']> = {};
  for (const k of ['startAt', 'endAt'] as const)
    if (v[k] !== base[k]) {
      if (!v[k]) throw Error('请填写开始和结束时间');
      patch[k] = new Date(v[k] + (v[k].length === 16 ? ':00' : '') + '+08:00').toISOString();
    }
  if (v.capacity !== base.capacity) {
    if (v.capacity !== '' && !/^[1-9]\d*$/.test(v.capacity)) throw Error('名额请填正整数，留空表示不限');
    patch.capacity = v.capacity === '' ? null : Number(v.capacity);
  }
  if (v.locationSupplement !== base.locationSupplement) patch.locationSupplement = v.locationSupplement;
  if (
    v.location !== base.location ||
    v.locationLongitude !== base.locationLongitude ||
    v.locationLatitude !== base.locationLatitude
  ) {
    if (!v.location.trim()) throw Error('请填写地点或参与方式');
    patch.location = v.location.trim();
    if (!t.isOnline) {
      if (v.locationLatitude == null || v.locationLongitude == null) throw Error('请重新选取地图位置');
      patch.locationLatitude = Number(v.locationLatitude);
      patch.locationLongitude = Number(v.locationLongitude);
    }
  }
  if (!Object.keys(patch).length) throw Error('安排没有变化');
  const { location, locationLatitude, locationLongitude, ...shared } = patch;
  const change = {
    ...shared,
    sessionId: id,
    ...(location === undefined ? {} : { locationText: location }),
    ...(locationLatitude === undefined ? {} : { latitude: locationLatitude }),
    ...(locationLongitude === undefined ? {} : { longitude: locationLongitude }),
  };
  if (!id)
    return {
      intent: 'change_now',
      activityChange: patch,
      ...(linked(t) ? { change: { ...change, sessionId: t.sessions[0].sessionId } } : {}),
    };
  return { intent: 'change_now', change };
}
function summary(v: EffectiveOverviewDto) {
  return [
    timeText(v.startAt).replace('T', ' '),
    timeText(v.endAt).replace('T', ' '),
    [v.location, v.locationSupplement].filter(Boolean).join(' · '),
    v.capacity == null ? '不限' : v.capacity + ' 人',
    v.locationLongitude == null ? '' : [v.locationLongitude, v.locationLatitude].join(', '),
  ];
}
function initialComparison(v: EffectiveComparisonDto, wholeSession?: string) {
  const first = v.sessions[0];
  const root = v.overview;
  const same =
    !!first?.sessionId && first.name === v.title && !!v.title &&
    typeof root.locationSupplement === 'string' && root.capacity !== undefined &&
    root.locationLongitude !== undefined && root.locationLatitude !== undefined && linked(v);
  const differentCoordinates = v.sessions.some(
    (s) => s.longitude !== root.locationLongitude || s.latitude !== root.locationLatitude,
  );
  const rows = [{ id: '', name: '整场安排' }];
  // 已有稿不推断场次来源。即使全部安排相同，也要说明原有场次。
  if (same && first.sessionId !== wholeSession) {
    rows.push({ id: first.sessionId, name: '第 1 场与整场安排相同' });
  } else if (!same) {
    v.sessions.forEach((session, index) => {
      const label = '第 ' + (index + 1) + ' 场';
      const name = session.name === v.title ? label : label + ' · ' + session.name;
      rows.push({ id: session.sessionId, name });
    });
  }
  return rows.map(({ id, name }) => {
    if (same && id) return { name, lines: [] };
    const [start, end, place, capacity, coordinates] = summary(readSchedule(v, id));
    const lines = [
      start + ' – ' + (end.slice(0, 10) === start.slice(0, 10) ? end.slice(11) : end),
      place + ' · ' + capacity,
    ];
    if (differentCoordinates) lines.push(coordinates ? '坐标 ' + coordinates : '未提供坐标');
    return { name, lines };
  });
}

export function comparison(v: EffectiveComparisonDto, wholeSession?: string) {
  if (v.statusCode === 'draft') return initialComparison(v, wholeSession);
  const rows = [{ id: '', name: '整场安排' }, ...v.sessions.map((s) => ({ id: s.sessionId, name: s.name }))];
  return rows.flatMap(({ id, name }) => {
    const old = summary(readSchedule({ ...v, overview: v.previousOverview, sessions: v.before }, id));
    const next = summary(readSchedule(v, id));
    const lines = next.flatMap((value, i) =>
      value !== old[i]
        ? [['开始', '结束', '地点', '名额', '坐标'][i] + '　' + old[i] + ' → ' + value]
        : [],
    );
    return lines.length ? [{ name, lines }] : [];
  });
}
export function audience(t: EffectiveTargetDto, activity: AppManagedActivityProjectionDto) {
  const audience =
    (
      {
        department: '仅承办部门可见 · ' + t.organizationName,
        internal: '队内可见',
        invitation: '仅受邀者',
      } as Record<string, string>
    )[t.visibilityCode] ?? '请核对可见范围';
  const notify = recruitmentNotice(t.visibilityCode, t.isPublicRegistration, t.registrationModeCode);
  const note = admissionNote(activity);
  return [
    audience,
    '招募 · ' + notify,
    registrationSummary(activity),
    ...(note ? [note] : []),
    ...(t.requiresInsurance ? ['参加须有有效保险'] : []),
  ];
}
