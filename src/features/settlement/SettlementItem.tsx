import { authBridge } from '@/api/auth-bridge';
import {
  attendanceDecision,
  missingRule,
  ruleAdvice,
  validAmount,
  type DecisionScope,
} from './attendance-decision';
import { isUncertainSave } from '@/features/manage-people/preparation-receipts';
import { errorMessage } from '@/api/errors';
import { useRef, useState } from 'react';
import type { AppSettlementItemDto } from '@/api/generated/app/types';
import { fmtDecimal, fmtHoursFromSeconds } from '@/lib/format';
import { SETTLEMENT_RESULT, labelOf, toneOf } from '@/lib/labels';
import {
  Button,
  Card,
  Field,
  ButtonLink,
  KeyValue,
  ListRow,
  Select,
  Sheet,
  StatusBadge,
  Tag,
  Textarea,
} from '@/ui';
import { SettlementActions } from './SettlementActions';
import { useUpdateDraftItem } from './api';
import { EDITABLE_RESULT_CODES } from './dict';

export function ItemRow({
  item,
  classifiedSeconds,
  editable,
  onEdit,
}: {
  item: AppSettlementItemDto;
  classifiedSeconds?: number | null;
  editable: boolean;
  onEdit: () => void;
}) {
  const pending = item.decisionCode === 'pending';
  const hours =
    classifiedSeconds === undefined
      ? (item.recognizedServiceHours ?? null)
      : classifiedSeconds == null
        ? null
        : classifiedSeconds / 3600;
  const points = item.recognizedContributionPoints ?? null;
  const subtitle = pending
    ? `${item.session.name} · ${validAmount(item.evidenceHoursLimit) ? '到离记录 ' + fmtDecimal(item.evidenceHoursLimit) + ' 小时' : '需核对到离记录'}`
    : `${item.session.name} · 认定 ${hours == null ? '—' : fmtHoursFromSeconds(Math.round(hours * 3600))} 小时 · 贡献分 ${points == null ? '待核算' : fmtDecimal(points)}`;
  return (
    <div>
      <ListRow
        title={item.member.label}
        subtitle={subtitle}
        meta={
          <div className="flex flex-col items-end gap-1">
            <StatusBadge tone={pending ? 'warn' : toneOf(SETTLEMENT_RESULT, item.resultCode)}>
              {pending ? '待认定' : labelOf(SETTLEMENT_RESULT, item.resultCode)}
            </StatusBadge>
            {(item.lateFlag || item.earlyLeaveFlag) && (
              <div className="flex gap-1">
                {item.lateFlag && <Tag>迟到</Tag>}
                {item.earlyLeaveFlag && <Tag>早退</Tag>}
              </div>
            )}
          </div>
        }
        onClick={editable ? onEdit : undefined}
        className={editable ? '' : 'cursor-default'}
      />
      {!editable && item.adjustmentReason?.trim() && (
        <p className="whitespace-pre-wrap break-words px-4 pb-3 text-sm text-ink-2">
          <span className="mr-2 font-medium">认定依据</span>
          {item.adjustmentReason}
        </p>
      )}
    </div>
  );
}

