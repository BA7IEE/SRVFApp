import { useCallback, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useSettings } from '@/api/settings';
import { RegistrationAttachments } from '@/features/activities/RegistrationAttachments';
import { ChevronDown, ClipboardList } from 'lucide-react';
import type { AppManagedRegistrationDto, AppManagedRegistrationListItemDto } from '@/api/generated/app/types';
import { fmtDateTimeShort } from '@/lib/format';
import { useDebouncedValue } from '@/lib/hooks';
import { REGISTRATION_STATUS, labelOf, toneOf } from '@/lib/labels';
import { flattenPages } from '@/lib/query';
import {
  Button,
  Card,
  Chip,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  HeroFigure,
  Input,
  KeyValue,
  List,
  LoadMore,
  Modal,
  Skeleton,
  SkeletonList,
  StatusBadge,
  Textarea,
  TopBar,
} from '@/ui';
import {
  REGISTRATION_STATUS_CODES,
  useApproveRegistration,
  useBulkReviewRegistrations,
  useCancelRegistration,
  useManagedRegistrations,
  useRegistrationCounts,
  useReopenRegistration,
  useRejectRegistration,
  type RegistrationStatusCode,
} from './api';

type DialogState =
  | { kind: 'approve' | 'reject' | 'cancel' | 'reopen'; registrationId: string }
  | { kind: 'bulk-approve' | 'bulk-reject' };

interface ReviewNote {
  reviewNote: string | null;
  cancelReason: string | null;
}

interface BulkReviewReceipt {
  activityId: string;
  action: '通过' | '拒绝';
  rows: { id: string; name: string; problem: string | null }[];
}

const NOTE_MAX = 500;

/** 哪些状态可以做哪些动作（与后端状态机一致）。 */
const ACTIONS: Record<string, { approve?: boolean; reject?: boolean; cancel?: boolean; reopen?: boolean }> = {
  pending: { approve: true, reject: true, cancel: true },
  waitlisted: { reject: true, cancel: true },
  pass: { cancel: true },
  reject: { reopen: true },
  cancelled: {},
};

const SELECTABLE = new Set(['pending', 'waitlisted']);

function memberName(item: AppManagedRegistrationListItemDto): string {
  return item.member.label ?? item.member.realName ?? item.member.memberNo ?? '未知队员';
}

const SESSION_RESULT_LABELS = {
  allocated: '已录取',
  waitlisted: '候补',
  unallocated: '未录取',
};

function placedLabel(item: AppManagedRegistrationListItemDto): string {
  if (item.sessionResults === undefined) {
    return item.activityPosition?.activityPositionId ? item.activityPosition.name : '未落位';
  }
  const allocated = item.sessionResults.filter((session) => session.statusCode === 'allocated');
  if (allocated.length === 0) return '未落位';
  if (allocated.length > 1) return `已录取 ${allocated.length} 场`;
  const position = allocated[0].positionName;
  return position ? `已录取 · ${position}` : '已录取';
}

interface ReasonDialogProps {
  open: boolean;
  title: string;
  description: string;
  label: string;
  hint?: string;
  required?: boolean;
  danger?: boolean;
  confirmLabel: string;
  loading: boolean;
  value: string;
  onChange: (value: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 需要写明理由或后果的二次确认：破坏性动作在这里落确认。 */
function ReasonDialog({
  open,
  title,
  description,
  label,
  hint,
  required,
  danger,
  confirmLabel,
  loading,
  value,
  onChange,
  onConfirm,
  onCancel,
}: ReasonDialogProps) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="secondary" block onClick={onCancel} disabled={loading}>
            返回
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            block
            onClick={onConfirm}
            loading={loading}
            disabled={required && value.trim().length === 0}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <Field label={label} htmlFor="review-reason" required={required} hint={hint}>
        <Textarea
          id="review-reason"
          value={value}
          maxLength={NOTE_MAX}
          placeholder={required ? '写清楚原因，队员会看到' : '可不填'}
          onChange={(event) => onChange(event.target.value)}
        />
      </Field>
    </Modal>
  );
}

