import { useEffect, useState } from 'react';
import { authBridge } from '@/api/auth-bridge';
import { readOrdinaryPaper } from './api';
import type {
  AppSettlementVersionDetailResponseDto,
  AppSettlementSealSummaryDto,
} from '@/api/generated/app/types';
import { fmtDecimal } from '@/lib/format';
import { Button, Modal } from '@/ui';
import { validAmount } from './attendance-decision';

const labels = {
  present: '到场',
  leave: '请假',
  absent: '缺席',
  cancelled: '已取消',
  not_selected: '未入选',
  waitlist_expired: '候补过期',
  review_expired: '审核过期',
  invitation_expired: '邀请过期',
  exempt: '免考勤',
  early_departure_zero: '历史提前离场清零',
};

interface Props {
  activityId: string;
  draftId: string;
  version: number;
  seal: AppSettlementSealSummaryDto;
  returnedId: string | null;
  busy: boolean;
  onRefresh: () => void;
  onCancel: () => void;
  onConfirm: (hash: string) => void;
}

function checked(data: AppSettlementVersionDetailResponseDto, p: Props) {
  const { version: v, draftConfirmation: paper } = data;
  if (
    !paper ||
    typeof paper.hash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(paper.hash) ||
    v.id !== p.draftId ||
    v.version !== p.version ||
    v.statusCode !== 'draft' ||
    !p.seal.id ||
    v.evidenceSealId !== p.seal.id ||
    v.populationRevision !== p.seal.populationRevision ||
    v.evidenceRevision !== p.seal.evidenceRevision ||
    v.workflowRevision !== p.seal.workflowRevision ||
    paper.returnedVersionId !== p.returnedId ||
    (p.returnedId === null
      ? paper.returnReason !== null
      : !p.returnedId.trim() || !paper.returnReason?.trim()) ||
    ![v.populationRevision, v.evidenceRevision, v.workflowRevision].every(Number.isSafeInteger) ||
    !Array.isArray(paper.items) ||
    !paper.items.length ||
    paper.items.length !== v.sessionParticipationCount ||
    new Set(paper.items.map((row) => row.identityId)).size !== paper.items.length ||
    new Set(paper.items.map((row) => row.member.id)).size !== v.personCount
  )
    return null;
  let hours = 0,
    points = 0;
  for (const row of paper.items) {
    if (
      !row.identityId?.trim() ||
      !row.member.id?.trim() ||
      !row.member.label?.trim() ||
      !row.member.memberNo?.trim() ||
      !row.session.id?.trim() ||
      !row.session.name?.trim() ||
      !row.session.code?.trim() ||
      !row.resultCode ||
      !Object.hasOwn(labels, row.resultCode) ||
      row.decisionCode !== 'determined' ||
      !validAmount(row.recognizedServiceHours) ||
      !validAmount(row.recognizedContributionPoints)
    )
      return null;
    hours += Math.round(Number(row.recognizedServiceHours) * 100);
    points += Math.round(Number(row.recognizedContributionPoints) * 100);
  }
  if (!Number.isSafeInteger(hours) || !Number.isSafeInteger(points)) return null;
  return { paper, hours: hours / 100, points: points / 100, count: v.personCount };
}

// 仅在弹窗内持有同一次响应。分页、搜索与历史缓存均不参与确认。
export function OrdinaryReviewDialog(props: Props) {
  const { activityId, draftId, busy, onConfirm, onCancel } = props;

  const [identity] = useState(() => authBridge.getIdentityVersion());
  const [result, setResult] = useState<ReturnType<typeof checked>>();
  const [context] = useState(props);
  useEffect(() => {
    const controller = new AbortController();
    const read = async () => {
      try {
        const data = await readOrdinaryPaper(activityId, draftId, controller.signal);
        if (!controller.signal.aborted && identity === authBridge.getIdentityVersion())
          setResult(checked(data, context));
      } catch {
        if (!controller.signal.aborted) setResult(null);
      }
    };
    void read();
    return () => controller.abort();
  }, [activityId, draftId, identity, context]);
  if (identity !== authBridge.getIdentityVersion()) return null;
  return (
    <Modal
      open
      title="核对后提交审核"
      onClose={busy ? undefined : onCancel}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onCancel}>
            返回核对
          </Button>
          {result === null ? (
            <Button disabled={busy} onClick={props.onRefresh}>
              重新读取
            </Button>
          ) : (
            result && (
              <Button
                disabled={busy}
                onClick={() => {
                  if (!busy && identity === authBridge.getIdentityVersion()) onConfirm(result.paper.hash);
                }}
              >
                确认提交审核
              </Button>
            )
          )}
        </>
      }
    >
      {result === undefined ? (
        <p role="status">正在核对整份名单，网络较慢时请稍候…</p>
      ) : !result ? (
        <p role="alert">未能读全本次结果。请检查网络和权限，重新读取后再核对。</p>
      ) : (
        <div className="space-y-3 wrap-anywhere">
          {result.paper.returnReason && <p>退回原因：{result.paper.returnReason}</p>}
          <p>
            {result.count} 人，共 {result.paper.items.length} 人次，{fmtDecimal(result.hours)} 小时，
            {fmtDecimal(result.points)} 分
          </p>
          <p>以下是整份名单，包含筛选外的队员。提交后进入一审。负责人不能改分。</p>
          {busy && <p role="status">正在核对送审状态，请勿重复提交。</p>}
          <ul
            aria-label="全部送审人次"
            tabIndex={0}
            className="max-h-[38dvh] divide-y overflow-y-auto rounded-control border border-hairline px-2 focus-visible:outline-2"
          >
            {result.paper.items.map((row, index) => (
              <li key={row.identityId} className="break-words py-2">
                <p>
                  {index + 1}. {row.member.label}（{row.member.memberNo}） · {row.session.name}（
                  {row.session.code}）
                </p>
                <p>
                  {row.resultCode && labels[row.resultCode]} ·{' '}
                  {fmtDecimal(Number(row.recognizedServiceHours))} 小时 ·{' '}
                  {fmtDecimal(Number(row.recognizedContributionPoints))} 分
                </p>
                {(row.lateFlag || row.earlyLeaveFlag) && (
                  <p>
                    {row.lateFlag && '迟到 '}
                    {row.earlyLeaveFlag && '早退'}
                  </p>
                )}
                {row.adjustmentReason && <p className="whitespace-pre-wrap">{row.adjustmentReason}</p>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}
