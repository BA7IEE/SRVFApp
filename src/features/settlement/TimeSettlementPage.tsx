import { useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ArrowRight, Plus, Trash2 } from 'lucide-react';
import { ActivityImageInput, uploadActivityImage, type ImageFeedback } from '@/features/manage/activity-media';
import { errorMessage, isApiError } from '@/api/errors';
import type { AppTimeSettlementDraftDto, AppTimeSettlementSourceDto } from '@/api/generated/app/types';
import {
  fmtDateTime,
  fmtDecimal,
  fmtDuration,
  fmtHoursFromSeconds,
  fmtRange,
  fromDateTimeLocal,
  shortId,
  toDateTimeLocal,
} from '@/lib/format';
import { TIME_CATEGORY, TIME_CATEGORY_COLOR, TIME_CATEGORY_ORDER, labelOf, toneOf } from '@/lib/labels';
import { flattenPages } from '@/lib/query';
import { completeSnapshot, useReadRemainingPages } from './correction-snapshot';
import {
  Button,
  ButtonLink,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  HeroFigure,
  IconButton,
  Input,
  KeyValue,
  List,
  ListRow,
  LoadMore,
  Section,
  Segmented,
  SegmentedBar,
  Select,
  Sheet,
  Skeleton,
  SkeletonList,
  StatusBadge,
  Tabs,
  Tag,
  Textarea,
  TopBar,
  type BarSegment,
} from '@/ui';
import { AllocationDetailSheet } from './AllocationDetailSheet';
import {
  useAllocateAllTime,
  useAllocateTime,
  useCorrectionLedger,
  usePrepareTimeSettlement,
  useSettlementItems,
  useSubmitTimeSettlement,
  useTimeBucketSources,
  useTimeBuckets,
  useTimeLedger,
  useTimeSettlementWorkbench,
  useTimeShadow,
  useTimeSources,
} from './api';
import {
  CORRECTION_ENTRY_TYPE,
  SETTLEMENT_RUN_STATUS,
  SHADOW_REASON,
  SHADOW_STATUS,
  TIME_BLOCKER,
  TIME_BLOCKER_NEXT,
  SEALED_OPEN_GUIDE,
  TIME_REVISION_KIND,
  TIME_SOURCE_BLOCKER,
  TIME_SOURCE_RESULT,
} from './dict';

type TimeCategory = (typeof TIME_CATEGORY_ORDER)[number];
type SourceFilter = 'all' | 'todo' | 'done' | 'blocked';
type DetailTab = 'buckets' | 'sources' | 'ledger' | 'shadow' | 'corrections';

const SOURCE_NOT_READY_HINT = '认定未完成。请核对本段是否要求手工认定。也可能是签到时没有有效时长政策，或参与来源尚未就绪。请联系负责人核对。现在补选政策不会自动修改历史记录。';
const RECOGNITION_INVALID_HINT = '请核对时段和分类。若政策要求凭证，请先上传图片再认定。';

