import { useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { MessageSquareText, Star } from 'lucide-react';
import { isApiError } from '@/api/errors';
import { fmtDateTime, fmtRange } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useNow } from '@/lib/hooks';
import { Button, ButtonLink, Card, EmptyState, ErrorState, Section, Skeleton, Textarea, TopBar } from '@/ui';
import { useMe } from '@/auth/session';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { api } from '@/api/client';
import type { UpsertActivityFeedbackDto } from '@/api/generated/app/types';
import { withRequestIdentity } from '@/api/transport';
import { useAppMutation } from '@/lib/query';
import { useMyActivity } from './api';
import { feedbackOwner, useFeedbackDraft } from './useFeedbackDraft';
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
  const me = useMe();
  const owner = JSON.stringify([me?.userId, me?.memberId, authBridge.getIdentityVersion()]);
  return <FeedbackForm key={JSON.stringify([owner, activityId])} activityId={activityId} owner={owner} />;
}

function FeedbackForm({ activityId, owner }: { activityId: string; owner: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  const now = useNow(1000);
  const mine = useMyActivity(activityId);
  const { feedback, saved, value, setDraft, unchanged, checking, attempted, submit } = useFeedbackDraft(
    activityId,
    owner,
  );
  const [missing, setMissing] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const fallback = activityListReturnPath(
    location.state,
    mine.data ? `/activities/${activityId}` : '/my/activities',
  );
  const back = () => {
    if (location.key === 'default') navigate(fallback, { replace: true });
    else navigate(-1);
  };
  const header = <TopBar title="活动评价" back={back} />;

  if (feedback.isPending || mine.isPending) {
    return (
      <div>
        {header}
        <div className="space-y-4 px-4 pt-4" role="status">
          正在核对活动和评价…
          <Skeleton className="h-56 rounded-card" />
        </div>
      </div>
    );
  }

  if (feedback.isError || !feedback.data) {
    const error = isApiError(feedback.error) ? feedback.error : null;
    const incomplete = error?.status === 409 && error.code === 35030;
    const denied = error?.isForbidden || error?.isUnauthorized;
    return (
      <div>
        {header}
        {incomplete || denied || error?.isNotFound ? (
          <EmptyState
            icon={<MessageSquareText size={22} />}
            title="现在还不能评价"
            description={
              incomplete
                ? '活动结算完成并正式完结后，有有效到场记录的队员可以在评价期内提交评价。'
                : denied
                  ? '当前账号无法查看这场活动的评价。'
                  : '找不到这场活动的评价信息。'
            }
            action={
              <ButtonLink to="/my/activities" variant="secondary">
                回到我的活动
              </ButtonLink>
            }
          />
        ) : attempted ? (
          <Section>
            <Card className="mt-4 space-y-4">
              <p role="alert">还没查到保存结果。请先核对，不要重复提交。</p>
              <Button block loading={feedback.isFetching} onClick={() => void feedback.refetch()}>
                重新核对
              </Button>
            </Card>
          </Section>
        ) : (
          <ErrorState error={feedback.error} onRetry={() => void feedback.refetch()} />
        )}
      </div>
    );
  }

  const { windowClosesAt, canSubmit } = feedback.data;
  const closed = Date.parse(windowClosesAt) < now.getTime();
  const editable = canSubmit && !closed;
  const { rating, comment } = value;
  const selected = RATINGS.find((item) => item.value === rating);
  const state = checking
    ? '正在核对保存结果'
    : !editable
      ? saved
        ? '已评价 · 只读'
        : '暂不能评价'
      : saved
        ? unchanged
          ? '已评价 · 可修改'
          : '修改尚未保存'
        : '未评价 · 可提交';

  return (
    <div className="wrap-anywhere">
      {header}
      <Section className="space-y-3 pt-3">
        <div className="space-y-1">
          <p role="status" className="text-sm font-medium text-navy">
            {state}
          </p>
          <h2 className="text-lg font-semibold leading-snug text-ink">
            {mine.data?.title || `活动编号 ${activityId}`}
          </h2>
          {mine.data && (
            <p className="text-sm text-ink-2">
              {fmtRange(mine.data.startAt, mine.data.endAt)} · {mine.data.location || '地点待定'}
            </p>
          )}
          <p className="text-sm text-ink-2">
            {closed
              ? `评价窗口已于 ${fmtDateTime(windowClosesAt)} 关闭。`
              : `评价窗口开放到 ${fmtDateTime(windowClosesAt)}。`}
          </p>
        </div>

        {mine.isError ? (
          <ErrorState error={mine.error} onRetry={() => void mine.refetch()} />
        ) : editable ? (
          <Card className="space-y-4">
            <fieldset disabled={checking} className="min-w-0 space-y-2">
              <legend className="font-medium text-ink">评分（必选）</legend>
              <div className="grid grid-cols-5 gap-1.5">
                {RATINGS.map(({ value: score, label }) => (
                  <label key={score} className="relative min-w-0 cursor-pointer">
                    <input
                      ref={score === 1 ? first : undefined}
                      type="radio"
                      name="rating"
                      aria-label={`${score} 分，${label}`}
                      aria-describedby="rating-hint"
                      className="peer sr-only"
                      checked={rating === score}
                      onChange={() => {
                        setDraft({ rating: score, comment });
                        setMissing(false);
                      }}
                    />
                    <span
                      className={cn(
                        'flex min-h-14 flex-col items-center justify-center rounded-control border py-1 font-medium',
                        'peer-focus-visible:ring-2 peer-focus-visible:ring-navy peer-focus-visible:ring-offset-2',
                        rating === score
                          ? 'border-ink bg-ink text-surface'
                          : 'border-hairline-strong text-ink',
                      )}
                    >
                      <Star aria-hidden size={18} fill={score <= (rating ?? 0) ? 'currentColor' : 'none'} />
                      {score}
                    </span>
                  </label>
                ))}
              </div>
              <p
                id="rating-hint"
                aria-live="polite"
                className={missing ? 'text-danger' : 'text-sm text-ink-2'}
              >
                {missing
                  ? '请先选择评分'
                  : selected
                    ? `${selected.value} 星 · ${selected.label}`
                    : '1 星很不满意，5 星很满意'}
              </p>
            </fieldset>

            <div className="space-y-1.5">
              <div className="flex flex-wrap justify-between gap-1">
                <label htmlFor="feedback-comment" className="font-medium text-ink">
                  评语（选填）
                </label>
                <span id="comment-count" className="text-sm text-ink-2 tabular">
                  {comment.length} / {COMMENT_MAX}
                </span>
              </div>
              <Textarea
                id="feedback-comment"
                aria-describedby="comment-count"
                className="scroll-mt-20 scroll-mb-24"
                value={comment}
                disabled={checking}
                onChange={(event) => setDraft({ rating, comment: event.target.value })}
                maxLength={COMMENT_MAX}
                rows={3}
                placeholder="哪些地方做得好，哪里还可以改进？"
              />
            </div>
            {attempted && !checking && !unchanged && (
              <p role="status" className="text-sm text-ink-2">
                当前内容与已保存记录不一致，请确认后再提交。
              </p>
            )}
            <SaveFeedback
              activityId={activityId}
              owner={owner}
              checking={checking}
              unchanged={unchanged}
              hasRecord={!!saved}
              onSubmit={(write) => {
                if (!rating) {
                  setMissing(true);
                  first.current?.focus();
                  return;
                }
                void submit(write);
              }}
            />
          </Card>
        ) : (
          !saved && (
            <div className="space-y-2 text-sm text-ink-2">
              <p>
                {closed
                  ? '本次活动的评价窗口已关闭，无法提交评价。'
                  : '你没有这次活动的有效到场结算记录，暂不能评价。'}
              </p>
              {!closed && <p>活动完结后，需在有效结算中记为出席，且有正数服务时长入账。</p>}
            </div>
          )
        )}

        {saved && !mine.isError && (
          <div className="space-y-1 border-t border-hairline pt-3">
            <h3 className="font-medium text-ink">已保存的评价 · {saved.rating} 星</h3>
            {saved.eligibilityCorrected && <p>结算更正后，你已不具备评价资格。原评价仍保留。</p>}
            <p className="whitespace-pre-wrap text-ink">{saved.comment || '没有填写评语。'}</p>
            <p className="text-sm text-ink-2">保存于 {fmtDateTime(saved.updatedAt)}</p>
          </div>
        )}
        <Button variant="secondary" block onClick={back}>
          返回上一页
        </Button>
      </Section>
    </div>
  );
}

// 网络恢复时不排队补写。只在本人记录读回后显示保存结果。
function SaveFeedback({
  activityId,
  owner,
  checking,
  unchanged,
  hasRecord,
  onSubmit,
}: {
  activityId: string;
  owner: string;
  checking: boolean;
  unchanged: boolean;
  hasRecord: boolean;
  onSubmit: (write: (body: UpsertActivityFeedbackDto) => Promise<unknown>) => void;
}) {
  const mutation = useAppMutation({
    networkMode: 'always',
    retry: false,
    showErrorToast: false,
    mutationFn: async (body: UpsertActivityFeedbackDto) => {
      const current = () => owner === feedbackOwner();
      if (!current()) throw new IdentityChangedError();
      return withRequestIdentity(current, () =>
        api.app.AppActivityFeedbacksControllerUpsertMine(activityId, body),
      );
    },
  });
  return (
    <Button
      block
      size="lg"
      disabled={unchanged}
      loading={checking}
      onClick={() => onSubmit(mutation.mutateAsync)}
    >
      {checking ? '核对中…' : unchanged ? '已保存' : hasRecord ? '保存修改' : '提交评价'}
    </Button>
  );
}
