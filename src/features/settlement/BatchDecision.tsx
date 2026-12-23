import { useState } from 'react';
import { errorMessage } from '@/api/errors';
import { isUncertainSave } from '@/features/manage-people/preparation-receipts';
import type { AppSettlementItemDto } from '@/api/generated/app/types';
import { Button, Card, Checkbox, Field, Input, Sheet, Textarea } from '@/ui';
import { useUpdateDraftItems } from './api';

type Result = 'present' | 'absent';
type Numbers = { hours: string; points: string };

const limit = 200;

function proposedHours({ session: { startAt, endAt }, evidenceHoursLimit }: AppSettlementItemDto) {
  if (evidenceHoursLimit === null) return '';
  if (!startAt || !endAt) return '';
  const interval = Date.parse(endAt) - Date.parse(startAt);
  const planned = Math.round(interval / 36_000) / 100;
  return interval > 0 ? String(Math.min(planned, evidenceHoursLimit ?? planned)) : '';
}

function isValid(value: string) {
  return /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(value.trim()) && Number(value) <= 999.99;
}

interface BatchProps {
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
  const save = useUpdateDraftItems(activityId);
  // Only the roster shown on opening may be submitted. A refetch cannot add people to a decision.
  const [initial] = useState(rows);
  const [initialVersion] = useState(version);
  const [chosen, setChosen] = useState<string[]>([]);
  const [edits, setEdits] = useState<Record<string, Numbers>>({});
  const [reason, setReason] = useState('');
  const [samePoints, setSamePoints] = useState('');
  const present = result === 'present';
  const available = initial.filter((r) => !present || r.evidenceHoursLimit !== null);

  const selected = initial.filter((r) => chosen.includes(r.identityId));
  const pending = new Set(rows.map((r) => r.identityId));
  const changed = initialVersion !== version || selected.some((r) => !pending.has(r.identityId));
  const uncertain = save.isError && isUncertainSave(save.error);
  const values = (r: AppSettlementItemDto) =>
    edits[r.identityId] ?? {
      hours: proposedHours(r),
      points: String(r.calculatedContributionPoints ?? ''),
    };
  const invalid =
    !selected.length ||
    selected.length > limit ||
    !reason.trim() ||
    changed ||
    uncertain ||
    readFailed ||
    refreshing ||
    (present &&
      selected.some(
        (r) =>
          !isValid(values(r).hours) ||
          !isValid(values(r).points) ||
          Number(values(r).hours) > (r.evidenceHoursLimit ?? 999.99),
      ));
  const submit = () => {
    if (save.isPending || invalid) return;
    save.mutate(
      {
        expectedDraftVersion: version,
        reason: reason.trim(),
        items: selected.map((r) => ({
          identityId: r.identityId,
          resultCode: result,
          recognizedServiceHours: present ? Number(values(r).hours) : 0,
          recognizedContributionPoints: present ? Number(values(r).points) : 0,
        })),
      },
      { onSuccess: close },
    );
  };
  const setNumbers = (r: AppSettlementItemDto, field: keyof Numbers, input: string) => {
    save.reset();
    setEdits({ ...edits, [r.identityId]: { ...values(r), [field]: input } });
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
          ? '先填场次计划时长，最多填到已核对的时长。请逐人核对时长和贡献分。'
          : '选中的人次将按缺席认定，时长和贡献分都记为 0。'
      }
      footer={
        <div className="grid w-full grid-cols-2 gap-3">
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
      <fieldset className="min-w-0 space-y-4" disabled={save.isPending || readFailed || uncertain}>
        {present && available.length !== initial.length && (
          <p className="text-sm text-warn">
            没有到离时间的人员不能批量认定到场。请联系考勤负责人核对记录，确实未到场的请标记缺席。
          </p>
        )}
        {available.length <= limit ? (
          <Checkbox
            label="全选下列待认定人员"
            disabled={!available.length}
            checked={available.length > 0 && selected.length === available.length}
            onChange={(on) => {
              save.reset();
              setChosen(on ? available.map((r) => r.identityId) : []);
            }}
          />
        ) : (
          <p>每次最多认定 {limit} 人次，请分批勾选。</p>
        )}
        {present && (
          <div className="flex items-end gap-2">
            <Field label="统一填写贡献分" htmlFor="batch-points">
              <Input
                inputMode="decimal"
                id="batch-points"
                value={samePoints}
                placeholder="可选"
                onChange={(event) => setSamePoints(event.target.value)}
              />
            </Field>
            <Button
              variant="secondary"
              className="shrink-0"
              disabled={!selected.length || !isValid(samePoints)}
              onClick={() => {
                save.reset();
                setEdits({
                  ...edits,
                  ...Object.fromEntries(
                    selected.map((r) => [r.identityId, { ...values(r), points: samePoints }]),
                  ),
                });
              }}
            >
              填给选中人
            </Button>
          </div>
        )}
        {initial.map((r) => {
          const id = r.identityId;
          const checked = chosen.includes(id);
          const { hours, points } = values(r);
          return (
            <div key={id} className="space-y-2 border-t border-hairline pt-3">
              <Checkbox
                label={r.member.label}
                description={r.session.name}
                checked={checked}
                disabled={
                  (present && r.evidenceHoursLimit === null) ||
                  (!checked && (selected.length >= limit || !pending.has(id)))
                }
                onChange={(on) => {
                  save.reset();
                  setChosen(on ? [...chosen, id] : chosen.filter((v) => v !== id));
                }}
              />
              {checked && present && (
                <div className="grid grid-cols-2 gap-3">
                  <Field
                    label="认定时长（小时）"
                    htmlFor={`hours-${id}`}
                    required
                    error={
                      !isValid(hours)
                        ? '请填 0 到 999.99，最多两位小数'
                        : r.evidenceHoursLimit != null && Number(hours) > r.evidenceHoursLimit
                          ? `最多可认定 ${r.evidenceHoursLimit} 小时`
                          : undefined
                    }
                  >
                    <Input
                      inputMode="decimal"
                      id={`hours-${id}`}
                      value={hours}
                      onChange={(event) => setNumbers(r, 'hours', event.target.value)}
                    />
                  </Field>
                  <Field
                    label="认定贡献分"
                    htmlFor={`points-${id}`}
                    required
                    error={isValid(points) ? undefined : '请填 0 到 999.99，零分请填 0'}
                  >
                    <Input
                      inputMode="decimal"
                      id={`points-${id}`}
                      value={points}
                      onChange={(event) => setNumbers(r, 'points', event.target.value)}
                    />
                  </Field>
                </div>
              )}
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
        {save.isError && (
          <p role="alert" className="text-danger">
            {uncertain ? '保存结果暂时无法确认，请关闭后重新核对待认定名单。' : errorMessage(save.error)}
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
