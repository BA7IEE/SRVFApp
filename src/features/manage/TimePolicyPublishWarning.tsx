import { activityVisibilityLabel, type ActivityVisibility } from '@/lib/activity-visibility';
import { Link, useParams } from 'react-router-dom';
import { Button, Modal } from '@/ui';

/** Professional creation sends no time-policy selection when no version is chosen. */
export function TimePolicySummary({ policyName }: { policyName?: string }) {
  return <>{policyName ?? '暂不选择'}</>;
}

export function TimePolicyPublishDialog({
  visibilityCode,
  open, busy, checking, error, revision, issueCodes, contributionReview, setupPath, awaitingReceipt = false, onClose, onConfirm,
}: {
  open: boolean;
  visibilityCode?: ActivityVisibility | null;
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
          <span role="status">暂时无法确认提交结果。请先核对审核状态。</span>
        ) : (
          <span className="space-y-2">
            <span className="block">审核通过后，活动将按以下范围发布。</span>
            <span className="block">活动可见范围 {activityVisibilityLabel(visibilityCode)}</span>
            <span className="block">提交后如需修改，请先撤回审核，修改后重新提审。</span>
            {contributionReview === 'checking' && <span className="block" role="status">正在核对岗位贡献分规则…</span>}
            {contributionReview === 'unknown' && <span className="block">暂时无法核对岗位贡献分规则。</span>}
            {contributionReview === 'position-override' && (
              <span className="block" role="status">岗位单独设置了贡献分规则，暂时无法通过发布审核。请在「规则」中将该岗位改为「沿用默认规则」，再提交审核。</span>
            )}
            <TimePolicyPublishWarning checking={checking} error={error} revision={revision} issueCodes={issueCodes} setupPath={setupPath} onClose={onClose} />
          </span>
        )
      }
      footer={
        <>
          <Button variant="secondary" block onClick={onClose} disabled={busy}>取消</Button>
          <Button block onClick={onConfirm} loading={busy} disabled={(checking || contributionBlocksSubmit) && !awaitingReceipt}>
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
