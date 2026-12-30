import { useEffect, type RefObject } from 'react';
import { CalendarDays, MapPin } from 'lucide-react';
import type { AppActivityInitiationOrganizationOptionDto } from '@/api/generated/app/types';
import { bj, fromDateTimeLocal } from '@/lib/format';
import { Field, Select, Switch, Textarea } from '@/ui';
import type { FormState } from './CreateActivityPage';
import { ScheduleField } from './ScheduleField';
import { ActivityTypeSelect } from './ActivityTypeSelect';
import { MapPlaceField } from './MapPlaceField';
import type { useActivityTypeOptions } from './api';

// 键盘出现时，有的浏览器只缩小 visualViewport，不触发页面布局变更。
// 仅在本页的输入被顶栏或操作区遮住时移动，保留仍可见输入的滚动位置。
export function useCreationViewport(
  form: RefObject<HTMLDivElement | null>,
  actions: RefObject<HTMLDivElement | null>,
) {
  useEffect(() => {
    const viewport = window.visualViewport;
    const reveal = () => {
      const field = document.activeElement;
      if (
        !field ||
        !form.current?.contains(field) ||
        !actions.current ||
        !field.matches('input, textarea, [contenteditable=true]')
      )
        return;
      const bounds = field.getBoundingClientRect();
      const top = Math.max(
        viewport?.offsetTop ?? 0,
        form.current.querySelector('header')?.getBoundingClientRect().bottom ?? 0,
      );
      const bottom = Math.min(
        viewport ? viewport.offsetTop + viewport.height : window.innerHeight,
        actions.current.getBoundingClientRect().top,
      );
      if (bottom <= top || (bounds.top >= top && bounds.bottom <= bottom)) return;
      if (bounds.height > bottom - top && bounds.top <= top && bounds.bottom >= bottom) return;
      const shift = bounds.top - top - Math.max(0, (bottom - top - bounds.height) / 2);
      window.scrollBy({ top: shift, behavior: 'instant' });
    };
    window.addEventListener('resize', reveal);
    viewport?.addEventListener('resize', reveal);
    return () => {
      window.removeEventListener('resize', reveal);
      viewport?.removeEventListener('resize', reveal);
    };
  }, [form, actions]);
}

interface Props {
  form: FormState;
  errors: Record<string, string>;
  organizations: AppActivityInitiationOrganizationOptionDto[];
  activityTypes: ReturnType<typeof useActivityTypeOptions>;
  patch: (patch: Partial<FormState>) => void;
  changeOnline: (online: boolean) => void;
}

const row =
  'grid grid-cols-[5.25rem_minmax(0,1fr)] items-center gap-x-1 space-y-0! py-1 [&>label]:text-ink-2 [&>p]:col-span-full [&>div]:min-w-0 [&_select]:border-transparent [&_select]:pl-0 [&_select]:font-medium [&_select]:focus:border-navy [&_select[aria-invalid]]:border-danger';
function duration(start: string, end: string) {
  if (!start || !end) return '';
  const from = bj(fromDateTimeLocal(start));
  const until = bj(fromDateTimeLocal(end));
  const minutes = until.diff(from, 'minute');
  if (minutes <= 0) return '';
  const hours = Math.floor(minutes / 60);
  const length = [hours && hours + ' 小时', minutes % 60 && (minutes % 60) + ' 分钟']
    .filter(Boolean)
    .join(' ');
  return (
    (from.isSame(until, 'day') ? from.format('ddd') : from.format('ddd') + '至' + until.format('ddd')) +
    ' · ' +
    length
  );
}

export function QuickActivityFields({
  form,
  errors,
  organizations,
  activityTypes,
  patch,
  changeOnline,
}: Props) {
  const org = organizations.find((item) => item.organizationId === form.organizationId);
  return (
    <>
      <section className="bg-surface px-4 pt-2 pb-1" aria-label="活动信息">
        <Field
          label="活动标题"
          required
          htmlFor="title"
          error={errors.title}
          className="space-y-0! [&>label]:sr-only"
        >
          <Textarea
            id="title"
            rows={1}
            autoComplete="off"
            value={form.title}
            onChange={(event) => patch({ title: [...event.target.value].slice(0, 100).join('') })}
            placeholder="填写活动标题"
            invalid={!!errors.title}
            className="block max-h-44 min-h-12 resize-none! rounded-none! border-0 px-0! text-xl! leading-snug font-semibold tracking-tight [field-sizing:content] placeholder:font-medium"
          />
        </Field>
        <div className="divide-y divide-hairline border-t border-hairline">
          <ActivityTypeSelect
            id="activityTypeCode"
            options={activityTypes}
            value={form.activityTypeCode}
            onChange={(activityTypeCode) => patch({ activityTypeCode })}
            error={errors.activityTypeCode}
            required
            className={row}
          />
          <Field
            label="承办部门"
            required
            htmlFor="organizationId"
            error={errors.organizationId}
            className={row}
          >
            <Select
              id="organizationId"
              value={form.organizationId}
              title={org?.pathLabel}
              onChange={(event) => patch({ organizationId: event.target.value })}
              invalid={!!errors.organizationId}
            >
              {!form.organizationId && <option value="">请选择</option>}
              {organizations.map((entry) => (
                <option key={entry.organizationId} value={entry.organizationId}>
                  {organizations.some(
                    (other) => other.name === entry.name && other.organizationId !== entry.organizationId,
                  )
                    ? entry.pathLabel
                    : entry.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </section>
      <section className="bg-surface px-4 pt-3 pb-1" aria-label="活动时间">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 pb-1">
          <h2 className="flex items-center gap-2 font-semibold">
            <CalendarDays size={18} aria-hidden className="text-ink-2" />
            活动时间
          </h2>
          <span className="text-sm tabular-nums text-ink-2">{duration(form.startAt, form.endAt)}</span>
        </div>
        <div className="divide-y divide-hairline">
          <ScheduleField
            className={row}
            id="startAt"
            label="开始时间"
            value={form.startAt}
            error={errors.startAt}
            change={(startAt) => patch({ startAt })}
          />
          <ScheduleField
            className={row}
            id="endAt"
            label="结束时间"
            value={form.endAt}
            error={errors.endAt}
            change={(endAt) => patch({ endAt })}
          />
        </div>
      </section>
      <div className="bg-surface px-4 pt-1.5 pb-4">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2">
          <h2 className="flex items-center gap-2 font-semibold">
            <MapPin size={18} aria-hidden className="text-ink-2" />
            {form.isOnline ? '线上参与' : '集合地点'}
            <span className="-ml-1 text-sm text-danger">*</span>
          </h2>
          <Switch
            label="线上活动"
            className="gap-2! [&_label>span]:text-sm! [&_label>span]:text-ink-2!"
            checked={form.isOnline}
            onChange={changeOnline}
          />
        </div>
        <MapPlaceField
          compact
          key={String(form.isOnline)}
          online={form.isOnline}
          address={form.location}
          point={form.coordinates}
          supplement={form.locationSupplement}
          error={errors.location}
          onPlace={(location, coordinates, locationSupplement) =>
            patch({ location, coordinates, locationSupplement })
          }
          onSupplement={(locationSupplement) => patch({ locationSupplement })}
        />
      </div>
    </>
  );
}
