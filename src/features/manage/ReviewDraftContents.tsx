import { ActivityMarkdown, markdownBody } from '@/features/activities/ActivityMarkdown';
import { gradeLabel } from './GradeLimit';
import type { AppManagedActivityDetailDto } from '@/api/generated/app/types';
import { fmtDateTime } from '@/lib/format';

const rules = {
  grade: '等级',
  gender: '性别',
  organization: '部门',
  certificate: '证书',
  training: '培训',
  age: '年龄',
  insurance: '保险',
};

export function ReviewDraftContents({ draft }: { draft: AppManagedActivityDetailDto }) {
  const { activity, initialDraftConfirmation: proof } = draft;
  if (!proof) return null;
  const form = proof.registrationForm;
  const images = [activity.coverImageUrl, ...activity.galleryImageUrls].filter((url): url is string => !!url);
  const inline = new Set<string>();
  const body = markdownBody(activity.content).replace(
    /attachment:([a-z0-9]+)/giu,
    (placeholder, id: string) => {
      const url = activity.contentImageUrls?.[id];
      if (typeof url !== 'string') return placeholder;
      inline.add(url);
      return url;
    },
  );
  return (
    <div className="space-y-2 wrap-anywhere text-sm text-ink">
      {proof.sessions.map((session) => (
        <div key={session.sessionId} className="border-b border-hairline pb-2">
          <p className="font-medium">
            {session.name} · {session.capacity == null ? '不限名额' : session.capacity + ' 人'}
          </p>
          <p>
            {fmtDateTime(session.startAt)} 至 {fmtDateTime(session.endAt)}
          </p>
          <p>
            {[session.locationText, session.locationSupplement, session.meetingPoint]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {proof.positions
            .filter((p) => p.sessionId === session.sessionId)
            .map((p) => (
              <p key={p.positionId}>
                岗位 · {p.name}（{p.capacity == null ? '不限名额' : p.capacity + ' 人'}）{p.description}
              </p>
            ))}
        </div>
      ))}
      <p>{form ? '报名表 · 第 ' + form.version + ' 版' : '未设置报名表'}</p>
      {form?.fields.map((field) => (
        <p key={field.fieldCode}>
          {field.label} · {field.required ? '必填' : '选填'} {field.helpText}{' '}
          {field.options?.map((option) => option.label).join('、')}
        </p>
      ))}
      {draft.gradeCodes && <p>队员等级 · {gradeLabel(draft.gradeCodes)}</p>}
      {proof.qualificationRules.ruleSets.map(({ scope, rules: items }, index) => (
        <div key={index}>
          {items.map((rule, n) => (
            <p key={n}>
              {proof.positions.find((p) => p.positionId === scope.positionId)?.name ??
                proof.sessions.find((s) => s.sessionId === scope.sessionId)?.name ??
                '整场'}{' '}
              · {rules[rule.ruleTypeCode]} · {rule.enforcementCode === 'block' ? '必须满足' : '提醒'}
              {rule.message ||
                (rule.ruleTypeCode === 'grade' && rule.codes
                  ? gradeLabel(rule.codes)
                  : rule.codes?.join('、'))}
            </p>
          ))}
        </div>
      ))}
      {proof.templateResolution.templateVersionId && <p>使用活动模板，按本稿实际设置送审</p>}
      <p>
        {activity.requiresInsurance ? '需要保险' : '不要求保险'} · 归档等待 {activity.archiveWaitingDays} 天
      </p>
      {body && <ActivityMarkdown body={body} imageUrls={inline} />}
      {activity.description && <p>{activity.description}</p>}
      {activity.registrationNotes && <p>报名须知 · {activity.registrationNotes}</p>}
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((url, i) => (
            <img
              key={i}
              src={url}
              alt={i === 0 && activity.coverImageUrl ? '封面' : '活动图片'}
              className="size-16 rounded-lg object-cover"
            />
          ))}
        </div>
      )}
    </div>
  );
}
