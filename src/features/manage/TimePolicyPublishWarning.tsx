import { activityVisibilityLabel, type ActivityVisibility } from '@/lib/activity-visibility';
import { Link, useParams } from 'react-router-dom';
import { Button, ButtonLink, Modal, TopBar } from '@/ui';
import { ReviewDraftContents } from './ReviewDraftContents';
import type { AppManagedActivityDetailDto, AppManagedActivityProjectionDto } from '@/api/generated/app/types';
import { useOnline } from '@/lib/hooks';
import { asNumber } from '@/lib/nullable';
import { admissionNote, recruitmentNotice, registrationSummary } from './activity-recruitment';
import { deadlineLabel } from './registration-deadline';
import { managementRange } from './management-task';

/** Professional creation sends no time-policy selection when no version is chosen. */
export function TimePolicySummary({ policyName }: { policyName?: string }) {
  return <>{policyName ?? '暂不选择'}</>;
}

export function ReviewCheckLink({ activityId }: { activityId: string }) {
  const path = '/manage/activities/' + encodeURIComponent(activityId);
  return (
    <>
      <TopBar title="送审进度" back={path} />
      <div className="space-y-3 px-4 pt-4">
        <p>送审结果待核对，暂时无法修改这场活动。</p>
        <ButtonLink to={path} replace>核对审核状态</ButtonLink>
      </div>
    </>
  );
}

export function ReviewSummary({ activity, organizationName, metricLabel }: {
  activity: AppManagedActivityProjectionDto;
  organizationName?: string;
  metricLabel?: string;
}) {
  const { date, time } = managementRange(activity.startAt, activity.endAt);
  const place = [activity.location, activity.locationSupplement].filter(Boolean).join(' · ');
  const capacity = asNumber(activity.capacity);
  return (
    <div className="space-y-1 border-b border-hairline py-3 text-sm wrap-anywhere text-ink">
      <p className="text-md leading-snug font-semibold text-balance">{activity.title}</p>
      <p>承办部门 · {organizationName || '名称待核对'}</p>
      <p className="flex flex-wrap gap-x-2 tabular"><span>{date}</span><span>{time}</span></p>
      {activity.isOnline ? <p>线上活动</p> : place && <p>{place}</p>}
      <p className="flex flex-wrap gap-x-2"><span>{capacity !== null ? '活动名额 ' + capacity + ' 人' : '不限名额'}</span>
        <span>{registrationSummary(activity)}</span>
      </p>
      <p>报名截止 · {deadlineLabel(activity.registrationDeadline)}</p>
      {admissionNote(activity) && <p className="text-ink-2">{admissionNote(activity)}</p>}
      {metricLabel && <p>成果要求 · {metricLabel}</p>}
    </div>
  );
}

function ReviewRecruitment({ activity }: { activity?: AppManagedActivityProjectionDto }) {
  const message = recruitmentNotice(activity?.visibilityCode, activity?.isPublicRegistration, activity?.registrationModeCode);
  return <p>送审时不发招募通知。{message}。</p>;
}

export function ReviewNotice({ busy, received, activity }: {
  busy: boolean;
  received?: boolean;
  activity?: AppManagedActivityProjectionDto;
}) {
  const online = useOnline();
  return (
    <div role="status" className="space-y-1 text-sm text-ink-2">
      <p className="font-medium text-ink">
        {busy ? '正在核对送审进度…' : received ? '已收到送审回执，最新进度待核对。' : '暂时无法确认提交结果。'}
      </p>
      <ReviewRecruitment activity={activity} />
      <p>离开不会撤销送审。{online ? '核对前只能查看。' : '请联网后再核对。'}</p>
    </div>
  );
}

