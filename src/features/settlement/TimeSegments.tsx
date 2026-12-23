import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  ActivityImageInput,
  uploadActivityImage,
  type ImageFeedback,
} from '@/features/manage/activity-media';
import { errorMessage, isApiError } from '@/api/errors';
import type { AppTimeSettlementDraftDto, AppTimeSettlementSourceDto } from '@/api/generated/app/types';
import { fmtDuration, fmtRange, fromDateTimeLocal, shortId, toDateTimeLocal } from '@/lib/format';
import { TIME_CATEGORY, TIME_CATEGORY_ORDER, labelOf, toneOf } from '@/lib/labels';
import { flattenPages } from '@/lib/query';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  Input,
  KeyValue,
  List,
  ListRow,
  LoadMore,
  Section,
  Segmented,
  Select,
  Sheet,
  SkeletonList,
  StatusBadge,
  Textarea,
} from '@/ui';
import { AllocationDetailSheet } from './AllocationDetailSheet';
import { useAllocateTime, useTimeSources } from './api';
import { TIME_SOURCE_BLOCKER, TIME_SOURCE_RESULT } from './dict';

type TimeCategory = (typeof TIME_CATEGORY_ORDER)[number];
type SourceFilter = 'all' | 'todo' | 'done' | 'blocked';

const SOURCE_NOT_READY_HINT =
  '认定未完成。请核对本段是否要求手工认定。也可能是签到时没有有效时长政策，或参与来源尚未就绪。请联系负责人核对。现在补选政策不会自动修改历史记录。';
const RECOGNITION_INVALID_HINT = '请核对时段和分类。若政策要求凭证，请先上传图片再认定。';

export function allocationMessage(error: unknown): string {
  if (isApiError(error)) {
    if (error.code === 20222) return SOURCE_NOT_READY_HINT;
    if (error.code === 20218) {
      return RECOGNITION_INVALID_HINT;
    }
  }
  return errorMessage(error);
}

interface SliceDraft {
  categoryCode: TimeCategory;
  start: string;
  end: string;
}

interface IdentityInfo {
  label: string;
  session: string;
}

