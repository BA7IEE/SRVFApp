import type { AppSettlementCloseResponseDto } from '@/api/generated/app/types';
import { labelOf } from '@/lib/labels';
import { Button, List, Sheet, StatusBadge } from '@/ui';
import { CLOSURE_CHECK } from './dict';

// 服务端只返回检查类别与数量。说明核对方向，不能据此断言具体哪笔有误。
const closureSuggestions: Partial<Record<string, string>> = {
  settlement_incomplete: '请核对终审结果，逐人检查有无漏记或混入其他活动的人员。',
  ledger_incomplete: '请逐日核对认定时长和贡献分与入账明细，并检查当日封顶分。',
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
    <Sheet open onClose={onClose} title="关账检查" description="下面的检查全部通过后才能关账。">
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
                    {result.gaps.find((gap) => gap.gapCode === gapCode)?.message}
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
