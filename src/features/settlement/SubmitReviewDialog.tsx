import type { AppTimeSettlementRevisionDto } from '@/api/generated/app/types';
import { fmtDecimal, fmtHoursFromSeconds } from '@/lib/format';
import { Button, KeyValue, Modal } from '@/ui';
import { validAmount } from './attendance-decision';
import { useSettlementItems } from './api';
import { completeRows, validPages, useRevisionHours } from './useRevisionHours';
import { useReadRemainingPages } from './correction-snapshot';

/** 始终汇总完整的未筛选名单。分类时长按本次送审修订的秒数汇总，人工认定分优先。 */
export function SubmitReviewDialog({
  activityId,
  draftId,
  verifyDraft,
  revision,
  pointsTotal,
  busy,
  onConfirm,
  onCancel,
}: {
  activityId: string;
  draftId: string;
  verifyDraft?: () => Promise<boolean>;
  revision?: AppTimeSettlementRevisionDto;
  pointsTotal?: string | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const people = useSettlementItems(activityId, {}, true, draftId, verifyDraft);
  const hours = useRevisionHours(activityId, revision);
  const sequential = validPages(people.data?.pages);
  useReadRemainingPages({ ...people, hasNextPage: sequential && people.hasNextPage });
  const error = people.isError || hours.error;
  const reading =
    people.isFetching || (sequential && people.hasNextPage) || people.isPending || hours.reading;
  const rows = completeRows(people.data?.pages, (item) => item.identityId);
  const members = new Set(rows?.map((row) => row.member.id));
  const identities = new Set(rows?.map((row) => row.identityId));
  const cents = rows?.reduce(
    (sum, row) => sum + Math.round(Number(row.recognizedContributionPoints) * 100),
    0,
  );
  const seconds = revision
    ? hours.summary?.total
    : rows?.reduce((sum, row) => sum + Math.round(Number(row.recognizedServiceHours) * 3600), 0);
  const valid =
    !!rows &&
    rows.every(
      (row) =>
        row.member.id &&
        row.decisionCode === 'determined' &&
        validAmount(row.recognizedContributionPoints) &&
        validAmount(row.recognizedServiceHours) &&
        (revision || row.evidenceHoursLimit === undefined ||
          (row.resultCode === 'present'
            ? row.recognizedServiceHours === row.evidenceHoursLimit
            : row.evidenceHoursLimit === null && row.recognizedServiceHours === 0)),
    ) &&
    cents != null &&
    Number.isSafeInteger(cents) &&
    seconds != null &&
    Number.isSafeInteger(seconds) &&
    (!revision ||
      (!!hours.summary &&
        [...hours.summary.byPerson.keys()].every((id) => identities.has(id)) &&
        pointsTotal != null &&
        Math.round(Number(pointsTotal) * 100) === cents));
  const retry = () => {
    void people.refetch();
    if (revision) void hours.refetch();
  };
  return (
    <Modal
      open
      title="核对后提交审核"
      onClose={() => {
        if (!busy) onCancel();
      }}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onCancel}>
            返回核对
          </Button>
          {error || (!reading && !valid) ? (
            <Button variant="secondary" onClick={retry}>
              重新读取
            </Button>
          ) : (
            <Button loading={busy} disabled={!valid || reading} onClick={onConfirm}>
              确认提交审核
            </Button>
          )}
        </>
      }
    >
      {error ? (
        <p role="alert">未能读全本次结果，请重新读取后核对。</p>
      ) : reading ? (
        <p role="status">正在核对全部人员和时长…</p>
      ) : !valid ? (
        <p role="alert">人员结果或时长还没对齐，请返回核对打卡记录和草稿后再提交。</p>
      ) : (
        <div className="space-y-3">
          <KeyValue
            items={[
              { label: '结算人数', value: `${members.size} 人（${rows.length} 人次）` },
              { label: '总时长', value: `${fmtHoursFromSeconds(seconds)} 小时` },
              ...(hours.summary && hours.summary.volunteerSeconds < hours.summary.total
                ? [
                    {
                      label: '其中志愿服务',
                      value: `${fmtHoursFromSeconds(hours.summary.volunteerSeconds)} 小时`,
                    },
                  ]
                : []),
              { label: '贡献分合计', value: `${fmtDecimal(cents / 100)} 分` },
            ]}
          />
          <p className="text-sm text-ink-2">
            提交后由另外两人分别初审、终审，审核期间不能修改。实际入账分数按每日上限计算。
          </p>
        </div>
      )}
    </Modal>
  );
}
