import { Link } from 'react-router-dom';
import { Button, Modal } from '@/ui';

/** Professional creation sends no time-policy selection when no version is chosen. */
export function TimePolicySummary({ policyName }: { policyName?: string }) {
  return <>{policyName ?? '暂不选择'}</>;
}

export function TimePolicyPublishDialog({
  open, busy, checking, error, revision, setupPath, onClose, onConfirm,
}: {
  open: boolean;
  busy: boolean;
  checking: boolean;
  error: boolean;
  revision: number | undefined;
  setupPath: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="提交发布审核"
      description={
        <span className="space-y-2">
          <span className="block">提交后活动进入待审核，审核期间不能再修改活动信息；审核通过后活动才会公开。</span>
          <TimePolicyPublishWarning checking={checking} error={error} revision={revision} setupPath={setupPath} onClose={onClose} />
        </span>
      }
      footer={
        <>
          <Button variant="secondary" block onClick={onClose} disabled={busy}>取消</Button>
          <Button block onClick={onConfirm} loading={busy} disabled={checking}>确认提交审核</Button>
        </>
      }
    />
  );
}

/** Selection revision zero is an explicit unconfigured state, not a default policy. */
export function TimePolicyPublishWarning({
  checking,
  error,
  revision,
  setupPath,
  onClose,
}: {
  checking: boolean;
  error: boolean;
  revision: number | undefined;
  setupPath: string;
  onClose: () => void;
}) {
  const message = checking
    ? '正在核对时长政策…'
    : error || revision === undefined
      ? '暂时无法核对时长政策。请到活动设置查看；缺少政策可能导致分类时长无法结算。'
      : revision === 0
        ? '尚未选择时长政策，活动结束后可能无法完成分类时长结算。请先到活动设置查看。'
        : '请确认时长政策覆盖所有场次和岗位；缺少有效政策可能导致分类时长无法结算。';
  return (
    <span className="block">
      <span className="block text-warn-ink">{message}</span>
      <Link className="block underline" to={setupPath} onClick={onClose}>打开活动设置，选择「政策」</Link>
    </span>
  );
}
