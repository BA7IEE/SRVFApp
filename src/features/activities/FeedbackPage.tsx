import { useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { MessageSquareText } from 'lucide-react';
import { isApiError } from '@/api/errors';
import { fmtDateTime, fmtRange } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useNow } from '@/lib/hooks';
import {
  Button,
  ButtonLink,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Section,
  Skeleton,
  Textarea,
  TopBar,
} from '@/ui';
import { useActivityFeedback, useMyActivity, useUpsertFeedback } from './api';
import { activityListReturnPath } from './navigation';

const RATINGS = [
  { value: 1, label: '很不满意' },
  { value: 2, label: '不太满意' },
  { value: 3, label: '一般' },
  { value: 4, label: '满意' },
  { value: 5, label: '很满意' },
] as const;

const COMMENT_MAX = 500;

export default function FeedbackPage() {
  const { activityId = '' } = useParams();
  const location = useLocation();
  const now = useNow();
  const mine = useMyActivity(activityId);
  const feedback = useActivityFeedback(activityId);
  const upsert = useUpsertFeedback(activityId);
  const existing = feedback.data?.feedback ?? null;
  const [draft, setDraft] = useState<{ activityId: string; rating: number | null; comment: string } | null>(null);
  const [ratingError, setRatingError] = useState<string | null>(null);
  const saving = useRef(false);
  const { rating, comment } = draft?.activityId === activityId
    ? draft
    : { rating: existing?.rating ?? null, comment: existing?.comment ?? '' };
  const normalizedComment = comment.trim() || null;
  const unchanged = !!existing && rating === existing.rating && normalizedComment === (existing.comment?.trim() || null);

  const submit = () => {
    if (saving.current || upsert.isPending || unchanged) return;
    if (rating === null) {
      setRatingError('请先选择评分');
      return;
    }
    setRatingError(null);
    // 连点可能先于 loading 渲染。仅在请求结束后允许下一次保存。
    saving.current = true;
    upsert.mutate({ rating, comment: normalizedComment }, {
      onSettled: () => { saving.current = false; },
    });
  };

  const header = (
    <TopBar
      title="活动评价"
      back={activityListReturnPath(location.state, mine.data ? `/activities/${activityId}` : '/my/activities')}
    />
  );

  if (feedback.isPending) {
    return (
      <div>
        {header}
        <div className="space-y-4 px-4 pt-4" aria-hidden>
          <Skeleton className="h-24 rounded-card" />
          <Skeleton className="h-56 rounded-card" />
        </div>
      </div>
    );
  }

  if (feedback.isError || !feedback.data) {
    const apiError = isApiError(feedback.error) ? feedback.error : null;
    const awaitingCompletion = apiError?.status === 409 && apiError.code === 35030;
    const unavailable = awaitingCompletion || apiError?.isNotFound;
    return (
      <div>
        {header}
        {unavailable ? (
          <EmptyState
            icon={<MessageSquareText size={22} />}
            title="现在还不能评价"
            description={awaitingCompletion
              ? '活动结算完成并正式完结后，有有效到场记录的队员可以在评价期内提交评价。'
              : '找不到这场活动的评价信息。'}
            action={
              <ButtonLink to="/my/activities" variant="secondary">
                回到我的活动
              </ButtonLink>
            }
            className="pt-16"
          />
        ) : (
          <ErrorState error={feedback.error} onRetry={() => void feedback.refetch()} className="pt-16" />
        )}
      </div>
    );
  }

  const { canSubmit, windowClosesAt } = feedback.data;
  const windowClosed = !canSubmit && Date.parse(windowClosesAt) < now.getTime();
  const selected = RATINGS.find((item) => item.value === rating);

  return (
    <div>
      {header}
      <div className="space-y-6 pt-4">
        <Section>
          <Card>
            <h2 className="text-md font-semibold text-ink">{mine.data?.title ?? '活动'}</h2>
            {mine.data && (
              <p className="mt-1.5 text-sm text-ink-2 tabular">
                {fmtRange(mine.data.startAt, mine.data.endAt)} · {mine.data.location || '地点待定'}
              </p>
            )}
            <p className="mt-3 border-t border-hairline pt-3 text-sm text-ink-2">
              {windowClosed
                ? `评价窗口已于 ${fmtDateTime(windowClosesAt)} 关闭。`
                : `评价窗口开放到 ${fmtDateTime(windowClosesAt)}。`}
              {!windowClosed && canSubmit && ' 期间可以修改。'}
            </p>
          </Card>
        </Section>

        {canSubmit ? (
          <Section title={existing ? '修改评价' : '你的评价'}>
            <Card className="space-y-5">
              <Field label="评分" required error={ratingError ?? undefined}>
                <div role="radiogroup" aria-label="评分" className="grid grid-cols-5 gap-2">
                  {RATINGS.map((item) => {
                    const active = rating === item.value;
                    return (
                      <button
                        key={item.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        aria-label={`${item.value} 分，${item.label}`}
                        onClick={() => {
                          setDraft({ activityId, rating: item.value, comment });
                          setRatingError(null);
                        }}
                        className={cn(
                          'flex h-13 flex-col items-center justify-center rounded-[14px] border text-md font-bold transition-all duration-150 active:scale-95',
                          active
                            ? 'border-brand bg-brand text-white shadow-btn'
                            : 'border-hairline-strong bg-surface-2/60 text-ink active:bg-surface-3',
                        )}
                      >
                        <span>{item.value}</span>
                      </button>
                    );
                  })}
                </div>
                <p className="text-sm font-medium text-ink-2">
                  {selected ? `${selected.value} 分 · ${selected.label}` : '1 分最低，5 分最高'}
                </p>
              </Field>

              <Field label="评语" hint="选填。说说哪里做得好、哪里可以改进。">
                <Textarea
                  value={comment}
                  onChange={(event) => setDraft({ activityId, rating, comment: event.target.value })}
                  maxLength={COMMENT_MAX}
                  rows={5}
                  placeholder="例如：集合地点指引清晰，建议提前一天提醒装备。"
                />
                <p className="text-right text-xs text-ink-3 tabular">
                  {comment.length} / {COMMENT_MAX}
                </p>
              </Field>

              <Button variant="primary" block disabled={unchanged} loading={upsert.isPending} onClick={submit}>
                {upsert.isPending ? '保存中…' : unchanged ? '已保存' : existing ? '保存修改' : '提交评价'}
              </Button>
              {existing && (
                <p className="text-center text-xs text-ink-3">上次保存于 {fmtDateTime(existing.updatedAt)}</p>
              )}
            </Card>
          </Section>
        ) : (
          <Section title="我的评价">
            <Card>
              {existing ? (
                <>
                  {existing.eligibilityCorrected && (
                    <p className="mb-3 text-sm text-ink-2">
                      结算更正后，你已不具备评价资格。原评价仍保留。
                    </p>
                  )}
                  <p className="text-sm text-ink-2">
                    评分 <span className="font-semibold text-ink">{existing.rating}</span> / 5
                  </p>
                  <p className="mt-2 text-base leading-relaxed whitespace-pre-line text-ink">
                    {existing.comment || '没有填写评语。'}
                  </p>
                  <p className="mt-3 text-xs text-ink-3">保存于 {fmtDateTime(existing.updatedAt)}</p>
                </>
              ) : (
                <p className="text-sm text-ink-2">
                  {windowClosed ? '本次活动的评价窗口已关闭，无法提交评价。' : '你没有这次活动的有效到场结算记录，暂不能评价。'}
                </p>
              )}
            </Card>
          </Section>
        )}
      </div>
    </div>
  );
}