export default function ManagedRegistrationsPage() {
  const { activityId = '' } = useParams();
  const source = useSettings((settings) => settings.source);
  const [status, setStatus] = useState<RegistrationStatusCode | ''>('');
  const [keyword, setKeyword] = useState('');
  const debouncedKeyword = useDebouncedValue(keyword);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [notes, setNotes] = useState<Record<string, ReviewNote>>({});
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [reason, setReason] = useState('');
  const [bulkReceipt, setBulkReceipt] = useState<BulkReviewReceipt | null>(null);
  const receipt = bulkReceipt?.activityId === activityId ? bulkReceipt : null;
  const receiptSuccessCount = receipt?.rows.filter((row) => row.problem === null).length ?? 0;

  const list = useManagedRegistrations(activityId, status || undefined);
  const counts = useRegistrationCounts(activityId);
  const remember = useCallback((registration: AppManagedRegistrationDto) => {
    setNotes((previous) => ({
      ...previous,
      [registration.registrationId]: {
        reviewNote: registration.reviewNote,
        cancelReason: registration.cancelReason,
      },
    }));
  }, []);
  const approve = useApproveRegistration(activityId, remember);
  const reject = useRejectRegistration(activityId, remember);
  const cancel = useCancelRegistration(activityId, remember);
  const reopen = useReopenRegistration(activityId, remember);
  const bulkApprove = useBulkReviewRegistrations(activityId, 'approve');
  const bulkReject = useBulkReviewRegistrations(activityId, 'reject');

  const items = flattenPages(list.data?.pages);
  const visible = useMemo(() => {
    const query = debouncedKeyword.trim().toLowerCase();
    if (!query) return items;
    return items.filter((item) =>
      [item.member.label, item.member.realName, item.member.memberNo, item.member.nickname].some((value) =>
        value?.toLowerCase().includes(query),
      ),
    );
  }, [items, debouncedKeyword]);

  // 只对当前列表里还可选的条目做批量操作，避免把已经处理掉的 id 再发出去。
  const selectedItems = useMemo(
    () => items.filter((item) => selected.includes(item.registrationId) && SELECTABLE.has(item.statusCode)),
    [items, selected],
  );
  const approvableIds = selectedItems
    .filter((item) => item.statusCode === 'pending')
    .map((item) => item.registrationId);
  const rejectableIds = selectedItems.map((item) => item.registrationId);

  const toggleSelected = (registrationId: string) => {
    setSelected((previous) =>
      previous.includes(registrationId)
        ? previous.filter((id) => id !== registrationId)
        : [...previous, registrationId],
    );
  };

  const openDialog = (next: DialogState) => {
    setReason('');
    setDialog(next);
  };
  const closeDialog = () => {
    setDialog(null);
    setReason('');
  };

  const pending =
    dialog?.kind === 'bulk-approve' ? bulkApprove : dialog?.kind === 'bulk-reject' ? bulkReject : null;
  const singleLoading =
    dialog?.kind === 'approve'
      ? approve.isPending
      : dialog?.kind === 'reject'
        ? reject.isPending
        : dialog?.kind === 'cancel'
          ? cancel.isPending
          : false;

  const confirm = () => {
    if (!dialog) return;
    const text = reason.trim() || undefined;
    const done = { onSuccess: closeDialog };
    switch (dialog.kind) {
      case 'approve':
        approve.mutate({ registrationId: dialog.registrationId, reviewNote: text }, done);
        break;
      case 'reject':
        reject.mutate({ registrationId: dialog.registrationId, reviewNote: reason.trim() }, done);
        break;
      case 'cancel':
        cancel.mutate({ registrationId: dialog.registrationId, cancelReason: text }, done);
        break;
      case 'reopen':
        reopen.mutate(dialog.registrationId, done);
        break;
      case 'bulk-approve':
      case 'bulk-reject': {
        const isApprove = dialog.kind === 'bulk-approve';
        const ids = isApprove ? approvableIds : rejectableIds;
        const submitted = selectedItems
          .filter((item) => ids.includes(item.registrationId))
          .map((item) => ({ id: item.registrationId, name: memberName(item) }));
        const mutation = isApprove ? bulkApprove : bulkReject;
        mutation.mutate({ ids, reviewNote: text }, {
          onSuccess: (result) => {
            const succeeded = new Set(result.succeeded);
            const failed = new Map(result.failed.map((item) => [item.id, item.message]));
            setBulkReceipt({
              activityId,
              action: isApprove ? '通过' : '拒绝',
              rows: submitted.map((item) => ({
                ...item,
                problem: succeeded.has(item.id)
                  ? null
                  : failed.get(item.id) ?? '未收到这条报名的处理结果，请刷新名单核对。',
              })),
            });
            setSelected([]);
            closeDialog();
          },
        });
        break;
      }
    }
  };

  const dialogItem =
    dialog && 'registrationId' in dialog
      ? items.find((item) => item.registrationId === dialog.registrationId)
      : undefined;
  const dialogName = dialogItem ? memberName(dialogItem) : '';
  const totalCount = counts.data
    ? REGISTRATION_STATUS_CODES.reduce((sum, code) => sum + counts.data[code], 0)
    : null;

  return (
    <div className="pb-20">
      <TopBar title="报名与审核" back={`/manage/activities/${activityId}`} />

      <div className="px-4 pt-3">
        <Card>
          {counts.isPending ? (
            <div className="space-y-3">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-12 w-24" />
              <Skeleton className="h-3 w-56" />
            </div>
          ) : counts.isError ? (
            <div>
              <p className="text-sm font-medium text-ink-2">待审核</p>
              <p className="mt-2 text-sm text-ink-2">暂时读不到报名统计，下面的列表不受影响。</p>
              <Button variant="ghost" size="sm" className="mt-1 -ml-3" onClick={() => void counts.refetch()}>
                重新读取
              </Button>
            </div>
          ) : (
            <HeroFigure
              label="待审核"
              value={counts.data.pending}
              unit="条"
              caption={`共 ${totalCount} 条报名 · 已通过 ${counts.data.pass} · 候补 ${counts.data.waitlisted} · 未通过 ${counts.data.reject}`}
            />
          )}
        </Card>
      </div>

      <div
        className="no-scrollbar mt-4 flex gap-2 overflow-x-auto px-4"
        role="group"
        aria-label="按报名状态筛选"
      >
        <Chip
          selected={!status}
          onClick={() => {
            setStatus('');
            setSelected([]);
          }}
        >
          全部
        </Chip>
        {REGISTRATION_STATUS_CODES.map((code) => (
          <Chip
            key={code}
            selected={status === code}
            count={counts.data?.[code]}
            onClick={() => {
              setStatus(code);
              setSelected([]);
            }}
          >
            {labelOf(REGISTRATION_STATUS, code)}
          </Chip>
        ))}
      </div>

      <div className="mt-3 px-4">
        <Field label="搜索报名" htmlFor="registration-search" hint="按姓名、外号或队员编号匹配已加载的报名">
          <Input
            id="registration-search"
            type="search"
            value={keyword}
            placeholder="姓名或队员编号"
            onChange={(event) => setKeyword(event.target.value)}
          />
        </Field>
      </div>

      <div className="mt-3 px-4">
        {list.isPending ? (
          <SkeletonList rows={5} />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : visible.length === 0 ? (
          <EmptyState
            icon={<ClipboardList size={22} />}
            title={
              debouncedKeyword.trim()
                ? '没有匹配的报名'
                : status
                  ? `没有${labelOf(REGISTRATION_STATUS, status)}的报名`
                  : '还没有报名'
            }
            description={
              debouncedKeyword.trim()
                ? '换一个关键词，或清空搜索看全部。'
                : status
                  ? '换一个状态看看。'
                  : '队员提交报名后会出现在这里。'
            }
            action={
              debouncedKeyword.trim() || status ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setKeyword('');
                    setStatus('');
                    setSelected([]);
                  }}
                >
                  查看全部报名
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <List>
              {visible.map((item) => {
                const id = item.registrationId;
                const expanded = expandedId === id;
                const actions = ACTIONS[item.statusCode] ?? {};
                const selectable = SELECTABLE.has(item.statusCode);
                const checked = selected.includes(id);
                const note = notes[id];
                return (
                  <div key={id} className="px-4 py-3">
                    <div className="flex items-start gap-2">
                      {selectable && (
                        <label className="-ml-2 flex size-11 shrink-0 items-center justify-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelected(id)}
                            aria-label={`选择 ${memberName(item)} 的报名`}
                            className="size-5 accent-brand"
                          />
                        </label>
                      )}
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => setExpandedId(expanded ? null : id)}
                        className="flex min-w-0 flex-1 items-start gap-2 py-1 text-left"
                      >
                        <span className="min-w-0 flex-1">
                          {/* 标题只放姓名：队员编号很长，放同一行会把名字挤掉（编号在展开详情里）。 */}
                          <span className="block truncate text-base font-medium text-ink">
                            {item.member.realName ?? memberName(item)}
                          </span>
                          <span className="mt-0.5 block truncate text-sm text-ink-2 tabular">
                            {placedLabel(item)} · 报名于 {fmtDateTimeShort(item.registeredAt)}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                          {item.statusCode === 'waitlisted' && item.waitlistPosition != null && (
                            <span className="text-xs text-ink-3 tabular">第 {item.waitlistPosition} 位</span>
                          )}
                          <StatusBadge tone={toneOf(REGISTRATION_STATUS, item.statusCode)}>
                            {labelOf(REGISTRATION_STATUS, item.statusCode)}
                          </StatusBadge>
                          <ChevronDown
                            aria-hidden
                            size={16}
                            className={`text-ink-3 transition-transform ${expanded ? 'rotate-180' : ''}`}
                          />
                        </span>
                      </button>
                    </div>

                    {expanded && (
                      <div className="mt-2 rounded-control bg-surface-2 px-3">
                        <KeyValue
                          items={[
                            {
                              label: '队员编号',
                              value: <span className="tabular">{item.member.memberNo ?? '—'}</span>,
                            },
                            { label: '姓名', value: item.member.realName ?? '—' },
                            { label: '外号', value: item.member.nickname ?? '—' },
                            {
                              label: item.sessionResults === undefined ? '落位岗位' : '场次录取结果',
                              value: item.sessionResults?.length ? (
                                <ul className="space-y-1">
                                  {item.sessionResults.map((session) => (
                                    <li key={session.sessionId}>
                                      <span>{session.sessionName} · {SESSION_RESULT_LABELS[session.statusCode]}</span>
                                      {session.positionName && <span className="block text-sm text-ink-2">{session.positionName}</span>}
                                    </li>
                                  ))}
                                </ul>
                              ) : placedLabel(item),
                            },
                            {
                              label: '报名时间',
                              value: <span className="tabular">{fmtDateTimeShort(item.registeredAt)}</span>,
                            },
                            {
                              label: '审核时间',
                              value: <span className="tabular">{fmtDateTimeShort(item.reviewedAt)}</span>,
                            },
                            ...(item.cancelledAt
                              ? [
                                  {
                                    label: '取消时间',
                                    value: (
                                      <span className="tabular">{fmtDateTimeShort(item.cancelledAt)}</span>
                                    ),
                                  },
                                ]
                              : []),
                            ...(note?.reviewNote ? [{ label: '审核备注', value: note.reviewNote }] : []),
                            ...(note?.cancelReason ? [{ label: '取消原因', value: note.cancelReason }] : []),
                          ]}
                        />
                        {(actions.approve || actions.reject || actions.cancel || actions.reopen) && (
                          <div className="flex flex-wrap gap-2 border-t border-hairline py-3">
                            {actions.approve && (
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => openDialog({ kind: 'approve', registrationId: id })}
                              >
                                通过
                              </Button>
                            )}
                            {actions.reject && (
                              <Button
                                variant="danger"
                                size="sm"
                                onClick={() => openDialog({ kind: 'reject', registrationId: id })}
                              >
                                拒绝
                              </Button>
                            )}
                            {actions.cancel && (
                              <Button
                                variant="danger"
                                size="sm"
                                onClick={() => openDialog({ kind: 'cancel', registrationId: id })}
                              >
                                取消报名
                              </Button>
                            )}
                            {actions.reopen && (
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => openDialog({ kind: 'reopen', registrationId: id })}
                              >
                                重开为待审
                              </Button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                    {expanded && source === 'real' && (
                      <RegistrationAttachments key={activityId + ':' + id} registrationId={id} activityId={activityId} />
                    )}
                  </div>
                );
              })}
            </List>
            <LoadMore
              loading={list.isFetchingNextPage}
              hasMore={!!list.hasNextPage}
              onClick={() => void list.fetchNextPage()}
              endLabel="已显示全部报名"
            />
          </>
        )}
      </div>

      {selectedItems.length > 0 && (
        <div
          className="fixed inset-x-0 bottom-0 z-20 mx-auto w-full max-w-[560px] border-t border-hairline bg-surface/95 px-4 pt-3 backdrop-blur-md"
          style={{ paddingBottom: 'calc(0.75rem + var(--safe-bottom))' }}
        >
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 text-sm text-ink-2">已选 {selectedItems.length} 条</span>
            <Button variant="ghost" size="sm" onClick={() => setSelected([])}>
              清空
            </Button>
            <Button variant="danger" size="sm" onClick={() => openDialog({ kind: 'bulk-reject' })}>
              批量拒绝
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={approvableIds.length === 0}
              onClick={() => openDialog({ kind: 'bulk-approve' })}
            >
              批量通过
            </Button>
          </div>
          {approvableIds.length < selectedItems.length && (
            <p className="mt-1.5 text-xs text-ink-3">
              所选里有候补报名，批量通过只处理其中的 {approvableIds.length} 条待审核。
            </p>
          )}
        </div>
      )}

      <ReasonDialog
        open={dialog?.kind === 'approve'}
        title="通过报名"
        description={`${dialogName} 的报名将通过审核，并按志愿占用名额。`}
        label="审核备注"
        hint="可不填，队员会看到。"
        confirmLabel="通过报名"
        loading={singleLoading}
        value={reason}
        onChange={setReason}
        onConfirm={confirm}
        onCancel={closeDialog}
      />
      <ReasonDialog
        open={dialog?.kind === 'reject'}
        title="拒绝报名"
        description={`${dialogName} 的报名将被拒绝，队员会看到理由。`}
        label="拒绝理由"
        required
        danger
        confirmLabel="拒绝报名"
        loading={singleLoading}
        value={reason}
        onChange={setReason}
        onConfirm={confirm}
        onCancel={closeDialog}
      />
      <ReasonDialog
        open={dialog?.kind === 'cancel'}
        title="取消报名"
        description={`${dialogName} 将失去本活动的名额，已落位的参与身份同时失效。`}
        label="取消原因"
        danger
        confirmLabel="取消报名"
        loading={singleLoading}
        value={reason}
        onChange={setReason}
        onConfirm={confirm}
        onCancel={closeDialog}
      />
      <ConfirmDialog
        open={dialog?.kind === 'reopen'}
        title="重开为待审"
        description={`${dialogName} 的报名会回到待审核，原拒绝理由会被清除，需要重新审核。`}
        confirmLabel="重开为待审"
        loading={reopen.isPending}
        onConfirm={confirm}
        onCancel={closeDialog}
      />
      <ReasonDialog
        open={dialog?.kind === 'bulk-approve'}
        title="批量通过"
        description={`将通过 ${approvableIds.length} 条待审报名，通过后按志愿占用名额。`}
        label="统一备注"
        confirmLabel="批量通过"
        loading={pending?.isPending ?? false}
        value={reason}
        onChange={setReason}
        onConfirm={confirm}
        onCancel={closeDialog}
      />
      <ReasonDialog
        open={dialog?.kind === 'bulk-reject'}
        title="批量拒绝"
        description={`将拒绝 ${rejectableIds.length} 条报名，队员会看到理由。`}
        label="统一拒绝理由"
        hint="不填会记为「批量驳回」。"
        danger
        confirmLabel="批量拒绝"
        loading={pending?.isPending ?? false}
        value={reason}
        onChange={setReason}
        onConfirm={confirm}
        onCancel={closeDialog}
      />
      {receipt && (
        <Modal
          open
          title={`批量${receipt.action}结果`}
          description={`已${receipt.action} ${receiptSuccessCount} 条，${receipt.rows.length - receiptSuccessCount} 条未处理`}
          onClose={() => setBulkReceipt(null)}
          footer={<Button block onClick={() => setBulkReceipt(null)}>知道了</Button>}
        >
          <ul className="divide-y divide-hairline">
            {receipt.rows.map((row) => (
              <li key={row.id} className="space-y-1 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 break-words font-medium">{row.name}</span>
                  <StatusBadge tone={row.problem === null ? 'ok' : 'danger'}>
                    {row.problem === null ? `已${receipt.action}` : '未处理'}
                  </StatusBadge>
                </div>
                {row.problem !== null && <p className="text-sm text-danger-ink">{row.problem}</p>}
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </div>
  );
}
