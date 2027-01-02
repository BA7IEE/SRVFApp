import { useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ChevronRight, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import type { AppMyInsuranceDto } from '@/api/generated/app/types';
import { errorMessage, isApiError } from '@/api/errors';
import { cn } from '@/lib/cn';
import { beijingDay, bj } from '@/lib/format';
import type { Tone } from '@/lib/labels';
import { asText, textOf } from '@/lib/nullable';
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  KeyValue,
  List,
  LoadMore,
  Sheet,
  SkeletonList,
  StatusBadge,
  TopBar,
} from '@/ui';
import { insuranceReturnPath } from './insurance-navigation';
import { useCreateInsurance, useDeleteInsurance, useInsurances, useUpdateInsurance } from './api';

interface DisplayState {
  tone: Tone;
  label: string;
  hint: string;
}

/** 只有日期的保单字段已经是北京日，不能按设备时区再解释一次。 */
function insuranceDay(value: string): string {
  return value.length === 10 ? value : beijingDay(value);
}

function displayState(item: AppMyInsuranceDto): DisplayState {
  if (item.reviewStatusCode === 'pending')
    return { tone: 'warn', label: '审核中', hint: '请在活动报名页查看保险是否符合要求' };
  if (item.reviewStatusCode === 'rejected')
    return { tone: 'danger', label: '未通过', hint: '请核对保单信息后重新提交' };
  if (item.reviewStatusCode !== 'verified') {
    return { tone: 'neutral', label: '核验状态待确认', hint: '' };
  }
  const today = bj().startOf('day');
  const start = asText(item.coverageStart);
  const startDay = start ? insuranceDay(start) : null;
  if (startDay && startDay > today.format('YYYY-MM-DD')) {
    return { tone: 'neutral', label: '未生效', hint: `${startDay} 起保` };
  }
  const end = asText(item.coverageEnd);
  const days = end
    ? bj(new Date(insuranceDay(end)))
        .startOf('day')
        .diff(today, 'day')
    : 0;
  if (days < 0) return { tone: 'neutral', label: '已过期', hint: `已过期 ${-days} 天，不再用于报名` };
  if (days <= 30) return { tone: 'warn', label: '即将到期', hint: `${days} 天后到期` };
  return { tone: 'ok', label: '有效', hint: `${days} 天后到期` };
}

