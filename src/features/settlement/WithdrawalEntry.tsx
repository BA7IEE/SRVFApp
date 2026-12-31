import { useEffect, useRef, useSyncExternalStore } from 'react';
import { fmtDateTime } from '@/lib/format';
import { Button, ConfirmDialog } from '@/ui';
import type { Target } from './withdrawal-guard';
import type { createFlow } from './withdrawal-flow';
import { useUnconfirmedWithdrawal, useWithdrawal } from './withdrawal-api';

function SubmittedPaper({ target }: { target: Target }) {
  return <div className="min-w-0 space-y-1 break-words">
    <p className="font-medium">{target.title}</p>
    <p className="text-sm text-ink-2">第 {target.versionNumber} 版 · 提交时间 {target.submittedAt &&
      Number.isFinite(Date.parse(target.submittedAt)) ? fmtDateTime(target.submittedAt) : '暂未提供'}</p>
  </div>;
}

export function WithdrawReview({ target, sending, cancel, confirm, stopWaiting }: {
  target: Target;
  sending: boolean;
  cancel: () => void;
  stopWaiting: () => void;
  confirm: (target: Target) => void;
}) {
  return (
    <ConfirmDialog
      open
      title="撤回这次送审？"
      description={
        <div className="space-y-2 break-words">
          <SubmittedPaper target={target} />
          {sending && <p role="status">正在核对撤回结果，请勿重复操作。</p>}
          <p>填写内容会保留，重新送审后从一审开始。</p>
        </div>
      }
      confirmLabel="撤回送审"
      loading={sending}
      onCancel={cancel}
      onStopWaiting={stopWaiting}
      onConfirm={() => confirm(target)}
    />
  );
}

export function WithdrawalEntry({ flow }: { flow: ReturnType<typeof createFlow> }) {
  const s = useSyncExternalStore(flow.subscribe, flow.snapshot);
  const status = useRef<HTMLParagraphElement>(null);
  const stopWaiting = () => {
    flow.stopWaiting();
    requestAnimationFrame(() => status.current?.focus({ preventScroll: true }));
  };
  useEffect(() => { void flow.refresh(); return flow.leave; }, [flow]);
  return <>
    {s.target && <SubmittedPaper target={s.target} />}
    {s.message && s.phase !== 'sending' && <p ref={status} tabIndex={-1} role="status">{s.message}</p>}
    {s.phase === 'read' && <Button variant="ghost" onClick={stopWaiting}>停止等待</Button>}
    {(s.phase === 'ready' || s.phase === 'retry' || s.phase === 'confirm' || s.phase === 'sending') &&
      <Button block variant="secondary" onClick={flow.open} disabled={s.phase === 'sending'}>
        {s.phase === 'retry' ? '继续办理撤回' : '撤回送审'}
      </Button>}
    {(s.phase === 'retry' || s.phase === 'closed') &&
      <Button variant="ghost" onClick={() => void flow.refresh()}>重新读取</Button>}
    {s.target && (s.phase === 'confirm' || s.phase === 'sending') &&
      <WithdrawReview target={s.target} sending={s.phase === 'sending'}
        stopWaiting={stopWaiting} cancel={flow.cancel} confirm={() => void flow.confirm()} />}
  </>;
}

// 仅待一审且本版获准撤回时挂载，收尾概览和考勤整理不参与。
export function PendingWithdrawal({ activityId, runId, versionId, versionNumber }:
  Pick<Target, 'activityId' | 'runId' | 'versionId' | 'versionNumber'>) {
  const flow = useWithdrawal(activityId, runId, versionId, versionNumber);
  return flow ? <WithdrawalEntry flow={flow} /> : null;
}

export function WithdrawnNotice({ activityId, runId, versionId }: Pick<Target, 'activityId' | 'runId' | 'versionId'>) {
  const pending = useUnconfirmedWithdrawal(activityId, runId, versionId);
  return <>
    <p role="status">该版已撤回，可继续核对。</p>
    {pending && <p role="status">原操作结果待核，本次撤回请求的回执未确认。无需再次撤回。</p>}
  </>;
}
