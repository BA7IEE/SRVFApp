import { authBridge } from '@/api/auth-bridge';
import {
  attendanceDecision,
  missingRule,
  ruleAdvice,
  sameAttendance,
  type DecisionScope,
} from './attendance-decision';
import { useRef, useState } from 'react';
import { errorMessage } from '@/api/errors';
import { isUncertainSave } from '@/features/manage-people/preparation-receipts';
import type { AppSettlementItemDto } from '@/api/generated/app/types';
import { Button, Card, Checkbox, Field, ButtonLink, Sheet, Textarea } from '@/ui';
import { useUpdateDraftItems } from './api';

type Result = 'present' | 'absent';
const limit = 200;

interface BatchProps {
  scope: DecisionScope;
  activityId: string;
  version: number;
  rows: AppSettlementItemDto[];
  refreshing: boolean;
  hasMore: boolean;
  readFailed?: boolean;
  retry?: () => void;
}

function DecisionForm({
  activityId,
  scope,
  version,
  rows,
  refreshing,
  readFailed,
  retry,
  result,
  close,
}: BatchProps & {
  result: Result;
  close: () => void;
}) {
  const save = useUpdateDraftItems(activityId, scope, rows);
  // Only the roster shown on opening may be submitted. A refetch cannot add people to a decision.
  const [initial] = useState(rows);
  const [initialVersion] = useState(version);
  const [chosen, setChosen] = useState<string[]>([]);
  const sending = useRef(false);
  const [reason, setReason] = useState('');
  const present = result === 'present';
  const available = initial.filter((r) => attendanceDecision(r, result, scope).values);
  const current = new Map(rows.map((r) => [r.identityId, r]));
  const selected = initial.filter((r) => chosen.includes(r.identityId));
  const changed =
    initialVersion !== version || selected.some((r) => !sameAttendance(r, current.get(r.identityId)));
  const uncertain = save.isError && isUncertainSave(save.error);
  const items = selected.flatMap((r) => {
    const decision = attendanceDecision(r, result, scope);
    return decision.values ? [{ identityId: r.identityId, resultCode: result, ...decision.values }] : [];
  });
  const blocked = save.isError && missingRule(save.error);
  const invalid =
    blocked ||
    !items.length ||
    items.length !== selected.length ||
    items.length > limit ||
    !reason.trim() ||
    changed ||
    uncertain ||
    readFailed ||
    refreshing;
  const submit = () => {
    if (scope.identity !== authBridge.getIdentityVersion()) {
      close();
      return;
    }
    if (save.isPending || invalid) return;
    if (sending.current) return;
    sending.current = true;
    save.mutate(
      { expectedDraftVersion: version, reason: reason.trim(), items },
      {
        onSuccess: close,
        onSettled: () => {
          sending.current = false;
        },
      },
    );
  };
  return (
    <Sheet
      open
      onClose={() => {
        if (!save.isPending) close();
      }}
      title={present ? '批量认定到场' : '批量标记缺席'}
      description={
        present
          ? '请逐人核对实际到离。时长由系统计算，贡献分由行政外联部审核核定。'
          : '逐人勾选已核实缺席的队员。请假请在个人认定中选择「请假」，待核实的先不勾选。'
      }
      footer={
        <div className="grid w-full grid-cols-2 gap-3">
          {save.isError && (
            <p role="alert" className="col-span-2 text-sm text-danger">
              {uncertain
                ? '保存结果暂时无法确认，请关闭后重新核对待认定名单。'
                : blocked
                  ? ruleAdvice
                  : errorMessage(save.error)}
            </p>
          )}
          <Button variant="secondary" onClick={close} disabled={save.isPending} block>
            取消
          </Button>
          <Button variant="primary" onClick={submit} disabled={invalid} loading={save.isPending} block>
            保存 {selected.length} 人次
          </Button>
        </div>
      }
    >
      {readFailed && (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-danger">
            名单读取失败，已保留填写的内容。请先核对保存结果，别重复提交。
          </p>
          <Button variant="secondary" disabled={refreshing} onClick={retry}>
            重新读取待认定名单
          </Button>
        </div>
      )}
      <fieldset className="min-w-0 space-y-4" disabled={save.isPending || readFailed || uncertain || blocked}>
        {available.length !== initial.length && (
          <ButtonLink variant="ghost" to={`/manage/activities/${activityId}/onsite?tab=records`}>
            查看打卡记录
          </ButtonLink>
        )}
        {present && available.length <= limit && (
          <Checkbox
            label="全选下列待认定人员"
            disabled={!available.length}
            checked={available.length > 0 && selected.length === available.length}
            onChange={(on) => {
              save.reset();
              setChosen(on ? available.map((r) => r.identityId) : []);
            }}
          />
        )}
        {available.length > limit && (
          <p>每次最多认定 {limit} 人次，请分批勾选。</p>
        )}
        {initial.map((r) => {
          const id = r.identityId;
          const checked = chosen.includes(id);
          const { values, problem } = attendanceDecision(r, result, scope);
          return (
            <div key={id} className="space-y-2 border-t border-hairline pt-3">
              <Checkbox
                label={r.member.label}
                description={
                  problem || !values
                    ? r.session.name
                    : r.session.name +
                      ' · ' +
                      values.recognizedServiceHours +
                      ' 小时' +
                      (!scope.ordinary && 'recognizedContributionPoints' in values
                        ? ' · ' + values.recognizedContributionPoints + ' 分'
                        : present
                          ? ' · 贡献分待核算'
                          : '')
                }
                checked={checked}
                disabled={
                  !values || (!checked && (selected.length >= limit || !sameAttendance(r, current.get(id))))
                }
                onChange={(on) => {
                  save.reset();
                  setChosen(on ? [...chosen, id] : chosen.filter((v) => v !== id));
                }}
              />
              {problem && <p className="text-sm text-warn">{problem}</p>}
            </div>
          );
        })}
        <Field label="认定依据" htmlFor="batch-reason" required>
          <Textarea
            id="batch-reason"
            maxLength={500}
            rows={2}
            placeholder="说明这批人员的认定依据，如核对纸质签到表"
            value={reason}
            onChange={(event) => {
              save.reset();
              setReason(event.target.value);
            }}
          />
        </Field>
        {changed && (
          <p role="alert" className="text-danger">
            名单已变化，请取消后重新核对待认定人员。
          </p>
        )}
      </fieldset>
    </Sheet>
  );
}

export function BatchDecision(props: BatchProps) {
  const [result, setResult] = useState<Result>();
  if ((!props.rows.length || props.readFailed) && !result) return null;
  return (
    <Card className="space-y-3">
      <p className="text-sm text-ink-2">
        只处理当前列表已加载的 {props.rows.length} 个待认定人次。
        {props.hasMore ? '点「加载更多」后可继续选择。' : ''}
      </p>
      <div className="grid grid-cols-2 gap-2">
        <Button
          variant="secondary"
          disabled={props.refreshing || props.readFailed}
          onClick={() => setResult('present')}
        >
          批量认定到场
        </Button>
        <Button
          variant="secondary"
          disabled={props.refreshing || props.readFailed}
          onClick={() => setResult('absent')}
        >
          批量标记缺席
        </Button>
      </div>
      {result && <DecisionForm {...props} result={result} close={() => setResult(undefined)} />}
    </Card>
  );
}
