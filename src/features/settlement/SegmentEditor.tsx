import { useState } from 'react';
import { labelOf, TIME_CATEGORY } from '@/lib/labels';
import { Button, Card, Field, Input, Select, Sheet, SkeletonList, Textarea } from '@/ui';
import { SettlementActions } from './SettlementActions';
import type { CorrectionSubmitVars } from './api';
import {
  beijingInput, editBoundary, fromBeijingInput, planSegments, prettyInstant,
  type SegmentContext, type SegmentEdit, type verifySegments,
} from './segment-correction';

type Verified = NonNullable<ReturnType<typeof verifySegments>>;

function Slices({ edit }: { edit: SegmentEdit }) {
  return (
    <ul className="space-y-1 text-sm text-ink-2">
      {edit.slices.map((s,i) => (
        <li key={i}>
          {labelOf(TIME_CATEGORY, s.categoryCode)} · {prettyInstant(s.startAt)} 至 {prettyInstant(s.endAt)}
        </li>
      ))}
    </ul>
  );
}

export function SegmentComparison({ verified, label }: { verified: Verified; label: string }) {
  return (
    <Card className="mb-2 space-y-3">
      <p className="break-words font-medium text-ink">{label}</p>
      {verified.plan.changes.map(({ i, edit, source }) => (
        <div key={source.segmentKey} className="space-y-1">
          <h4 className="text-sm font-medium text-ink">第 {i+1} 段 · {source.allocation.recognitionModeCode === 'automatic' ? '按原政策分配' : '按人工分配'}</h4>
          <p className="text-sm">原时段 {prettyInstant(source.checkInAt)} 至 {prettyInstant(source.checkOutAt)}</p>
          <Slices edit={{...source, slices: source.allocation.slices}} />
          <p className="text-sm">更正后 {prettyInstant(edit.checkInAt)} 至 {prettyInstant(edit.checkOutAt)}</p>
          <Slices edit={edit} />
          {!!source.allocation.manualReason && <p className="text-sm text-ink-2">原分配说明 · {source.allocation.manualReason}</p>}
          {source.allocation.evidence.length > 0 && <p className="text-sm text-ink-2">沿用原证明照片 {source.allocation.evidence.length} 份</p>}
        </div>
      ))}
      <p className="whitespace-pre-wrap break-words text-sm text-ink-2">更正依据 · {verified.changeReason}</p>
    </Card>
  );
}

function InstantInput({ id, label, value, update }: {
  id: string; label: string; value: string; update: (value: string) => void;
}) {
  return (
    <Field label={label} htmlFor={id}>
      <Input id={id} type="datetime-local" step="0.001" value={beijingInput(value)}
        onChange={event => update(fromBeijingInput(event.target.value))} />
    </Field>
  );
}