export function TimePolicyPublishDialog({
  visibilityCode, activity, organizationName, metricLabel, received, draftSnapshot, snapshotPending,
  open, busy, checking, error, revision, issueCodes, contributionReview, setupPath, awaitingReceipt = false, onClose, onConfirm,
}: {
  open: boolean;
  draftSnapshot?: AppManagedActivityDetailDto;
  snapshotPending?: boolean;
  visibilityCode?: ActivityVisibility | null;
  organizationName?: string;
  metricLabel?: string;
  activity?: AppManagedActivityProjectionDto;
  received?: boolean;
  busy: boolean;
  checking: boolean;
  error: boolean;
  revision: number | undefined;
  issueCodes?: string[];
  contributionReview?: 'checking' | 'position-override' | 'unknown';
  setupPath: string;
  awaitingReceipt?: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const contributionBlocksSubmit = contributionReview === 'checking' || contributionReview === 'position-override';
  return (
    <Modal
      open={open}
      onClose={() => { if (!busy) onClose(); }}
      title="提交发布审核"
      description={
        awaitingReceipt ? (
          <ReviewNotice busy={busy} received={received} activity={activity} />
        ) : (
          <div className="space-y-3">
            {snapshotPending !== undefined && !draftSnapshot && <p role="status">{snapshotPending ? '正在读取完整草稿…' : '未能核对整份草稿，请取消后重新打开。'}</p>}
            {activity && <ReviewSummary activity={activity} organizationName={organizationName} metricLabel={metricLabel} />}
            {draftSnapshot && <ReviewDraftContents draft={draftSnapshot} />}
            <div className="space-y-1">
              <p className="font-medium text-ink">{visibilityCode ? '审核通过后，' + activityVisibilityLabel(visibilityCode) : '活动可见范围待核对'}</p>
              <ReviewRecruitment activity={activity} />
              <p>审核中如需修改，请先撤回，改好后重新送审。</p>
            </div>
            {contributionReview === 'checking' && <span className="block" role="status">正在核对岗位贡献分规则…</span>}
            {contributionReview === 'unknown' && <span className="block">暂时无法核对岗位贡献分规则。</span>}
            {contributionReview === 'position-override' && (
              <span className="block" role="status">岗位单独设置了贡献分规则，暂时无法通过发布审核。请在「规则」中将该岗位改为「沿用默认规则」，再提交审核。</span>
            )}
            <TimePolicyPublishWarning checking={checking} error={error} revision={revision} issueCodes={issueCodes} setupPath={setupPath} onClose={onClose} />
          </div>
        )
      }
      footer={
        <>
          <Button variant="secondary" block onClick={onClose} disabled={busy}>{awaitingReceipt ? '稍后核对' : '取消'}</Button>
          <Button block onClick={onConfirm} loading={busy} disabled={(checking || contributionBlocksSubmit || (snapshotPending !== undefined && !draftSnapshot)) && !awaitingReceipt}>
            {awaitingReceipt ? '核对审核状态' : '确认提交审核'}
          </Button>
        </>
      }
    />
  );
}

const issueMessages = new Map<string, string>([
  ['TIME_POLICY_UNREPRESENTABLE', '当前时长规则无法用于分类结算，请改选其他规则。'],
  ['TIME_POLICY_TARGET_INVALID', '时长规则对应的场次或岗位已变化，请重新设置。'],
  ['TIME_POLICY_REFERENCE_UNAVAILABLE', '所选时长规则已不可用，请改选其他规则。'],
  ['TIME_POLICY_COVERAGE_INCOMPLETE', '部分场次或岗位缺少时长规则，请补齐后再核对。'],
]);

/** Selection revision zero is an explicit unconfigured state, not a default policy. */
export function TimePolicyPublishWarning({
  checking,
  error,
  revision,
  issueCodes,
  setupPath,
  onClose,
}: {
  checking: boolean;
  error: boolean;
  revision: number | undefined;
  issueCodes?: string[];
  setupPath: string;
  onClose: () => void;
}) {
  const { activityId } = useParams();
  const current = !checking && !error && typeof revision === 'number' && Number.isInteger(revision) && revision >= 0 && Array.isArray(issueCodes);
  const messages = new Set<string>();
  if (checking) messages.add('正在核对时长规则…');
  else if (!current) messages.add('暂时无法核对时长规则。请到活动设置查看，缺少时长规则可能导致分类时长无法结算。');
  else {
    if (revision === 0) messages.add('尚未选择时长规则，活动结束后可能无法完成分类时长结算。');
    for (const code of issueCodes) {
      if (revision === 0 && code === 'TIME_POLICY_UNREPRESENTABLE') continue;
      messages.add(issueMessages.get(code) ?? '有一项时长设置需要核对，请到活动设置查看。');
    }
    if (!messages.size) messages.add('已核对当前活动的时长规则。');
  }
  return (
    <span className="block">
      {[...messages].map((message) =>
        <span key={message} className="block">{message}</span>,
      )}
      <Link className="inline-flex min-h-11 items-center underline" to={setupPath} state={{ managedDetailId: activityId }} onClick={onClose}>打开活动设置，选择「规则」</Link>
    </span>
  );
}
