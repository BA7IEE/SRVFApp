import { useEffect, useRef } from 'react';
import { CalendarDays, MapPin, UsersRound } from 'lucide-react';
import { ActivityMarkdown } from '@/features/activities/ActivityMarkdown';
import { activityVisibilityLabel } from '@/lib/activity-visibility';
import { bj } from '@/lib/format';
import { deadlineLabel, fromDraftTime } from './registration-deadline';
import { ALLOCATION_MODE, GENDER_REQUIREMENT, labelOf } from '@/lib/labels';
import { Button, Sheet } from '@/ui';
import type { FormState } from './CreateActivityPage';
import type { Illustration } from './DraftIllustration';
import { recruitmentNotice, registrationLabel } from './activity-recruitment';
import { gradeLabel } from './GradeLimit';

interface Props {
  form: FormState;
  organization: string;
  activityType?: string;
  cover: File | null;
  gallery: File[];
  illustration: Illustration | null;
  close: () => void;
}

export function registrationLimits(form: FormState) {
  return [
    form.gradeCodes.length > 0 && gradeLabel(form.gradeCodes),
    form.genderRequirementCode && labelOf(GENDER_REQUIREMENT, form.genderRequirementCode),
    form.requiresInsurance && '要求有效保险',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function attendanceLimit(form: FormState) {
  if (form.isOnline || !form.defaultLocationRequired) return '';
  return '定位签到' + (form.defaultRadiusMeters ? ' · ' + form.defaultRadiusMeters + ' 米内' : '');
}

export function QuickActivityAudience({ form }: { form: FormState }) {
  const open = form.registrationModeCode === 'open_apply';
  const conditions = registrationLimits(form);
  const attendance = attendanceLimit(form);
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm wrap-anywhere [&>dt]:text-ink-2">
      <dt>发布后可见</dt>
      <dd>{activityVisibilityLabel(form.visibilityCode)}</dd>
      <dt>报名方式</dt>
      <dd>
        {registrationLabel[form.registrationModeCode]} · {labelOf(ALLOCATION_MODE, form.allocationModeCode)}
      </dd>
      {conditions && (
        <>
          <dt>报名条件</dt>
          <dd>{conditions}</dd>
        </>
      )}
      <dt>报名截止</dt>
      <dd>{deadlineLabel(fromDraftTime(form.registrationDeadline))}</dd>
      {attendance && (
        <>
          <dt>考勤</dt>
          <dd>{attendance}</dd>
        </>
      )}
      {form.metricChoice && (
        <>
          <dt>成果</dt>
          <dd>{form.metricChoice === 'required' ? '必须填报' : '无需填报'} · 建稿后确认</dd>
        </>
      )}
      <dt>招募通知</dt>
      <dd>{recruitmentNotice(form.visibilityCode, open, form.registrationModeCode)}</dd>
    </dl>
  );
}

function ImagePreview({ file, label }: { file: File; label: string }) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    const url = URL.createObjectURL(file);
    ref.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <img ref={ref} className="w-full rounded-control object-contain" alt={label} />;
}

export function creationSchedule(start: string, end: string) {
  const from = start && bj(fromDraftTime(start));
  const until = end && bj(fromDraftTime(end));
  const date = 'YYYY年M月D日 ddd ';
  const sameDay = from && until && from.isSame(until, 'day');
  return (
    (from ? from.format(date) + start.split('T')[1] : '待填开始时间') +
    ' – ' +
    (until ? (sameDay ? '' : until.format(date)) + end.split('T')[1] : '待填结束时间')
  );
}

export function QuickActivityPreview({
  form,
  organization,
  activityType,
  cover,
  gallery,
  illustration,
  close,
}: Props) {
  const hasImage = cover || gallery.length || illustration;
  return (
    <Sheet
      open
      title="活动预览"
      onClose={close}
      footer={
        <Button block onClick={close}>
          返回填写
        </Button>
      }
    >
      <article className="space-y-4 wrap-anywhere">
        {cover && <ImagePreview file={cover} label="本机封面" />}
        <header>
          <h3 className="text-xl leading-snug font-semibold">{form.title.trim() || '待填活动标题'}</h3>
          <p className="mt-1 text-sm text-ink-2">
            {organization} · {activityType || '待选活动类型'}
          </p>
        </header>
        <div className="space-y-2.5 [&>p]:flex [&>p]:gap-2 [&_svg]:mt-1 [&_svg]:shrink-0 [&_svg]:text-ink-2">
          <p>
            <CalendarDays size={17} aria-hidden />
            <span className="tabular-nums">{creationSchedule(form.startAt, form.endAt)}</span>
          </p>
          <p>
            <MapPin size={17} aria-hidden />
            <span>
              {form.isOnline ? '线上 · ' : ''}
              {form.location.trim() || (form.isOnline ? '待填参与方式' : '待选集合地点')}
              {!form.isOnline && form.locationSupplement && (
                <span className="block text-sm text-ink-2">{form.locationSupplement}</span>
              )}
            </span>
          </p>
          <p>
            <UsersRound size={17} aria-hidden />
            <span>{form.capacity ? '名额 ' + form.capacity + ' 人' : '名额不限'}</span>
          </p>
        </div>
        {form.description.trim() && <p className="whitespace-pre-wrap">{form.description}</p>}
        {form.content.trim() && <ActivityMarkdown body={form.content} imageUrls={new Set()} />}
        {illustration && <ImagePreview file={illustration.file} label="待保存插图" />}
        {gallery.length > 0 && (
          <div className="grid grid-cols-3 items-center gap-2">
            {gallery.map((file, index) => (
              <ImagePreview key={index} file={file} label={'相册照片 ' + (index + 1)} />
            ))}
          </div>
        )}
        {!!hasImage && <p className="text-sm text-ink-2">图片仅供本机预览，创建草稿后还要确认保存图片。</p>}
        <section className="space-y-2 border-t border-hairline pt-4 text-sm">
          <QuickActivityAudience form={form} />
          {form.requiresInsurance && <p>保险须覆盖活动日期。</p>}
          {form.registrationModeCode === 'open_apply' && form.allocationModeCode === 'first_come' && (
            <p>符合条件的队员可能直接录取或进入候补。</p>
          )}
          {form.registrationNotes.trim() && (
            <p className="whitespace-pre-wrap">报名说明 {form.registrationNotes}</p>
          )}
        </section>
        <p className="text-sm text-ink-2">
          预览不会保存或发布。创建草稿不发招募通知。报名结果和活动变更提醒另按规则处理。
        </p>
      </article>
    </Sheet>
  );
}
