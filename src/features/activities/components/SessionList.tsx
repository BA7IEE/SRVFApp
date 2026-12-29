import { Clock, MapPin, Users } from 'lucide-react';
import type { AppActivityDetailSessionDto, AppActivityQualificationDto } from '@/api/generated/app/types';
import { fmtRange } from '@/lib/format';
import { asNumber, asText } from '@/lib/nullable';
import { ATTENDANCE_ROLE, GENDER_REQUIREMENT, labelOf } from '@/lib/labels';
import { Card, Tag } from '@/ui';
import { QualificationNotice } from './QualificationNotice';

/** 已读到余量才显示剩余或满员。 */
export function remainingLabel(capacity: number | null, remaining: number | null): string {
  if (capacity === null) return '不限名额';
  if (remaining === null) return `上限 ${capacity} 人`;
  return remaining > 0 ? `余 ${remaining} / ${capacity} 人` : `已满 ${capacity} 人`;
}

/** 场次与岗位的只读清单：时间、地点、岗位余量、资格提示。 */
export function SessionList({
  sessions,
  shown,
}: {
  sessions: AppActivityDetailSessionDto[];
  shown?: AppActivityQualificationDto;
}) {
  return (
    <div className="space-y-3">
      {sessions.map((session) => {
        const capacity = asNumber(session.capacity);
        return (
          <Card key={session.id}>
            <div className="flex items-start justify-between gap-2">
              <h4 className="text-base font-semibold text-ink">{session.name}</h4>
              <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                {capacity !== null && <Tag>场次名额 {capacity} 人</Tag>}
                <Tag>{session.locationRequired ? '需定位签到' : '无需定位'}</Tag>
              </div>
            </div>
            <div className="mt-2 space-y-1 text-sm text-ink-2">
              <p className="flex items-center gap-1.5 tabular">
                <Clock aria-hidden size={14} className="shrink-0 text-ink-3" />
                <span>{fmtRange(session.startAt, session.endAt)}</span>
              </p>
              <p className="flex items-start gap-1.5">
                <MapPin aria-hidden size={14} className="mt-0.5 shrink-0 text-ink-3" />
                <span className="wrap-anywhere">{session.locationText || '地点待定'}</span>
              </p>
            </div>
            {session.locationText && session.locationSupplement && (
              <p className="mt-2 rounded-control bg-surface-2 px-3 py-1.5 text-sm wrap-anywhere text-ink-2">
                具体集合点：{session.locationSupplement}
              </p>
            )}
            <QualificationNotice
              qualification={session.qualification}
              inherited={shown}
              compact
              className="mt-2.5"
            />

            {session.positions.length > 0 && (
              <ul className="mt-3 space-y-2 border-t border-hairline pt-3">
                {session.positions.map((position) => {
                  const positionCapacity = asNumber(position.capacity);
                  const remaining = asNumber(position.remainingCapacity);
                  const isFull = positionCapacity !== null && remaining !== null && remaining <= 0;
                  const gender = asText(position.genderRequirementCode);
                  const startAt = asText(position.startAt);
                  const endAt = asText(position.endAt);
                  const description = asText(position.description);
                  const equipment = asText(position.equipmentNotes);
                  return (
                    <li key={position.id} className="rounded-[12px] bg-surface-2/80 p-3 ring-1 ring-inset ring-hairline">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="text-sm font-semibold text-ink">{position.name}</span>
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 text-xs font-semibold tabular ${
                            isFull ? 'text-ink-3' : 'text-ok-ink'
                          }`}
                        >
                          <Users aria-hidden size={12} />
                          {remainingLabel(positionCapacity, remaining)}
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <Tag>{labelOf(ATTENDANCE_ROLE, position.attendanceRoleCode)}</Tag>
                        {gender && gender !== 'any' && <Tag>{labelOf(GENDER_REQUIREMENT, gender)}</Tag>}
                        {startAt && (
                          <span className="text-xs text-ink-3 tabular">{fmtRange(startAt, endAt)}</span>
                        )}
                      </div>
                      {description && <p className="mt-1.5 text-sm text-ink-2">{description}</p>}
                      {equipment && <p className="mt-1 text-xs text-ink-2">装备要求：{equipment}</p>}
                      <QualificationNotice
                        qualification={position.qualification}
                        inherited={session.qualification}
                        compact
                        className="mt-2"
                      />
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        );
      })}
    </div>
  );
}