export function SegmentEditor({ context, available, loading, targets, identityId, onChoose, prior, onSubmit, pending, onClose, onRetry }: {
  context: SegmentContext | null;
  available: boolean;
  loading: boolean;
  targets: {id: string; label: string}[];
  identityId: string;
  onChoose: (id: string) => void;
  prior: { verified: Verified; reason: string; attachmentIds: string[] } | null;
  onSubmit: (input: CorrectionSubmitVars) => void;
  pending: boolean;
  onClose: () => void;
  onRetry: () => void;
}) {
  const [draft, setDraft] = useState<{ stamp: string; edits: SegmentEdit[] } | null>(null);
  const [reason, setReason] = useState(prior?.reason ?? '');
  const [basis, setBasis] = useState(prior?.verified.changeReason ?? '');
  const stamp = context ? JSON.stringify(context.sources.map(s => [
    s.allocation.sourceSegmentId, s.allocation.allocationRevisionId,
  ])) : '';
  const edits = draft?.edits ?? prior?.verified.edits ?? context?.original ?? [];
  const changedDuringEdit = !!draft && !!stamp && stamp !== draft.stamp;
  const plan = available && !changedDuringEdit && !loading && context ? planSegments(context, edits, basis) : null;
  const ready = !!plan?.requestedChangeJson && !!reason.trim() && !!basis.trim() && !pending;
  const patch = (i: number, value: SegmentEdit) => {
    setDraft({ stamp, edits: edits.map((row,index) => index === i ? value : row) });
  };
  return (
    <Sheet
      open
      title={prior ? '重新提交逐段更正' : '发起逐段更正'}
      description={prior ? '重提后，原申请作废，生成一张新的待审申请。' : '按北京时间修改实际时段，保留已核定的贡献分。'}
      onClose={() => { if (!pending) onClose(); }}
      footer={
        <SettlementActions onCancel={onClose} busy={pending}>
          <Button variant="primary" block loading={pending} disabled={!ready}
            onClick={() => {
              if (!ready || !plan?.requestedChangeJson) return;
              onSubmit({
                participationIdentityId: identityId, requestTypeCode: 'time',
                reason: reason.trim(), requestedChangeJson: plan.requestedChangeJson,
                ...(prior?.attachmentIds.length ? { attachmentIds: prior.attachmentIds } : {}),
              });
            }}>
            {prior ? '确认重新提交' : '提交逐段更正'}
          </Button>
        </SettlementActions>
      }
    >
      <div className="space-y-4">
        <Field label="队员和场次" htmlFor="segment-target">
          <Select id="segment-target" value={identityId} disabled={!!prior || pending || !!draft}
            onChange={event => onChoose(event.target.value)}>
            <option value="">请选择队员和场次</option>
            {targets.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
          </Select>
        </Field>
        {loading ? <SkeletonList rows={2} /> : !available || changedDuringEdit ? (
          <p role="alert" className="text-sm text-warn-ink">入账记录或时段来源有更新，暂不能提交。请关闭后按最新记录重新核对。</p>
        ) : (!targets.length || (identityId && !context)) ? (
          <div className="space-y-2">
            <p role="alert" className="text-sm text-warn-ink">未能核对该场次的完整时段、分配和入账记录。请确认负责人权限和当前入账记录。</p>
            <Button variant="secondary" onClick={onRetry}>重新核对</Button>
          </div>
        ) : context && (
          <>
            {edits.map((row,i) => {
              const src = context.sources[i], a = src.allocation;
              const manual = a.recognitionModeCode === 'manual';
              return (
                <Card key={src.segmentKey} className="space-y-3">
                  <h4 className="font-medium text-ink">第 {i+1} 段 · {manual ? '人工分配' : '按原政策分配'}</h4>
                  <p className="text-sm text-ink-2">原时段 {prettyInstant(src.checkInAt)} 至 {prettyInstant(src.checkOutAt)}</p>
                  <Slices edit={context.original[i]} />
                  <InstantInput id={`segment-${i}-start`} label="更正后签到" value={row.checkInAt}
                    update={v => patch(i,editBoundary(src,row,'checkInAt',v))} />
                  <InstantInput id={`segment-${i}-end`} label="更正后签退" value={row.checkOutAt}
                    update={v => patch(i,editBoundary(src,row,'checkOutAt',v))} />
                  {manual && <p className="text-sm text-ink-2">原分配说明 · {a.manualReason}</p>}
                  {manual && a.policy.allowSplit && row.slices.map((s,j) => {
                    const change = (value: typeof s) => patch(i, { ...row, slices: row.slices.map((slice,k) => j === k ? value : slice) });
                    return <div className="space-y-2" key={j}>
                      <p className="text-sm">{labelOf(TIME_CATEGORY, s.categoryCode)}</p>
                      <InstantInput id={`slice-${i}-${j}-start`} label="分配开始" value={s.startAt} update={v => change({...s,startAt:v})} />
                      <InstantInput id={`slice-${i}-${j}-end`} label="分配结束" value={s.endAt} update={v => change({...s,endAt:v})} />
                    </div>;
                  })}
                  {a.evidence.length > 0 && <p className="text-sm text-ink-2">保留原证明照片 {a.evidence.length} 份</p>}
                  <Button variant="secondary" onClick={() => patch(i,context.original[i])}>恢复本段原时段</Button>
                </Card>
              );
            })}
            {plan?.error ? <p role="status" className="text-sm text-ink-2">{plan.error}</p> : plan?.after && (
              <Card className="space-y-1">
                <h4 className="font-medium text-ink">本场次时长核对</h4>
                {context.roots.map(row => <p className="text-sm text-ink-2" key={row.id}>
                  {labelOf(TIME_CATEGORY,row.categoryCode)} · {row.effectiveSeconds} 秒 → {plan.after.get(row.categoryCode)} 秒
                </p>)}
              </Card>
            )}
            <Field label="时段更正依据" htmlFor="segment-basis">
              <Textarea id="segment-basis" maxLength={500} value={basis} onChange={e => setBasis(e.target.value)} />
            </Field>
            <Field label="申请说明" htmlFor="segment-reason">
              <Textarea id="segment-reason" maxLength={1024} value={reason} onChange={e => setReason(e.target.value)} />
            </Field>
          </>
        )}
      </div>
    </Sheet>
  );
}