/** 单条服务段的时长认定：按政策自动认定，或手工切段调整。 */
function AllocationSheet({
  source,
  initialEvidence,
  hint,
  person,
  draft,
  open,
  onClose,
  activityId,
  onSaved,
}: {
  source: AppTimeSettlementSourceDto | null;
  initialEvidence: string[];
  hint?: string;
  person?: IdentityInfo;
  draft: AppTimeSettlementDraftDto;
  open: boolean;
  onClose: () => void;
  activityId: string;
  onSaved: () => void;
}) {
  const allocate = useAllocateTime(activityId);
  const [evidence, setEvidence] = useState<Array<{ id: string; name: string }>>([]);
  const [feedback, setFeedback] = useState<ImageFeedback | null>(null);
  const uploading = feedback?.state === 'uploading';
  const busy = allocate.isPending || uploading;
  const uploadBlocked = uploading || feedback?.state === 'error';
  const [slices, setSlices] = useState<SliceDraft[]>([]);
  const [reason, setReason] = useState('');
  const [recognitionHint, setRecognitionHint] = useState<string | null>(null);
  const [seeded, setSeeded] = useState<string | null>(null);

  if (!source && seeded !== null) setSeeded(null);
  if (source && seeded !== source.sourceSegmentId) {
    setSeeded(source.sourceSegmentId);
    setEvidence(initialEvidence.map((id, index) => ({ id, name: '原认定凭证 ' + (index + 1) })));
    setFeedback(null);
    setSlices([
      {
        categoryCode: 'volunteer_service',
        start: toDateTimeLocal(source.checkInAt, 'millisecond'),
        end: toDateTimeLocal(source.checkOutAt, 'millisecond'),
      },
    ]);
    setReason('');
    setRecognitionHint(hint ?? null);
  }
  if (!source) return null;

  const base = {
    evidenceAttachmentIds: evidence.map((item) => item.id),
    expectedDraftVersion: draft.version,
    expectedEvidenceSealId: draft.evidenceSealId ?? '',
    sourceSegmentId: source.sourceSegmentId,
    expectedRevision: source.allocationRevision,
    expectedEvidenceRevision: draft.evidenceRevision ?? 0,
    expectedPopulationRevision: draft.populationRevision ?? 0,
    expectedWorkflowRevision: draft.workflowRevision ?? 0,
  };
  const sourceStart = toDateTimeLocal(source.checkInAt, 'millisecond');
  const sourceEnd = toDateTimeLocal(source.checkOutAt, 'millisecond');
  const allocationSlices = slices.map((slice) => ({
    categoryCode: slice.categoryCode,
    startAt: fromDateTimeLocal(slice.start),
    endAt: fromDateTimeLocal(slice.end),
  }));
  const sliceError = allocationSlices.some((slice, index) => {
    const start = Date.parse(slice.startAt);
    const end = Date.parse(slice.endAt);
    return (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start >= end ||
      start < Date.parse(source.checkInAt) ||
      !source.checkOutAt ||
      end > Date.parse(source.checkOutAt) ||
      (index > 0 && start < Date.parse(allocationSlices[index - 1].endAt))
    );
  });
  const reasonError = reason.trim().length === 0 ? '请写明手工调整的原因' : undefined;
  const done = {
    onSuccess: () => {
      setRecognitionHint(null);
      onSaved();
      onClose();
    },
    onError: (error: unknown) => setRecognitionHint(allocationMessage(error)),
  };

  const updateSlice = (index: number, patch: Partial<SliceDraft>) =>
    setSlices((value) =>
      value.map((slice, position) => (position === index ? { ...slice, ...patch } : slice)),
    );
  const addSlice = () =>
    setSlices((value) => {
      const last = value[value.length - 1];
      return [
        ...value,
        { categoryCode: 'volunteer_service', start: last?.end ?? sourceStart, end: sourceEnd },
      ];
    });

  return (
    <Sheet
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title="时长认定"
      description={`${fmtRange(source.checkInAt, source.checkOutAt)} · 现场时长 ${fmtDuration(
        Math.max(
          0,
          (Date.parse(source.checkOutAt ?? source.checkInAt) - Date.parse(source.checkInAt)) / 1000,
        ),
      )}`}
      footer={
        <>
          <Button variant="secondary" block onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            variant="primary"
            block
            loading={allocate.isPending}
            disabled={uploadBlocked}
            onClick={() => allocate.mutate({ ...base, recognitionModeCode: 'automatic' }, done)}
          >
            按政策自动认定
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {person && (
          <p className="font-medium text-ink">
            {person.label} · {person.session}
          </p>
        )}
        {recognitionHint && (
          <p role="alert" className="text-sm text-warn-ink">
            {recognitionHint}
          </p>
        )}
        <Card className="bg-surface-2">
          <KeyValue
            items={[
              {
                label: '当前认定',
                value: source.allocationRevisionId ? `第 ${source.allocationRevision} 版` : '尚未认定',
              },
              { label: '服务段状态', value: labelOf(TIME_SOURCE_RESULT, source.resultCode) },
            ]}
          />
        </Card>

        <div className="space-y-2">
          <p className="text-sm text-ink-2">若本段政策要求凭证，请先上传图片，再选择自动认定或手工调整。</p>
          {evidence.map((item) => (
            <div key={item.id} className="flex items-center justify-between gap-2">
              <span className="min-w-0 break-all text-sm text-ink">{item.name}</span>
              <IconButton
                label={'移除' + item.name}
                disabled={busy}
                onClick={() => setEvidence((list) => list.filter((other) => other.id !== item.id))}
              >
                <Trash2 size={16} />
              </IconButton>
            </div>
          ))}
          <ActivityImageInput
            label="上传认定凭证"
            disabled={busy}
            upload={async (file) => {
              const id = await uploadActivityImage(activityId, file);
              if (recognitionHint === RECOGNITION_INVALID_HINT) setRecognitionHint(null);
              setEvidence((list) =>
                list.some((item) => item.id === id) ? list : [...list, { id, name: file.name }],
              );
            }}
            onFeedback={setFeedback}
          />
          {feedback?.state === 'error' && (
            <div role="alert" className="text-sm text-danger-ink">
              凭证未上传成功。{errorMessage(feedback.error)}
              <Button size="sm" variant="ghost" onClick={() => setFeedback(null)}>
                放弃这次上传
              </Button>
            </div>
          )}
        </div>
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-md font-semibold text-ink">手工调整</h3>
            <Button variant="ghost" size="sm" icon={<Plus size={16} />} onClick={addSlice}>
              添加一段
            </Button>
          </div>
          <p className="text-sm text-ink-2">
            把这条服务段按时间段拆开，每段归到一个分类；时间要在服务段范围内，各段不得重叠。
          </p>
          {slices.map((slice, index) => (
            <Card key={index} className="space-y-3 bg-surface-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-ink-2">第 {index + 1} 段</span>
                {slices.length > 1 && (
                  <IconButton
                    label={`删除第 ${index + 1} 段`}
                    size="sm"
                    onClick={() => setSlices((value) => value.filter((_, position) => position !== index))}
                  >
                    <Trash2 size={16} />
                  </IconButton>
                )}
              </div>
              <Field label="分类" htmlFor={`slice-category-${index}`}>
                <Select
                  id={`slice-category-${index}`}
                  value={slice.categoryCode}
                  onChange={(event) =>
                    updateSlice(index, { categoryCode: event.target.value as TimeCategory })
                  }
                >
                  {TIME_CATEGORY_ORDER.map((code) => (
                    <option key={code} value={code}>
                      {labelOf(TIME_CATEGORY, code)}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="grid gap-3">
                <Field label="开始" htmlFor={`slice-start-${index}`}>
                  <Input
                    id={`slice-start-${index}`}
                    type="datetime-local"
                    step="0.001"
                    value={slice.start}
                    onChange={(event) => updateSlice(index, { start: event.target.value })}
                  />
                </Field>
                <Field label="结束" htmlFor={`slice-end-${index}`}>
                  <Input
                    id={`slice-end-${index}`}
                    type="datetime-local"
                    step="0.001"
                    value={slice.end}
                    onChange={(event) => updateSlice(index, { end: event.target.value })}
                  />
                </Field>
              </div>
            </Card>
          ))}
          {sliceError && (
            <p className="text-sm text-danger-ink">
              请按时间顺序填写范围内的片段，保持每段的开始早于结束、各段不重叠。
            </p>
          )}
          <Field label="调整原因" htmlFor="slice-reason" required error={reasonError}>
            <Textarea
              id="slice-reason"
              value={reason}
              invalid={!!reasonError}
              placeholder="例如：末段在岗记录缺失，按现场签退时间认定"
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
          <Button
            variant="secondary"
            block
            loading={allocate.isPending}
            disabled={uploadBlocked || !!sliceError || !!reasonError}
            onClick={() =>
              allocate.mutate(
                {
                  ...base,
                  recognitionModeCode: 'manual',
                  manualReason: reason.trim(),
                  slices: allocationSlices,
                },
                done,
              )
            }
          >
            保存手工认定
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

/** 只有活动收尾页传入保存回调。明细页不挂载写操作。 */
export function TimeSegments({
  activityId,
  draft,
  identityInfo,
  onSaved,
  target,
  hint,
}: {
  activityId: string;
  draft: AppTimeSettlementDraftDto;
  identityInfo: Map<string, IdentityInfo>;
  onSaved?: () => void;
  target?: AppTimeSettlementSourceDto;
  hint?: string;
}) {
  const [filter, setFilter] = useState<SourceFilter>('all');
  const [editing, setEditing] = useState<{ source: AppTimeSettlementSourceDto; evidence: string[] } | null>(
    target && onSaved ? { source: target, evidence: [] } : null,
  );
  const [detailRevisionId, setDetailRevisionId] = useState<string | null>(null);
  const sourcesQuery = useTimeSources(activityId, draft.sealCurrent);
  const sources = useMemo(() => flattenPages(sourcesQuery.data?.pages), [sourcesQuery.data]);
  const selectedSource =
    sourcesQuery.isSuccess && detailRevisionId
      ? sources.find((source) => source.allocationRevisionId === detailRevisionId)
      : undefined;
  const allocateReady =
    !!onSaved &&
    draft.sealCurrent &&
    !!draft.evidenceSealId &&
    draft.evidenceRevision != null &&
    draft.populationRevision != null &&
    draft.workflowRevision != null;
  const visible = useMemo(
    () =>
      sources.filter((source) => {
        if (filter === 'all') return true;
        if (filter === 'todo') return source.blockerCode === 'allocation_required';
        if (filter === 'done')
          return source.resultCode === 'valid' && !!source.allocationRevisionId && !source.blockerCode;
        return source.resultCode !== 'valid' || source.blockerCode === 'open_segment';
      }),
    [sources, filter],
  );
  const todoSources = useMemo(
    () => sources.filter((source) => source.blockerCode === 'allocation_required'),
    [sources],
  );

  return (
    <>
      <Section
        title={onSaved ? '核对服务时段' : '服务时段'}
        hint={`共 ${sourcesQuery.data?.pages[0]?.total ?? sources.length} 条服务段`}
      >
        {target && onSaved && !editing && (
          <Button
            variant="secondary"
            block
            className="mb-2"
            onClick={() => setEditing({ source: target, evidence: [] })}
          >
            核对{identityInfo.get(target.participationIdentityId)?.label ?? '该队员'}的时段 ·{' '}
            {fmtRange(target.checkInAt, target.checkOutAt)}
          </Button>
        )}
        {sourcesQuery.isPending ? (
          <SkeletonList rows={5} />
        ) : sourcesQuery.isError ? (
          <Card>
            <ErrorState
              title="服务段加载失败"
              error={sourcesQuery.error}
              onRetry={() => void sourcesQuery.refetch()}
            />
          </Card>
        ) : sources.length === 0 ? (
          <Card>
            <EmptyState title="没有服务段" description="现场还没有形成有效服务段。" className="py-8" />
          </Card>
        ) : (
          <div className="space-y-3">
            <Segmented<SourceFilter>
              ariaLabel="服务段筛选"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: '全部', count: sources.length },
                { value: 'todo', label: '待认定', count: todoSources.length },
                { value: 'done', label: '已认定' },
                { value: 'blocked', label: '不可用' },
              ]}
            />
            {visible.length === 0 ? (
              <Card>
                <EmptyState
                  title="这个筛选下没有服务段"
                  description="换一个筛选条件再试。"
                  className="py-8"
                />
              </Card>
            ) : (
              <>
                <List>
                  {visible.map((source) => {
                    const info = identityInfo.get(source.participationIdentityId);
                    const editable =
                      allocateReady && source.resultCode === 'valid' && source.blockerCode !== 'open_segment';
                    const revisionId =
                      !source.blockerCode && source.resultCode === 'valid'
                        ? source.allocationRevisionId
                        : null;
                    return (
                      <ListRow
                        key={source.sourceSegmentId}
                        title={info?.label ?? `身份 ${shortId(source.participationIdentityId, 6, 4)}`}
                        subtitle={`${info?.session ?? ''} · ${fmtRange(source.checkInAt, source.checkOutAt)}`}
                        meta={
                          <div className="flex flex-col items-end gap-1">
                            {source.blockerCode ? (
                              <StatusBadge tone={toneOf(TIME_SOURCE_BLOCKER, source.blockerCode)}>
                                {labelOf(TIME_SOURCE_BLOCKER, source.blockerCode)}
                              </StatusBadge>
                            ) : source.resultCode !== 'valid' ? (
                              <StatusBadge tone={toneOf(TIME_SOURCE_RESULT, source.resultCode)}>
                                {labelOf(TIME_SOURCE_RESULT, source.resultCode)}
                              </StatusBadge>
                            ) : (
                              <StatusBadge tone="ok">{`已认定 r${source.allocationRevision}`}</StatusBadge>
                            )}
                          </div>
                        }
                        onClick={
                          revisionId
                            ? () => setDetailRevisionId(revisionId)
                            : editable
                              ? () => setEditing({ source, evidence: [] })
                              : undefined
                        }
                        className={revisionId || editable ? '' : 'cursor-default'}
                      />
                    );
                  })}
                </List>
                <LoadMore
                  loading={sourcesQuery.isFetchingNextPage}
                  hasMore={sourcesQuery.hasNextPage}
                  onClick={() => void sourcesQuery.fetchNextPage()}
                  endLabel={`已加载 ${sources.length} / 共 ${sourcesQuery.data?.pages[0]?.total ?? sources.length} 条`}
                />
              </>
            )}
          </div>
        )}
      </Section>

      {selectedSource?.allocationRevisionId && (
        <AllocationDetailSheet
          key={selectedSource.allocationRevisionId}
          activityId={activityId}
          allocationRevisionId={selectedSource.allocationRevisionId}
          sourceSegmentId={selectedSource.sourceSegmentId}
          revision={selectedSource.allocationRevision}
          onClose={() => setDetailRevisionId(null)}
          onEdit={
            allocateReady && !selectedSource.blockerCode && selectedSource.resultCode === 'valid'
              ? (evidence) => {
                  setDetailRevisionId(null);
                  setEditing({ source: selectedSource, evidence });
                }
              : undefined
          }
        />
      )}

      {onSaved && allocateReady && sourcesQuery.isSuccess && (
        <AllocationSheet
          source={editing?.source ?? null}
          hint={target && editing?.source.sourceSegmentId === target.sourceSegmentId ? hint : undefined}
          initialEvidence={editing?.evidence ?? []}
          person={editing ? identityInfo.get(editing.source.participationIdentityId) : undefined}
          draft={draft}
          open={!!editing}
          onClose={() => setEditing(null)}
          activityId={activityId}
          onSaved={onSaved}
        />
      )}
    </>
  );
}