/** 只在打开时挂载：表单初值直接来自 editing，关闭即丢弃输入与上次的错误。 */
function InsuranceForm({
  editing,
  onClose,
  onStale,
}: {
  editing: AppMyInsuranceDto | null;
  onClose: () => void;
  /** 版本冲突：列表里的记录已经过期，重新读取。 */
  onStale: () => void;
}) {
  const create = useCreateInsurance();
  const update = useUpdateInsurance();
  const [insurerName, setInsurerName] = useState(editing?.insurerName ?? '');
  const [policyNumber, setPolicyNumber] = useState(editing?.policyNumber ?? '');
  const startInput = useRef<HTMLInputElement>(null);
  const [coverageStart, setCoverageStart] = useState(
    editing ? (asText(editing.coverageStart)?.slice(0, 10) ?? '') : '',
  );
  const [coverageEnd, setCoverageEnd] = useState(editing ? textOf(editing.coverageEnd).slice(0, 10) : '');
  const [error, setError] = useState<string | undefined>();

  const saving = create.isPending || update.isPending;
  const failure = create.error ?? update.error;

  const validate = (): string | undefined => {
    if (!insurerName.trim()) return '请填写保险公司';
    if (!policyNumber.trim()) return '请填写保单号';
    // 原生日期控件会把无效日期也读成空串，不能把输错的起保日当成未填写。
    if (startInput.current?.validity.badInput) return '请填写有效的起保日期';
    if (!coverageEnd) return '请选择到期日期';
    if (coverageStart && coverageStart > coverageEnd) return '起保日期不能晚于到期日期';
    if (editing && asText(editing.coverageStart) && !coverageStart)
      return '起保日期提交后不能清空，请填写新的起保日期';
    return undefined;
  };

  const submit = () => {
    const message = validate();
    if (message) {
      setError(message);
      return;
    }
    setError(undefined);
    const fields = {
      insurerName: insurerName.trim(),
      policyNumber: policyNumber.trim(),
      coverageEnd,
      ...(coverageStart ? { coverageStart } : {}),
    };
    const onError = (reason: unknown) => {
      if (isApiError(reason) && reason.code === 26011) onStale();
    };
    if (editing)
      update.mutate(
        { id: editing.id, body: { expectedVersion: editing.version, ...fields } },
        { onSuccess: onClose, onError },
      );
    else create.mutate(fields, { onSuccess: onClose, onError });
  };

  return (
    <Sheet
      open
      onClose={() => {
        if (!saving) onClose();
      }}
      title={editing ? '修改保单' : '新增保险'}
      description={editing ? '修改保单信息后需要重新审核。' : '提交后请在这里查看审核进度。'}
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" block onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button variant="primary" block onClick={submit} loading={saving}>
            {editing ? '保存修改' : '提交保险'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="保险公司" htmlFor="insurance-insurer" required>
          <Input
            id="insurance-insurer"
            value={insurerName}
            maxLength={128}
            onChange={(event) => setInsurerName(event.target.value)}
            placeholder="如：中国人寿保险股份有限公司"
          />
        </Field>
        <Field label="保单号" htmlFor="insurance-policy" required>
          <Input
            id="insurance-policy"
            value={policyNumber}
            maxLength={128}
            onChange={(event) => setPolicyNumber(event.target.value)}
            placeholder="保单上的编号"
          />
        </Field>
        <Field label="起保日期" htmlFor="insurance-start" hint="可不填；填写后不能晚于到期日期">
          <Input
            ref={startInput}
            id="insurance-start"
            type="date"
            value={coverageStart}
            onChange={(event) => setCoverageStart(event.target.value)}
          />
        </Field>
        <Field label="到期日期" htmlFor="insurance-end" required>
          <Input
            id="insurance-end"
            type="date"
            value={coverageEnd}
            onChange={(event) => setCoverageEnd(event.target.value)}
          />
        </Field>
        {(error !== undefined || failure != null) && (
          <p role="alert" className="text-sm text-danger-ink">
            {error ?? errorMessage(failure)}
          </p>
        )}
      </div>
    </Sheet>
  );
}

function InsuranceRow({ item, onOpen }: { item: AppMyInsuranceDto; onOpen: () => void }) {
  const state = displayState(item);
  const start = asText(item.coverageStart);
  const end = asText(item.coverageEnd);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-start gap-3 px-4 py-3.5 text-left transition-colors active:bg-surface-2"
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-[13px] bg-surface-2 text-ink-2">
        <ShieldCheck aria-hidden size={18} strokeWidth={1.9} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-start justify-between gap-2">
          <span className="min-w-0">
            <span className="block text-base font-semibold leading-snug text-ink wrap-anywhere">
              {item.insurerName}
            </span>
            <span className="mt-0.5 block text-sm text-ink-2 wrap-anywhere">
              保单号 <span className="tabular">{item.policyNumber}</span>
            </span>
          </span>
          <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
        </span>
        <span className="mt-1.5 block text-sm text-ink-2 tabular">
          {start ? insuranceDay(start) : '未填写起保日'} 至 {end ? insuranceDay(end) : '—'}
        </span>
        {state.hint && (
          <span
            className={cn(
              'mt-1 block text-sm',
              state.tone === 'danger'
                ? 'text-danger-ink'
                : state.tone === 'warn'
                  ? 'text-warn-ink'
                  : 'text-ink-2',
            )}
          >
            {state.hint}
          </span>
        )}
      </span>
      <ChevronRight aria-hidden size={17} className="mt-1 shrink-0 text-ink-3" />
    </button>
  );
}

