import type {
  AppActivityDetailSessionDto,
  AppActivityRegistrationPreferenceCommandDto,
} from '@/api/generated/app/types';
import { fmtRange } from '@/lib/format';
import { asNumber, asText } from '@/lib/nullable';
import { ATTENDANCE_ROLE, GENDER_REQUIREMENT, labelOf } from '@/lib/labels';
import { Card, Checkbox, Field, Tag } from '@/ui';
import { QualificationNotice } from './QualificationNotice';
import { remainingLabel } from './SessionList';

/** 场次 → 已选岗位 id（按选择顺序）。 */
export type PreferenceValue = Record<string, string[]>;

export function buildPreferences(
  sessions: AppActivityDetailSessionDto[],
  value: PreferenceValue,
): AppActivityRegistrationPreferenceCommandDto[] {
  return sessions
    .filter((session) => value[session.id] !== undefined)
    .map((session) => ({ sessionId: session.id, positionIds: value[session.id] ?? [] }));
}

/** 志愿校验：有岗位的场次必须选岗位；整场活动至少选一个场次。 */
export function validatePreferences(
  sessions: AppActivityDetailSessionDto[],
  value: PreferenceValue,
): string | null {
  const picked = sessions.filter((session) => value[session.id] !== undefined);
  if (picked.length === 0) return '请至少选择一个场次';
  for (const session of picked) {
    if (session.qualification.resultCode === 'fail') {
      return `不符合「${session.name}」的报名条件，请取消选择`;
    }
    const selected = value[session.id] ?? [];
    const failed = session.positions.find(
      (position) => selected.includes(position.id) && position.qualification.resultCode === 'fail',
    );
    if (failed) return `不符合「${session.name}」中「${failed.name}」的报名条件，请取消选择`;
    if (session.positions.length > 0 && selected.length === 0) {
      return `请为「${session.name}」选择岗位`;
    }
  }
  return null;
}

/** 场次与岗位志愿：同一场次只出现一次，岗位只属于它所在的场次。 */
export function PreferencePicker({
  sessions,
  value,
  onChange,
  error,
}: {
  sessions: AppActivityDetailSessionDto[];
  value: PreferenceValue;
  onChange: (next: PreferenceValue) => void;
  error?: string | null;
}) {
  const toggleSession = (session: AppActivityDetailSessionDto, checked: boolean) => {
    if (checked && session.qualification.resultCode === 'fail') return;
    const next = { ...value };
    if (checked) next[session.id] = [];
    else delete next[session.id];
    onChange(next);
  };

  const togglePosition = (sessionId: string, positionId: string, checked: boolean) => {
    const current = value[sessionId] ?? [];
    onChange({
      ...value,
      [sessionId]: checked ? [...current, positionId] : current.filter((item) => item !== positionId),
    });
  };

  return (
    <Field error={error ?? undefined}>
      <div className="space-y-3">
        {sessions.some((session) => session.positions.length > 1 && value[session.id] !== undefined) && (
          <p className="rounded-control bg-brand-tint/60 px-3 py-2 text-xs text-navy">
            同一场次按勾选顺序记录志愿；取消后重新勾选会排到最后。
          </p>
        )}
        {sessions.map((session) => {
          const joined = value[session.id] !== undefined;
          const sessionBlocked = session.qualification.resultCode === 'fail';
          const selectedPositions = value[session.id] ?? [];
          return (
            <Card
              key={session.id}
              className={joined ? 'border-brand/45 ring-2 ring-brand/12' : undefined}
            >
              <Checkbox
                checked={joined}
                disabled={sessionBlocked && !joined}
                onChange={(checked) => toggleSession(session, checked)}
                label={session.name}
                description={`${fmtRange(session.startAt, session.endAt)} · ${session.locationText || '地点待定'}${session.locationText && session.locationSupplement ? ` · 集合点 ${session.locationSupplement}` : ''}`}
              />
              <QualificationNotice qualification={session.qualification} compact className="mt-2.5" />
              {joined && session.positions.length > 0 && (
                <div className="mt-3 space-y-2 border-t border-hairline pt-3">
                  {session.positions.map((position) => {
                    const blocked = sessionBlocked || position.qualification.resultCode === 'fail';
                    const gender = asText(position.genderRequirementCode);
                    const preferenceIndex = selectedPositions.indexOf(position.id);
                    const isPicked = preferenceIndex >= 0;
                    return (
                      <div
                        key={position.id}
                        className={`rounded-[12px] p-3 transition-colors ${
                          isPicked ? 'bg-brand-tint/55 ring-1 ring-brand/25' : 'bg-surface-2/75 ring-1 ring-hairline'
                        }`}
                      >
                        <Checkbox
                          checked={isPicked}
                          disabled={blocked && !isPicked}
                          onChange={(checked) => {
                            if (!checked || !blocked) togglePosition(session.id, position.id, checked);
                          }}
                          label={
                            <span className="inline-flex flex-wrap items-center gap-1.5">
                              <span>{position.name}</span>
                              {session.positions.length > 1 && isPicked && (
                                <span className="inline-flex h-5 items-center rounded-full bg-brand px-2 text-[11px] font-semibold text-white">
                                  第 {preferenceIndex + 1} 志愿
                                </span>
                              )}
                            </span>
                          }
                          description={remainingLabel(
                            asNumber(position.capacity),
                            asNumber(position.remainingCapacity),
                          )}
                        />
                        <div className="mt-1.5 flex flex-wrap gap-1.5 pl-8">
                          <Tag>{labelOf(ATTENDANCE_ROLE, position.attendanceRoleCode)}</Tag>
                          {gender && gender !== 'any' && <Tag>{labelOf(GENDER_REQUIREMENT, gender)}</Tag>}
                        </div>
                        <QualificationNotice
                          qualification={position.qualification}
                          compact
                          className="mt-2"
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>
          );
        })}
      </div>
    </Field>
  );
}
