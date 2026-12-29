import type { ReactNode } from 'react';
import { Check, Minus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button, ButtonLink, Card } from '@/ui';
import { asText } from '@/lib/nullable';
import { useEndingWorkbench, useManagedActivity } from '@/features/manage/api';
import { useSettlementVersion } from './api';

const steps = [
  ['考勤', '核对考勤并锁定'],
  ['核定', '核对每人结果'],
  ['送审', '提交审核'],
  ['结算', '完成结算发时长'],
  ['完结', '完结开放评价'],
] as const;

export type GuideStep = 1 | 2 | 3 | 4 | 5;

export interface CloseoutGuide {
  step: GuideStep;
  message: string;
  action?: { label: string; run: (() => void) | string; disabled?: boolean; loading?: boolean };
  finished?: boolean;
  terminated?: boolean;
}

function ReturnReason({ activityId, versionId }: { activityId: string; versionId: string }) {
  const query = useSettlementVersion(activityId, versionId);
  const version = query.data?.version;
  const reason = version?.id === versionId ? asText(version.returnReason) : null;
  return (
    <div className="rounded-control bg-warn-tint px-3 py-2 text-sm text-warn-ink" role="alert">
      <p className="font-medium">审核已退回</p>
      {query.isError ? (
        <Button variant="ghost" onClick={() => void query.refetch()}>
          重新读取退回原因
        </Button>
      ) : (
        <p className="whitespace-pre-wrap wrap-anywhere">
          {query.isPending
            ? '正在读取退回原因…'
            : reason?.trim() || '审核人未填写退回原因，请联系审核人核对。'}
        </p>
      )}
    </div>
  );
}

function OutcomeLink({ activityId }: { activityId: string }) {
  return (
    <Link className="block min-h-11 py-3 text-sm text-navy" to={`/manage/activities/${activityId}/outcomes`}>
      这场活动还有成果待填写或确认，去处理
    </Link>
  );
}

// 从收尾页直接完结时，只有当前活动详情确认可读后才查询成果。
function CompletedOutcome({ activityId }: { activityId: string }) {
  const detail = useManagedActivity(activityId, true);
  const allowed =
    detail.isSuccess &&
    detail.isFetchedAfterMount &&
    !detail.isFetching &&
    detail.data.activity.id === activityId &&
    detail.data.activity.statusCode === 'completed' &&
    detail.data.canReadEndingWorkbench === true;
  const ending = useEndingWorkbench(activityId, allowed);
  if (
    !allowed ||
    !ending.isSuccess ||
    ending.data.activityId !== activityId ||
    ending.data.metricRequirementCode !== 'required' ||
    (ending.data.currentConfirmed && !ending.data.pendingDraft)
  )
    return null;
  return <OutcomeLink activityId={activityId} />;
}

export function CloseoutGuideCard({
  activityId,
  guide,
  returnedVersionId,
  outcomeDue,
  children,
}: {
  activityId: string;
  guide: CloseoutGuide;
  returnedVersionId?: string;
  outcomeDue?: boolean;
  children?: ReactNode;
}) {
  const { step, message, action, finished, terminated } = guide;
  return (
    <Card id="closeout-guide" role="region" aria-label="活动收尾" tabIndex={-1} className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-md font-semibold text-ink">{finished ? '收尾已完成' : '收尾进度'}</h2>
        <span className={finished ? 'text-sm text-ok-ink' : 'text-sm text-navy tabular'}>
          {finished ? (terminated ? '已提前终止' : '已完结') : `第 ${step} / 5 步`}
        </span>
      </div>
      <ol className="grid grid-cols-5" aria-label="收尾进度">
        {steps.map(([label, meaning], index) => {
          const number = index + 1;
          const skipped = number === 5 && !!terminated;
          const done = (finished || number < step) && !skipped;
          const current = number === step && !finished && !skipped;
          return (
            <li
              key={label}
              aria-current={current ? 'step' : undefined}
              aria-label={`${number} ${meaning}，${skipped ? '无需完结' : done ? '已完成' : current ? '当前步骤' : '待处理'}`}
              title={skipped ? '无需完结' : meaning}
              className="relative flex min-w-0 flex-col items-center gap-1 text-center"
            >
              {number < 5 && (
                <span
                  aria-hidden
                  className={`absolute left-[calc(50%+14px)] top-3 h-0.5 w-[calc(100%-28px)] ${done ? 'bg-ok' : 'bg-hairline'}`}
                />
              )}
              <span
                className={`flex size-6 items-center justify-center rounded-full text-sm font-semibold tabular ${current ? 'bg-brand text-white' : done ? 'bg-ok-tint text-ok-ink' : 'bg-surface-3 text-ink-2'}`}
              >
                {skipped ? <Minus size={14} /> : done ? <Check size={15} strokeWidth={2.5} /> : number}
              </span>
              <span className={`text-xs leading-4 ${current ? 'font-semibold text-navy' : 'text-ink-2'}`}>
                {skipped ? '跳过' : label}
              </span>
            </li>
          );
        })}
      </ol>
      {returnedVersionId && <ReturnReason activityId={activityId} versionId={returnedVersionId} />}
      <p role="status" className="text-base leading-relaxed text-ink">
        {message}
      </p>
      {children}
      {action &&
        (typeof action.run === 'string' ? (
          <ButtonLink variant="ghost" className="px-0 text-navy" to={action.run}>
            {action.label}
          </ButtonLink>
        ) : (
          <Button block onClick={action.run} disabled={action.disabled} loading={action.loading}>
            {action.label}
          </Button>
        ))}
      {finished &&
        !terminated &&
        (outcomeDue === undefined ? (
          <CompletedOutcome activityId={activityId} />
        ) : (
          outcomeDue && <OutcomeLink activityId={activityId} />
        ))}
    </Card>
  );
}