/** 保单详情与操作收进底部抽屉，列表行只负责识别和打开。 */
function InsuranceActionSheet({
  item,
  onClose,
  onEdit,
  onDelete,
}: {
  item: AppMyInsuranceDto;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const state = displayState(item);
  const start = asText(item.coverageStart);
  const end = asText(item.coverageEnd);
  return (
    <Sheet
      open
      onClose={onClose}
      title={item.insurerName}
      description={`保单号 ${item.policyNumber}`}
      footer={
        <Button variant="primary" block onClick={onEdit}>
          修改保单
        </Button>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-surface-2 px-3 py-2.5">
          <div className="flex items-center gap-2">
            <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
            {state.hint && <span className="text-sm text-ink-2">{state.hint}</span>}
          </div>
        </div>

        <KeyValue
          items={[
            { label: '保单号', value: <span className="tabular">{item.policyNumber}</span> },
            { label: '起保日期', value: start ? insuranceDay(start) : '未填写' },
            { label: '到期日期', value: end ? insuranceDay(end) : '—' },
          ]}
        />

        <p className="text-sm leading-relaxed text-ink-2">
          保单需审核通过且覆盖活动日期，才能用于报名资格判定。修改保单信息后需要重新审核。
        </p>

        <div className="border-t border-hairline pt-4">
          <p className="text-sm text-ink-2">删除后不再用于报名资格判定，且无法恢复。</p>
          <Button
            variant="danger"
            block
            className="mt-2.5"
            icon={<Trash2 aria-hidden size={16} />}
            onClick={onDelete}
          >
            删除保单
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

export default function InsurancesPage({ onClose }: { onClose?: () => void }) {
  const location = useLocation();
  const insurances = useInsurances();
  const remove = useDeleteInsurance();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AppMyInsuranceDto | null>(null);
  const [selected, setSelected] = useState<AppMyInsuranceDto | null>(null);
  const [deleting, setDeleting] = useState<AppMyInsuranceDto | null>(null);
  const items = insurances.data?.pages.flatMap((page) => page.items) ?? [];

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };

  return (
    <div className="animate-rise space-y-4 pb-8">
      <TopBar
        title="我的保险"
        back={onClose ?? insuranceReturnPath(location.state)}
        actions={
          <Button variant="primary" size="sm" icon={<Plus aria-hidden size={16} />} onClick={openCreate}>
            新增保险
          </Button>
        }
      />

      <div className="px-4">
        <Card variant="tinted" className="flex items-start gap-2.5">
          <ShieldCheck aria-hidden size={18} className="mt-0.5 shrink-0 text-navy" />
          <p className="min-w-0 text-sm leading-relaxed text-ink-2">
            活动要求保险时，保单需审核通过并覆盖活动日期：起保日期不晚于活动开始日，且到期日期不早于活动结束日。
          </p>
        </Card>
      </div>

      <div className="px-4">
        {insurances.isPending ? (
          <SkeletonList rows={3} />
        ) : insurances.isError && !insurances.isFetchNextPageError ? (
          <Card>
            <ErrorState
              title="保险加载失败"
              error={insurances.error}
              onRetry={() => void insurances.refetch()}
            />
          </Card>
        ) : items.length === 0 ? (
          <Card>
            <EmptyState
              icon={<ShieldCheck size={22} />}
              title="还没有登记保险"
              description="部分活动要求保险覆盖整个活动日期，请按保单填写。"
              action={
                <Button variant="secondary" size="sm" onClick={openCreate}>
                  新增保险
                </Button>
              }
              className="py-8"
            />
          </Card>
        ) : (
          <>
            <List>
              {items.map((item) => (
                <InsuranceRow key={item.id} item={item} onOpen={() => setSelected(item)} />
              ))}
            </List>
            {insurances.isFetchNextPageError ? (
              <ErrorState
                title="更多保险加载失败"
                description="已加载的保单仍可查看。"
                className="py-4"
                onRetry={() => void insurances.fetchNextPage()}
              />
            ) : (
              <LoadMore
                loading={insurances.isFetchingNextPage}
                hasMore={!!insurances.hasNextPage}
                onClick={() => void insurances.fetchNextPage()}
                endLabel={`共 ${insurances.data?.pages[0]?.total ?? items.length} 份保单`}
              />
            )}
          </>
        )}
      </div>

      {selected && (
        <InsuranceActionSheet
          item={selected}
          onClose={() => setSelected(null)}
          onEdit={() => {
            setEditing(selected);
            setSelected(null);
            setFormOpen(true);
          }}
          onDelete={() => {
            setDeleting(selected);
            setSelected(null);
          }}
        />
      )}

      {formOpen && (
        <InsuranceForm
          key={editing?.id ?? 'new'}
          editing={editing}
          onClose={() => setFormOpen(false)}
          onStale={() => void insurances.refetch()}
        />
      )}

      <ConfirmDialog
        open={deleting !== null}
        title="删除这份保单？"
        description={
          deleting
            ? `${deleting.insurerName}（${deleting.policyNumber}）删除后不再用于报名资格判定，且无法恢复。`
            : undefined
        }
        confirmLabel="删除保单"
        danger
        loading={remove.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (!deleting) return;
          remove.mutate(
            { id: deleting.id, expectedVersion: deleting.version },
            {
              onSuccess: () => setDeleting(null),
              onError: (reason) => {
                if (!isApiError(reason) || (reason.code !== 26011 && reason.code !== 26001)) return;
                // 旧确认只适用于当时看到的版本。重新读取后由本人决定是否再删。
                setDeleting(null);
                void insurances.refetch();
              },
            },
          );
        }}
      />
    </div>
  );
}
