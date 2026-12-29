import { useState } from 'react';
import type { AppSettlementItemDto } from '@/api/generated/app/types';
import { fmtDecimal, fmtHoursFromSeconds } from '@/lib/format';
import { SETTLEMENT_RESULT, labelOf, toneOf } from '@/lib/labels';
import {
  Button,
  Card,
  Field,
  Input,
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
    ? `${item.session.name} · 现场计算 ${fmtDecimal(item.calculatedServiceHours)} 小时，需要人工认定`
    : `${item.session.name} · 认定 ${hours == null ? '—' : fmtHoursFromSeconds(Math.round(hours * 3600))} 小时 · 贡献分 ${fmtDecimal(points)}`;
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
  open,
  onSaved,
  onClose,
  activityId,
}: {
  item: AppSettlementItemDto | null;
  draftVersion: number;
  open: boolean;
  onSaved: () => void;
  onClose: () => void;
  activityId: string;
}) {
  const update = useUpdateDraftItem(activityId);
  const [resultCode, setResultCode] = useState<string>('present');
  const [hours, setHours] = useState('0');
  const [points, setPoints] = useState('0');
  const [reason, setReason] = useState('');
  const [seeded, setSeeded] = useState<string | null>(null);

  // 打开时用当前行预填一次；切换行或关掉再打开时重新预填。
  if (!item && seeded !== null) setSeeded(null);
  if (item && seeded !== item.identityId) {
    setSeeded(item.identityId);
    setResultCode(
      item.resultCode && item.resultCode !== 'early_departure_zero' ? item.resultCode : 'present',
    );
    setHours(
      String(item.recognizedServiceHours ?? item.calculatedServiceHours ?? item.evidenceHoursLimit ?? 0),
    );
    setPoints(String(item.recognizedContributionPoints ?? item.calculatedContributionPoints ?? ''));
    setReason(item.adjustmentReason ?? '');
  }

  if (!item) return null;
  const present = resultCode === 'present';
  const hoursValue = present ? Number(hours) : 0;
  const pointsValue = present ? Number(points) : 0;
  const reasonError = reason.trim().length === 0 ? '请写明认定依据' : undefined;
  const hoursError =
    present && hours.trim() === ''
      ? '请填写认定时长，零时长请填 0'
      : !Number.isFinite(hoursValue) || hoursValue < 0 || hoursValue > 999.99
        ? '认定时长需在 0 到 999.99 小时之间'
        : Number(hoursValue.toFixed(2)) !== hoursValue
          ? '认定时长最多保留两位小数'
          : item.evidenceHoursLimit === null && (hoursValue > 0 || pointsValue > 0)
            ? '没有到离时间，请先联系考勤负责人核对记录。'
            : item.evidenceHoursLimit != null && hoursValue > item.evidenceHoursLimit
              ? `最多可认定 ${item.evidenceHoursLimit} 小时`
              : undefined;
  const pointsError =
    present && points.trim() === ''
      ? '请填写认定贡献分，零分请填 0'
      : !Number.isFinite(pointsValue) || pointsValue < 0 || pointsValue > 999.99
        ? '贡献分需在 0 到 999.99 之间'
        : Number(pointsValue.toFixed(2)) !== pointsValue
          ? '贡献分最多保留两位小数'
          : undefined;
  const invalid = !!reasonError || !!hoursError || !!pointsError;

  const fillCalculated = () => {
    setResultCode('present');
    setHours(String(item.calculatedServiceHours ?? item.evidenceHoursLimit ?? 0));
    setPoints(String(item.calculatedContributionPoints ?? ''));
  };
  const submit = () => {
    if (invalid) return;
    update.mutate(
      {
        identityId: item.identityId,
        body: {
          expectedDraftVersion: draftVersion,
          resultCode: resultCode as (typeof EDITABLE_RESULT_CODES)[number],
          recognizedServiceHours: Math.round(hoursValue * 100) / 100,
          recognizedContributionPoints: Math.round(pointsValue * 100) / 100,
          reason: reason.trim(),
        },
      },
      { onSuccess: onSaved },
    );
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={item.member.label}
      description={`${item.session.name} · 草稿 第 ${draftVersion} 版`}
      footer={
        <SettlementActions onCancel={onClose} busy={update.isPending}>
          <Button variant="primary" block onClick={submit} loading={update.isPending} disabled={invalid}>
            保存认定
          </Button>
        </SettlementActions>
      }
    >
      <div className="space-y-4">
        <Card className="bg-surface-2">
          <KeyValue
            items={[
              { label: '现场计算服务时长', value: `${fmtDecimal(item.calculatedServiceHours)} 小时` },
              { label: '系统建议贡献分', value: fmtDecimal(item.calculatedContributionPoints) },
            ]}
          />
          <Button
            variant="ghost"
            size="sm"
            className="mt-2"
            onClick={fillCalculated}
            disabled={item.calculatedContributionPoints == null}
          >
            按现场计算值填入
          </Button>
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
        <Field
          label="认定服务时长（小时）"
          htmlFor="item-hours"
          required={present}
          error={hoursError}
          hint={present ? '可以按现场记录调整，最多两位小数' : '非到场结果的时长记 0'}
        >
          <Input
            id="item-hours"
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0"
            max="999.99"
            value={present ? hours : '0'}
            disabled={!present}
            invalid={!!hoursError}
            onChange={(event) => setHours(event.target.value)}
          />
        </Field>
        <Field
          label="认定贡献分"
          htmlFor="item-points"
          required={present}
          error={pointsError}
          hint={present ? undefined : '非到场结果的贡献分记 0'}
        >
          <Input
            id="item-points"
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0"
            max="999.99"
            value={present ? points : '0'}
            disabled={!present}
            invalid={!!pointsError}
            onChange={(event) => setPoints(event.target.value)}
          />
        </Field>
        <Field
          label="认定依据"
          htmlFor="item-reason"
          required
          error={reasonError}
          hint="审核人会看到这段认定依据，请写明实际情况。"
        >
          <Textarea
            id="item-reason"
            maxLength={500}
            value={reason}
            invalid={!!reasonError}
            placeholder="例如：重复签到，按首次签到与末次签退认定"
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
      </div>
    </Sheet>
  );
}
