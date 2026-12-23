import type { AppSettlementCloseResponseDto } from '@/api/generated/app/types';
import { labelOf } from '@/lib/labels';
import { Button, List, Sheet, StatusBadge } from '@/ui';
import { CLOSURE_CHECK } from './dict';

// 服务端只返回检查类别与数量。说明核对方向，不能据此断言具体哪笔有误。
const closureReasons: Record<string, string> = {
  execution_not_ended: '活动还没有结束，请先核对活动状态。',
  evidence_not_sealed: '考勤还没有锁定，或锁定后有变化，请重新核对。',
  pending_work_exists: '还有事项没处理完，请先办完待办事项。',
  participation_unresolved: '还有人的报名或参加情况没有确认，请核对名单。',
  settlement_incomplete: '结算名单和实际参加情况还没对上。',
  result_inconsistent: '结算结果和考勤记录不一致，请逐一核对。',
  ledger_incomplete: '时长或贡献分的入账记录还没核对一致。',
  closure_already_active: '已有生效的结算结果，请刷新查看，避免重复操作。',
};

const closureSuggestions: Partial<Record<string, string>> = {
  settlement_incomplete: '请对照终审结果，逐人检查有没有漏记，或把其他活动的队员算了进来。',
  ledger_incomplete: '请按天核对时长和贡献分的入账明细，注意每天的积分上限。',
};

/** 关账闸门结果：八类检查逐条列出，没过的写明原因。 */
export function CloseGateSheet({
  result,
  actionFor,
  onClose,
}: {
  result: AppSettlementCloseResponseDto | null;
  actionFor: (code: string) => { label: string; run: () => void };
  onClose: () => void;
}) {
  if (!result) return null;
  return (
    <Sheet open onClose={onClose} title="结算前检查" description="下面的检查全部通过后才能完成结算。">
      <List>
        {result.checks.map(({ gapCode, passed, count }) => {
          const action = actionFor(gapCode);
          // 长原因和操作都要完整可见，不能放进截断为三行的副标题。
          return (
            <div className="space-y-2 px-4 py-3" key={gapCode}>
              <div className="flex items-center justify-between gap-3">
                <p className="font-medium">{labelOf(CLOSURE_CHECK, gapCode)}</p>
                <StatusBadge tone={passed ? 'ok' : 'danger'}>{passed ? '通过' : `${count} 项`}</StatusBadge>
              </div>
              {!passed && (
                <>
                  <p className="wrap-anywhere text-sm text-ink-2">
                    {closureReasons[gapCode] ?? '这项检查还没通过，请刷新核对后再试。'}
                  </p>
                  {closureSuggestions[gapCode] && <p className="text-sm">{closureSuggestions[gapCode]}</p>}
                  <Button
                    variant="secondary"
                    onClick={() => {
                      onClose();
                      action.run();
                    }}
                  >
                    {action.label}
                  </Button>
                </>
              )}
            </div>
          );
        })}
      </List>
    </Sheet>
  );
}