/** 认定 / 调整某一个人的结果。 */
export function EditItemSheet({
  item,
  draftVersion,
  scope,
  stale,
  open,
  onSaved,
  onClose,
  activityId,
}: {
  item: AppSettlementItemDto | null;
  draftVersion: number;
  scope: DecisionScope;
  stale: boolean;
  open: boolean;
  onSaved: () => void;
  onClose: () => void;
  activityId: string;
}) {
  const update = useUpdateDraftItem(activityId, scope, item);
  const [resultCode, setResultCode] = useState<string>(
    item?.resultCode && item.resultCode !== 'early_departure_zero' ? item.resultCode : 'present',
  );
  const sending = useRef(false);
  const [reason, setReason] = useState('');
  if (!item) return null;
  const decision = attendanceDecision(item, resultCode, scope);
  const blocked = update.isError && missingRule(update.error);
  const uncertain = update.isError && isUncertainSave(update.error);
  const reasonError = reason.trim().length === 0 ? '请写明认定依据' : undefined;
  const invalid = blocked || stale || uncertain || !!reasonError || !decision.values || update.isPending;
  const submit = () => {
    if (scope.identity !== authBridge.getIdentityVersion()) {
      onClose();
      return;
    }
    if (invalid || !decision.values) return;
    if (sending.current) return;
    sending.current = true;
    update.mutate(
      {
        identityId: item.identityId,
        body: {
          expectedDraftVersion: draftVersion,
          resultCode: resultCode as (typeof EDITABLE_RESULT_CODES)[number],
          ...decision.values,
          reason: reason.trim(),
        },
      },
      {
        onSuccess: onSaved,
        onSettled: () => {
          sending.current = false;
        },
      },
    );
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={item.member.label}
      description={`${item.session.name} · 草稿 第 ${draftVersion} 版`}
      footer={
        <div className="w-full space-y-2">
          {update.isError && (
            <p role="alert">
              {uncertain
                ? '保存结果还不确定，请关闭后刷新名单核对，不要重复提交。'
                : blocked
                  ? ruleAdvice
                  : errorMessage(update.error)}
            </p>
          )}
          <SettlementActions onCancel={onClose} busy={update.isPending}>
            <Button variant="primary" block onClick={submit} loading={update.isPending} disabled={invalid}>
              保存认定
            </Button>
          </SettlementActions>
        </div>
      }
    >
      <div className="space-y-4">
        <Card className="bg-surface-2">
          <KeyValue
            items={[
              {
                label: '签到至签退',
                value: validAmount(item.evidenceHoursLimit)
                  ? fmtDecimal(item.evidenceHoursLimit) + ' 小时'
                  : '待核对',
              },
              {
                label: '当前认定时长',
                value:
                  item.decisionCode === 'pending' || !validAmount(item.recognizedServiceHours)
                    ? '待确认'
                    : fmtDecimal(item.recognizedServiceHours) + ' 小时',
              },
              {
                label: '贡献分',
                value:
                  (!scope.ordinary || item.decisionCode !== 'pending') &&
                  validAmount(item.recognizedContributionPoints)
                    ? fmtDecimal(item.recognizedContributionPoints) + ' 分'
                    : '待核算',
              },
            ]}
          />
          <p className="mt-2 text-sm text-ink-2">时长按实际到离计算。贡献分由行政外联部审核核定。</p>
          {item.resultCode === 'present' &&
            validAmount(item.evidenceHoursLimit) &&
            validAmount(item.recognizedServiceHours) &&
            item.evidenceHoursLimit !== item.recognizedServiceHours && (
              <p className="mt-2 text-sm">认定时长与当前到离不一致，请核实打卡记录后再保存。</p>
            )}
          {item.adjustmentReason && (
            <p className="mt-2 break-words text-sm">上次依据 · {item.adjustmentReason}</p>
          )}
          <ButtonLink variant="ghost" to={`/manage/activities/${activityId}/onsite?tab=records`}>
            查看打卡记录
          </ButtonLink>
        </Card>
        <Field label="结算结果" htmlFor="item-result" required>
          <Select id="item-result" value={resultCode} onChange={(event) => setResultCode(event.target.value)}>
            {EDITABLE_RESULT_CODES.map((code) => (
              <option key={code} value={code}>
                {labelOf(SETTLEMENT_RESULT, code)}
              </option>
            ))}
          </Select>
        </Field>
        {decision.problem && (
          <p role="alert" className="text-sm text-warn">
            {decision.problem}
          </p>
        )}
        {stale && <p role="alert">请关闭后重新核对当前名单。</p>}
        <Field
          label="认定依据"
          htmlFor="item-reason"
          required
          error={reason ? reasonError : undefined}
          hint="审核人会看到这段认定依据，请写明实际情况。"
        >
          <Textarea
            id="item-reason"
            maxLength={500}
            value={reason}
            invalid={!!reason && !!reasonError}
            placeholder="例如，已核对纸质签到表"
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
      </div>
    </Sheet>
  );
}