function allocationMessage(error: unknown, bulk: boolean): string {
  if (isApiError(error)) {
    if (error.code === 20222) return bulk ? SOURCE_NOT_READY_HINT + ' 已完成的认定会保留。' : SOURCE_NOT_READY_HINT;
    if (error.code === 20218) {
      return bulk ? '请打开待认定的服务段，核对时段和分类。若政策要求凭证，请逐段上传图片再认定。' : RECOGNITION_INVALID_HINT;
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

function categorySegments(seconds: Record<string, number>): BarSegment[] {
  return TIME_CATEGORY_ORDER.map((key) => ({
    key,
    label: labelOf(TIME_CATEGORY, key),
    value: seconds[key] ?? 0,
    color: TIME_CATEGORY_COLOR[key],
  }));
}

/** 单条服务段的时长认定：按政策自动认定，或手工切段调整。 */
function AllocationSheet({
  source,
  initialEvidence,
  draft,
  open,
  onClose,
  activityId,
  onSaved,
}: {
  source: AppTimeSettlementSourceDto | null;
  initialEvidence: string[];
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
    setRecognitionHint(null);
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
    return !Number.isFinite(start) || !Number.isFinite(end) || start >= end ||
      start < Date.parse(source.checkInAt) || !source.checkOutAt || end > Date.parse(source.checkOutAt) ||
      (index > 0 && start < Date.parse(allocationSlices[index - 1].endAt));
  });
  const reasonError = reason.trim().length === 0 ? '请写明手工调整的原因' : undefined;
  const done = {
    onSuccess: () => {
      setRecognitionHint(null);
      onSaved();
      onClose();
    },
    onError: (error: unknown) => setRecognitionHint(allocationMessage(error, false)),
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
      onClose={() => { if (!busy) onClose(); }}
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
            onClick={() =>
              allocate.mutate({ ...base, recognitionModeCode: 'automatic' }, done)
            }
          >
            按政策自动认定
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {recognitionHint && <p role="alert" className="text-sm text-warn-ink">{recognitionHint}</p>}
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
              setEvidence((list) => list.some((item) => item.id === id) ? list : [...list, { id, name: file.name }]);
            }}
            onFeedback={setFeedback}
          />
          {feedback?.state === 'error' && (
            <div role="alert" className="text-sm text-danger-ink">
              凭证未上传成功。{errorMessage(feedback.error)}
              <Button size="sm" variant="ghost" onClick={() => setFeedback(null)}>放弃这次上传</Button>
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
            <p className="text-sm text-danger-ink">请按时间顺序填写范围内的片段，保持每段的开始早于结束、各段不重叠。</p>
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

/** 修订详情：分类记录、时长来源、时长账本、时长对照、更正账本。 */
function RevisionDetail({
  activityId,
  timeRevisionId,
  settlementVersionId,
  identityInfo,
}: {
  activityId: string;
  timeRevisionId: string;
  settlementVersionId: string;
  identityInfo: Map<string, IdentityInfo>;
}) {
  const [tab, setTab] = useState<DetailTab>('buckets');
  const buckets = useTimeBuckets(activityId, timeRevisionId, tab === 'buckets');
  const sources = useTimeBucketSources(activityId, timeRevisionId, tab === 'sources');
  const ledger = useTimeLedger(activityId, timeRevisionId, tab === 'ledger');
  const shadow = useTimeShadow(activityId, timeRevisionId, tab === 'shadow');
  const corrections = useCorrectionLedger(activityId, settlementVersionId, tab === 'corrections');

  const labelOfIdentity = (identityId: string) =>
    identityInfo.get(identityId)?.label ?? `身份 ${shortId(identityId, 6, 4)}`;
  const bucketRows = flattenPages(buckets.data?.pages);
  const sourceRows = flattenPages(sources.data?.pages);
  const ledgerRows = flattenPages(ledger.data?.pages);
  const shadowRows = flattenPages(shadow.data?.pages);
  const correctionRows = flattenPages(corrections.data?.pages);
  const ledgerReport = ledger.data?.pages[0]?.report;
  const shadowReport = shadow.data?.pages[0]?.report;
  const correctionReport = corrections.data?.pages[0]?.report;

  return (
    <div className="space-y-3">
      <Tabs<DetailTab>
        ariaLabel="修订明细"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'buckets', label: '分类记录' },
          { value: 'sources', label: '来源' },
          { value: 'ledger', label: '账本' },
          { value: 'shadow', label: '时长对照' },
          { value: 'corrections', label: '更正账本' },
        ]}
      />

      {tab === 'buckets' &&
        (buckets.isPending ? (
          <SkeletonList rows={4} />
        ) : buckets.isError ? (
          <Card>
            <ErrorState title="暂时看不到分类记录" error={buckets.error} onRetry={() => void buckets.refetch()} />
          </Card>
        ) : bucketRows.length === 0 ? (
          <Card>
            <EmptyState
              title="这次还没有分类记录"
              description="准备好时长后，每人每类各有一条记录。"
              className="py-8"
            />
          </Card>
        ) : (
          <>
            <List>
              {bucketRows.map((bucket) => (
                <ListRow
                  key={bucket.bucketId}
                  title={`${labelOfIdentity(bucket.participationIdentityId)} · ${labelOf(TIME_CATEGORY, bucket.categoryCode)}`}
                  subtitle={
                    bucket.emptyReasonCode
                      ? '没有有效服务段'
                      : `计算 ${fmtHoursFromSeconds(bucket.calculatedSeconds)} 小时 · 认定 ${fmtHoursFromSeconds(bucket.recognizedSeconds)} 小时`
                  }
                  meta={
                    <div className="flex flex-col items-end gap-1">
                      <span className="text-sm text-ink tabular">
                        {fmtHoursFromSeconds(bucket.recognizedSeconds)} 小时
                      </span>
                      {bucket.hasAdjustment && <Tag>已调整</Tag>}
                    </div>
                  }
                  className="cursor-default"
                />
              ))}
            </List>
            <LoadMore
              loading={buckets.isFetchingNextPage}
              hasMore={buckets.hasNextPage}
              onClick={() => void buckets.fetchNextPage()}
              endLabel={`共 ${buckets.data?.pages[0]?.total ?? bucketRows.length} 条分类记录`}
            />
          </>
        ))}

      {tab === 'sources' &&
        (sources.isPending ? (
          <SkeletonList rows={4} />
        ) : sources.isError ? (
          <Card>
            <ErrorState title="暂时看不到时长来源" error={sources.error} onRetry={() => void sources.refetch()} />
          </Card>
        ) : sourceRows.length === 0 ? (
          <Card>
            <EmptyState
              title="这一版没有来源"
              description="确认每段服务后，可以查看它的原始时长。"
              className="py-8"
            />
          </Card>
        ) : (
          <>
            <List>
              {sourceRows.map((row) => (
                <ListRow
                  key={row.sourceId}
                  title={`服务段 ${shortId(row.sourceSegmentId, 8, 4)}`}
                  subtitle={`认定 ${shortId(row.allocationRevisionId, 8, 4)} · 第 ${row.sourceSegmentRevision} 版`}
                  meta={
                    <span className="text-sm text-ink tabular">
                      {fmtDecimal(Number(row.rawRecognizedMilliseconds) / 3_600_000)} 小时
                    </span>
                  }
                  className="cursor-default"
                />
              ))}
            </List>
            <LoadMore
              loading={sources.isFetchingNextPage}
              hasMore={sources.hasNextPage}
              onClick={() => void sources.fetchNextPage()}
              endLabel={`共 ${sources.data?.pages[0]?.total ?? sourceRows.length} 条来源`}
            />
          </>
        ))}

      {tab === 'ledger' &&
        (ledger.isPending ? (
          <SkeletonList rows={4} />
        ) : ledger.isError ? (
          <Card>
            <ErrorState title="时长账本加载失败" error={ledger.error} onRetry={() => void ledger.refetch()} />
          </Card>
        ) : !ledgerReport ? (
          <Card>
            <EmptyState
              title="这一版还没有时长账本"
              description="入账后才会生成时长账本。"
              className="py-8"
            />
          </Card>
        ) : (
          <div className="space-y-3">
            <Card className="bg-surface-2">
              <KeyValue
                items={[
                  { label: '入账批次', value: shortId(ledgerReport.postingBatchId) },
                  { label: '清单', value: shortId(ledgerReport.manifestId) },
                  { label: '内容摘要', value: shortId(ledgerReport.contentHash, 8, 6) },
                  { label: '分录数', value: ledgerReport.entryCount },
                  {
                    label: '认定合计',
                    value: `${fmtDecimal(Number(ledgerReport.recognizedSecondsTotal) / 3600)} 小时`,
                  },
                ]}
              />
            </Card>
            <List>
              {ledgerRows.map((entry) => (
                <ListRow
                  key={entry.id}
                  title={`${labelOfIdentity(entry.participationIdentityId)} · ${labelOf(TIME_CATEGORY, entry.categoryCode)}`}
                  subtitle={`分录 ${shortId(entry.id, 10, 4)}`}
                  meta={
                    <span className="text-sm text-ink tabular">
                      {fmtHoursFromSeconds(entry.recognizedSeconds)} 小时
                    </span>
                  }
                  className="cursor-default"
                />
              ))}
            </List>
            <LoadMore
              loading={ledger.isFetchingNextPage}
              hasMore={ledger.hasNextPage}
              onClick={() => void ledger.fetchNextPage()}
              endLabel={`共 ${ledgerReport.entryCount} 条分录`}
            />
          </div>
        ))}

      {tab === 'shadow' &&
        (shadow.isPending ? (
          <SkeletonList rows={4} />
        ) : shadow.isError ? (
          <Card>
            <ErrorState title="时长对照加载失败" error={shadow.error} onRetry={() => void shadow.refetch()} />
          </Card>
        ) : !shadowReport ? (
          <Card>
            <EmptyState
              title="没有时长对照报告"
              description="提交后可以逐人查看原认定时长与本次分类时长的差别。"
              className="py-8"
            />
          </Card>
        ) : (
          <div className="space-y-3">
            <Card className="bg-surface-2">
              <KeyValue
                items={[
                  { label: '一致', value: shadowReport.summary.matched },
                  { label: '有差异', value: shadowReport.summary.different },
                  { label: '不可比', value: shadowReport.summary.notComparable },
                  { label: '原认定记录校验码', value: shortId(shadowReport.legacyContentHash, 8, 6) },
                  { label: '本次记录校验码', value: shortId(shadowReport.draftContentHash, 8, 6) },
                ]}
              />
            </Card>
            <List>
              {shadowRows.map((item) => (
                <ListRow
                  key={item.participationIdentityId}
                  title={labelOfIdentity(item.participationIdentityId)}
                  subtitle={
                    item.reasons.length > 0
                      ? item.reasons.map((reason) => labelOf(SHADOW_REASON, reason)).join(' · ')
                      : `原认定 ${fmtHoursFromSeconds(item.legacyRecognizedSeconds)} 小时 · 本次分类 ${fmtHoursFromSeconds(
                          item.categories.reduce((sum, row) => sum + row.recognizedSeconds, 0),
                        )} 小时`
                  }
                  meta={
                    <StatusBadge tone={toneOf(SHADOW_STATUS, item.status)}>
                      {labelOf(SHADOW_STATUS, item.status)}
                    </StatusBadge>
                  }
                  className="cursor-default"
                />
              ))}
            </List>
            <LoadMore
              loading={shadow.isFetchingNextPage}
              hasMore={shadow.hasNextPage}
              onClick={() => void shadow.fetchNextPage()}
              endLabel={`共 ${shadowReport.summary.total} 人`}
            />
          </div>
        ))}

      {tab === 'corrections' &&
        (corrections.isPending ? (
          <SkeletonList rows={3} />
        ) : corrections.isError ? (
          <Card>
            <ErrorState
              title="更正账本加载失败"
              description="这一版还没有更正账本，或者它不是已入账版本。"
              error={corrections.error}
              onRetry={() => void corrections.refetch()}
            />
          </Card>
        ) : !correctionReport ? (
          <Card>
            <EmptyState
              title="这一版没有更正账本"
              description="只有更正生效过的已入账版本才有更正账本。"
              className="py-8"
            />
          </Card>
        ) : (
          <div className="space-y-3">
            <Card className="bg-surface-2">
              <KeyValue
                items={[
                  { label: '更正清单', value: shortId(correctionReport.manifestId) },
                  {
                    label: '冲销合计',
                    value: `${fmtDecimal(Number(correctionReport.reversalSecondsTotal) / 3600)} 小时`,
                  },
                  {
                    label: '补记合计',
                    value: `${fmtDecimal(Number(correctionReport.replacementSecondsTotal) / 3600)} 小时`,
                  },
                  {
                    label: '净变化',
                    value: `${fmtDecimal(Number(correctionReport.netSecondsDelta) / 3600)} 小时`,
                  },
                ]}
              />
            </Card>
            <List>
              {correctionRows.map((entry) => (
                <ListRow
                  key={entry.id}
                  title={`${labelOfIdentity(entry.participationIdentityId)} · ${labelOf(TIME_CATEGORY, entry.categoryCode)}`}
                  subtitle={`${labelOf(CORRECTION_ENTRY_TYPE, entry.entryTypeCode)} · 根分录 ${shortId(entry.rootEntryId, 10, 4)}`}
                  meta={
                    <span
                      className={
                        entry.secondsDelta < 0
                          ? 'text-sm text-danger-ink tabular'
                          : 'text-sm text-ink tabular'
                      }
                    >
                      {entry.secondsDelta < 0 ? '−' : '+'}
                      {fmtDecimal(Math.abs(entry.secondsDelta) / 3600)} 小时
                    </span>
                  }
                  className="cursor-default"
                />
              ))}
            </List>
            <LoadMore
              loading={corrections.isFetchingNextPage}
              hasMore={corrections.hasNextPage}
              onClick={() => void corrections.fetchNextPage()}
              endLabel={`共 ${corrections.data?.pages[0]?.total ?? correctionRows.length} 条分录`}
            />
          </div>
        ))}
    </div>
  );
}

export default function TimeSettlementPage() {
  const { activityId = '' } = useParams<{ activityId: string }>();
  return <ActivityTimeSettlement key={activityId} activityId={activityId} />;
}

function ActivityTimeSettlement({ activityId }: { activityId: string }) {
  const workbench = useTimeSettlementWorkbench(activityId);
  const [filter, setFilter] = useState<SourceFilter>('all');
  const [editing, setEditing] = useState<{ source: AppTimeSettlementSourceDto; evidence: string[] } | null>(null);
  const [detailRevisionId, setDetailRevisionId] = useState<string | null>(null);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  const data = workbench.data;
  const run = data?.run;
  const draft = data?.draft ?? null;
  const latest = data?.latestRevision ?? null;
  const status = run?.statusCode ?? 'not_started';
  const blockers = data?.blockers ?? [];
  const submittedReadOnly = status !== 'drafting' && latest?.kindCode === 'submitted';
  // The draft guard also returns stale once a submission is read-only.
  const visibleBlockers =
    submittedReadOnly && draft?.sealCurrent
      ? blockers.filter((blocker) => blocker.code !== 'stale')
      : blockers;
  const allocationRequired = blockers.find((blocker) => blocker.code === 'allocation_required')?.count ?? 0;

  const sourcesEnabled = status === 'drafting' && !!draft && draft.sealCurrent;
  const allocateReady =
    sourcesEnabled &&
    draft !== null &&
    draft.evidenceSealId !== null &&
    draft.evidenceRevision !== null &&
    draft.populationRevision !== null &&
    draft.workflowRevision !== null;

  const itemsQuery = useSettlementItems(activityId, {});
  const identityInfo = useMemo(() => {
    const map = new Map<string, IdentityInfo>();
    for (const item of flattenPages(itemsQuery.data?.pages)) {
      map.set(item.identityId, { label: item.member.label, session: item.session.name });
    }
    return map;
  }, [itemsQuery.data]);

  const sourcesQuery = useTimeSources(activityId, sourcesEnabled);
  const sources = useMemo(() => flattenPages(sourcesQuery.data?.pages), [sourcesQuery.data]);
  const selectedSource =
    sourcesEnabled && sourcesQuery.isSuccess && detailRevisionId
      ? sources.find((source) => source.allocationRevisionId === detailRevisionId)
      : undefined;
  const posted = run?.currentPostedVersionId;
  const corrected = submittedReadOnly && !!posted && posted !== latest?.settlementVersionId;
  const original = useTimeBuckets(activityId, latest?.timeRevisionId, !corrected);
  const current = useCorrectionLedger(activityId, posted, corrected);
  // 冲销与补记可在不同页。读取完整、同一版的补记后再汇总，不能混入首次送审的时长。
  useReadRemainingPages(current);
  const active = useMemo(() => {
    if (!corrected || !current.isSuccess || current.hasNextPage) return null;
    const report = completeSnapshot(current.data?.pages);
    if (!report || report.head.settlementVersionId !== posted ||
        current.data?.pages.some(p => p.report.settlementVersionId !== posted)) return null;
    const credits = report.rows.filter(row => row.entryTypeCode === 'credit');
    if (credits.length !== latest?.bucketCount ||
        new Set(credits.map(row => row.rootEntryId)).size !== credits.length ||
        credits.some(row => !Number.isSafeInteger(row.secondsDelta) || row.secondsDelta < 0) ||
        String(credits.reduce((sum,row) => sum + row.secondsDelta, 0)) !== report.head.replacementSecondsTotal) return null;
    return credits.map(row => ({participationIdentityId: row.participationIdentityId,
      categoryCode: row.categoryCode, recognizedSeconds: row.secondsDelta}));
  }, [corrected, current.isSuccess, current.hasNextPage, current.data, posted, latest?.bucketCount]);
  const bucketsQuery = corrected ? current : original;
  const buckets = useMemo(() => corrected ? active ?? [] : flattenPages(original.data?.pages),
    [corrected, active, original.data]);
  const bucketTotal = (corrected ? latest?.bucketCount : original.data?.pages[0]?.total) ?? latest?.bucketCount ?? 0;
  const canShowBucketTotal = bucketsQuery.isSuccess && !bucketsQuery.hasNextPage && buckets.length === bucketTotal;

  const allocateAll = useAllocateAllTime(activityId, (done, total) => {
    setDirty(true);
    setProgress({ done, total });
  });
  const prepare = usePrepareTimeSettlement(activityId);
  const submit = useSubmitTimeSettlement(activityId);

  const draftRevision =
    latest && latest.kindCode === 'draft' && latest.settlementVersionId === draft?.settlementVersionId
      ? latest
      : null;
  // 准备分类时长时才会生成政策初分。缺少初分时允许准备，继续拦截送审。
  const pendingPoints = blockers.some((blocker) => blocker.code === 'contribution_pending') || data?.contributionProof?.pending === true;
  const canPrepare = allocateReady && draft !== null && blockers.every((blocker) => blocker.code === 'contribution_pending');
  const canSubmit = allocateReady && !!draftRevision && !dirty && !pendingPoints && blockers.length === 0;
  const showPrepare = canPrepare && (!draftRevision || dirty || pendingPoints);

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

  const byCategory = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const bucket of buckets)
      totals[bucket.categoryCode] = (totals[bucket.categoryCode] ?? 0) + bucket.recognizedSeconds;
    return totals;
  }, [buckets]);
  const byIdentity = useMemo(() => {
    const map = new Map<string, Record<string, number>>();
    for (const bucket of buckets) {
      const row = map.get(bucket.participationIdentityId) ?? {};
      row[bucket.categoryCode] = (row[bucket.categoryCode] ?? 0) + bucket.recognizedSeconds;
      map.set(bucket.participationIdentityId, row);
    }
    return [...map.entries()].sort((left, right) => {
      const sum = (row: Record<string, number>) =>
        Object.values(row).reduce((total, value) => total + value, 0);
      return sum(right[1]) - sum(left[1]);
    });
  }, [buckets]);
  const recognizedTotal = Object.values(byCategory).reduce((sum, value) => sum + value, 0);

  const runAllocateAll = () => {
    if (!draft || !allocateReady || allocationRequired === 0 || allocateAll.isPending) return;
    setProgress(null);
    allocateAll.mutate({
      expectedDraftVersion: draft.version,
      expectedEvidenceSealId: draft.evidenceSealId ?? '',
      expectedEvidenceRevision: draft.evidenceRevision ?? 0,
      expectedPopulationRevision: draft.populationRevision ?? 0,
      expectedWorkflowRevision: draft.workflowRevision ?? 0,
      expectedPendingCount: allocationRequired,
    });
  };

  if (workbench.isPending) {
    return (
      <div className="space-y-6">
        <TopBar title="分类时长结算" back={`/manage/activities/${activityId}`} />
        <Section>
          <Card className="space-y-3">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-12 w-44" />
            <Skeleton className="h-3 w-2/3" />
          </Card>
        </Section>
        <Section title="服务段与认定">
          <SkeletonList rows={5} />
        </Section>
      </div>
    );
  }
  if (workbench.isError) {
    return (
      <div className="space-y-6">
        <TopBar title="分类时长结算" back={`/manage/activities/${activityId}`} />
        <Section>
          <Card>
            <ErrorState
              title="分类时长工作台加载失败"
              error={workbench.error}
              onRetry={() => void workbench.refetch()}
            />
          </Card>
        </Section>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-8">
      <TopBar title="分类时长结算" back={`/manage/activities/${activityId}`} />

      <Section title="当前状态">
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={toneOf(SETTLEMENT_RUN_STATUS, status)} size="md">
              {labelOf(SETTLEMENT_RUN_STATUS, status)}
            </StatusBadge>
            {draft && (
              <Tag>
                {submittedReadOnly ? '送审依据' : '结算草稿'} v{draft.version}
              </Tag>
            )}
            {draft && !draft.sealCurrent && <Tag>封场凭证已过期</Tag>}
            {latest && <Tag>{`${labelOf(TIME_REVISION_KIND, latest.kindCode)} r${latest.revision}`}</Tag>}
          </div>
          <p className="text-sm text-ink-2">
            {corrected
              ? '更正已经入账。分类汇总按生效后的时长计算。'
              : submittedReadOnly
              ? '分类时长已随结算送审。当前只能查看，审核和入账结果请到「活动结算」核对。'
              : status !== 'drafting'
              ? '只有整理结算草稿时才能认定分类时长。'
              : allocationRequired > 0
                ? `还有 ${allocationRequired} 条服务段没做时长认定。`
                : draftRevision && !dirty && !pendingPoints
                  ? '认定已整理成草稿修订，可以随结算一起送审。'
                  : '认定已齐，准备后生成一份草稿修订。'}
          </p>
          {data?.contributionProof?.recognizedPointsTotal != null && !dirty && !pendingPoints && (
            <p className="text-sm text-ink">
              {submittedReadOnly ? '送审' : '本次'}认定贡献分合计 {fmtDecimal(data.contributionProof.recognizedPointsTotal)} 分，入账时按日封顶。
              {!submittedReadOnly && (
                <ButtonLink to={`/manage/activities/${activityId}/settlement`} variant="secondary" size="sm" className="mt-2" block>
                  逐人核对或调整
                </ButtonLink>
              )}
            </p>
          )}
          {latest && buckets.length > 0 && (
            <HeroFigure
              label={canShowBucketTotal ? '已认定分类时长' : '已加载分类时长小计'}
              value={fmtHoursFromSeconds(recognizedTotal)}
              unit="小时"
              caption={`${corrected ? "更正已入账" : `修订 r${latest.revision}`} · ${canShowBucketTotal ? `${bucketTotal} 条分类记录` : `已加载 ${buckets.length} / ${bucketTotal} 条分类记录`} · ${latest.sourceCount} 条来源`}
            />
          )}

          {visibleBlockers.length > 0 && (
            <List>
              {visibleBlockers.map((blocker) => (
                // 指引要能完整显示（ListRow 的副标题只占一行，会把「下一步怎么做」截掉）。
                <div key={blocker.code} className="flex items-start justify-between gap-3 px-4 py-3.5">
                  <div className="min-w-0">
                    <p className="text-base font-medium text-ink">{labelOf(TIME_BLOCKER, blocker.code)}</p>
                    <p className="mt-0.5 text-sm text-ink-2">{blocker.code === 'open_segment' && draft?.evidenceSealId ? SEALED_OPEN_GUIDE : TIME_BLOCKER_NEXT[blocker.code]}</p>
                  </div>
                  <span className="shrink-0">
                    <StatusBadge tone={toneOf(TIME_BLOCKER, blocker.code)}>{blocker.count} 项</StatusBadge>
                  </span>
                </div>
              ))}
            </List>
          )}

          {allocateReady && allocationRequired > 0 && (
            <Button
              variant="primary"
              block
              onClick={runAllocateAll}
              loading={allocateAll.isPending}
            >
              {allocateAll.isPending
                ? progress
                  ? `自动认定中 ${progress.done} / ${progress.total}`
                  : '正在读取全部服务段'
                : `一键自动认定 ${allocationRequired} 条服务段`}
            </Button>
          )}
          {allocateAll.isError && (
            <p role="alert" className="text-sm text-warn-ink">
              {allocationMessage(allocateAll.error, true)}
            </p>
          )}
          {allocateAll.isError && (
            <p role="status" className="text-sm text-warn-ink">
              {progress
                ? `已确认 ${progress.done} / ${progress.total} 条服务段认定成功。请核对剩余服务段后再继续。`
                : '无法读齐服务段，本次未开始认定。'}
            </p>
          )}
          {showPrepare && draft && (
            <Button
              variant="primary"
              block
              loading={prepare.isPending}
              onClick={() =>
                prepare.mutate(
                  {
                    expectedDraftVersion: draft.version,
                    expectedEvidenceSealId: draft.evidenceSealId ?? '',
                    expectedTimeRevision: latest?.revision ?? 0,
                  },
                  { onSuccess: () => setDirty(false) },
                )
              }
            >
              准备分类时长
            </Button>
          )}
          {canSubmit && draft && draftRevision && (
            <Button variant="primary" block onClick={() => setConfirmSubmit(true)}>
              随结算送审
            </Button>
          )}
          {!sourcesEnabled && status === 'drafting' && (
            <ButtonLink
              variant="secondary"
              block
              to={`/manage/activities/${activityId}/settlement`}
              iconRight={<ArrowRight size={16} />}
            >
              去活动结算生成草稿
            </ButtonLink>
          )}
          {status !== 'drafting' && (
            <ButtonLink
              variant="secondary"
              block
              to={`/manage/activities/${activityId}/settlement`}
              iconRight={<ArrowRight size={16} />}
            >
              回到活动结算
            </ButtonLink>
          )}
        </Card>
      </Section>

      <Section
        title="服务段与认定"
        hint={
          sourcesEnabled
            ? `共 ${sourcesQuery.data?.pages[0]?.total ?? sources.length} 条服务段`
            : submittedReadOnly
              ? corrected ? '更正已入账，只读' : '已送审，只读'
              : '需要结算草稿与有效封场凭证'
        }
      >
        {!sourcesEnabled ? (
          <Card>
            <EmptyState
              title={submittedReadOnly ? '已完成分类认定' : '现在不能认定分类时长'}
              description={
                submittedReadOnly
                  ? corrected ? '可在下方核对生效后的时长和更正账本。' : '可在本页查看已送审的分类汇总。'
                  : '先在「活动结算」生成草稿，并保持封场凭证有效。'
              }
              className="py-8"
            />
          </Card>
        ) : sourcesQuery.isPending ? (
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
                      !source.blockerCode && source.resultCode === 'valid' ? source.allocationRevisionId : null;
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

      <Section title="分类汇总" hint={corrected ? '按最新生效的更正汇总' : latest ? `修订 r${latest.revision} 的认定结果` : '准备后才有分类汇总'}>
        {!latest ? (
          <Card>
            <EmptyState
              title="还没有分类时长修订"
              description="把服务段认定完并准备一次，这里会按人按分类汇总。"
              className="py-8"
            />
          </Card>
        ) : bucketsQuery.isPending || (corrected && current.hasNextPage && !current.isError) ? (
          <SkeletonList rows={4} />
        ) : bucketsQuery.isError ? (
          <Card>
            <ErrorState
              title="分类汇总加载失败"
              error={bucketsQuery.error}
              onRetry={() => void bucketsQuery.refetch()}
            />
          </Card>
        ) : corrected && !active ? (
          <Card>
            <ErrorState title="更正账本与当前入账版本不一致" description="请重新核对后再查看分类汇总。"
              onRetry={() => { void workbench.refetch(); void current.refetch(); }} />
          </Card>
        ) : buckets.length === 0 ? (
          <Card>
            <EmptyState title="这次还没有分类记录" description="重新准备一次再试。" className="py-8" />
          </Card>
        ) : (
          <div className="space-y-3">
            <Card>
              <SegmentedBar
                segments={categorySegments(byCategory)}
                variant="tall"
                formatValue={(value) => `${fmtHoursFromSeconds(value)} 小时`}
                ariaLabel="分类时长构成"
              />
            </Card>
            <List>
              {byIdentity.map(([identityId, row]) => (
                <div key={identityId} className="px-4 py-3.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-base font-medium text-ink">
                      {identityInfo.get(identityId)?.label ?? `身份 ${shortId(identityId, 6, 4)}`}
                    </span>
                    <span className="shrink-0 text-sm text-ink tabular">
                      {fmtDecimal(Object.values(row).reduce((sum, value) => sum + value, 0) / 3600)} 小时
                    </span>
                  </div>
                  <SegmentedBar
                    className="mt-2"
                    segments={categorySegments(row)}
                    formatValue={(value) => `${fmtHoursFromSeconds(value)} 小时`}
                    ariaLabel={`${identityInfo.get(identityId)?.label ?? identityId} 的分类时长`}
                  />
                </div>
              ))}
            </List>
            <LoadMore loading={bucketsQuery.isFetchingNextPage} hasMore={bucketsQuery.hasNextPage}
              onClick={() => void bucketsQuery.fetchNextPage()} endLabel={`共 ${bucketTotal} 条分类记录`} />
          </div>
        )}
      </Section>

      {latest && (
        <Section title={corrected ? '原始修订与更正账本' : '修订明细'} hint={`修订 r${latest.revision} · ${fmtDateTime(latest.createdAt)}`}>
          {corrected && <p className="text-sm text-ink-2">原始记录用于追溯。当前认定时长请看分类汇总和更正账本。</p>}
          <RevisionDetail
            activityId={activityId}
            timeRevisionId={latest.timeRevisionId}
            settlementVersionId={corrected ? posted : latest.settlementVersionId}
            identityInfo={identityInfo}
          />
        </Section>
      )}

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

      {draft && (
        <AllocationSheet
          source={editing?.source ?? null}
          initialEvidence={editing?.evidence ?? []}
          draft={draft}
          open={!!editing}
          onClose={() => setEditing(null)}
          activityId={activityId}
          onSaved={() => {
            setDirty(true);
            if (allocateAll.isError) {
              allocateAll.reset();
              setProgress(null);
            }
          }}
        />
      )}

      <ConfirmDialog
        open={confirmSubmit}
        title="随结算送审"
        description={
          <>
            分类时长修订 r{draftRevision?.revision} 会随结算草稿 v{draft?.version}{' '}
            一起送审，由审核人初审与终审。提交后认定不能再改。
            {data?.contributionProof?.recognizedPointsTotal != null &&
              `本次认定贡献分共 ${fmtDecimal(data.contributionProof.recognizedPointsTotal)} 分，入账时按日封顶。`}
          </>
        }
        confirmLabel="提交送审"
        loading={submit.isPending}
        onConfirm={() => {
          if (!draft || !draftRevision) return;
          submit.mutate(
            {
              expectedDraftVersion: draft.version,
              expectedEvidenceSealId: draft.evidenceSealId ?? '',
              timeRevisionId: draftRevision.timeRevisionId,
              expectedBucketContentHash: draftRevision.bucketContentHash,
            },
            { onSuccess: () => setConfirmSubmit(false) },
          );
        }}
        onCancel={() => setConfirmSubmit(false)}
      />

      <div className="space-y-2 px-4">
        <p className="text-sm text-ink-2">
          队员会看到志愿服务、培训、组织和不计分四类时长。入账后如需修改，请走时长更正。
        </p>
        <ButtonLink to={`/manage/activities/${activityId}/time-corrections`} variant="secondary" size="sm" block>
          时长更正
        </ButtonLink>
      </div>
    </div>
  );
}
