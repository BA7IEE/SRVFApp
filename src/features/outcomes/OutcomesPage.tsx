import { useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Award, FilePlus2, History, PencilLine, ShieldCheck } from 'lucide-react';
import { api } from '@/api/client';
import { isApiError } from '@/api/errors';
import type {
  AppActivityOutcomeValueDto,
  AppActivityOutcomeValueInputDto,
  AppOutcomeCorrectionValueDto,
  AppOutcomeFinalizationSelectionDto,
  AppRecordActivityOutcomeDto,
} from '@/api/generated/app/types';
import { fmtDateTime, fmtRelative } from '@/lib/format';
import { METRIC_REQUIREMENT, metricSetLabel, OUTCOME_STATUS, labelOf, toneOf } from '@/lib/labels';
import { useOperationKey } from '@/lib/operation-key';
import { flattenPages, useAppMutation } from '@/lib/query';
import {
  Button,
  ButtonLink,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  KeyValue,
  List,
  ListRow,
  LoadMore,
  Section,
  Select,
  Sheet,
  Skeleton,
  StatusBadge,
  Tag,
  TopBar,
} from '@/ui';
import { useManagedActivity } from '@/features/manage/api';
import { ActivityImageInput, uploadActivityImage } from '@/features/manage/activity-media';
import { useNeedsReviewCheck } from '@/features/manage/initial-review';
import { accessDenied } from '@/features/manage/managed-access';
import { ReviewCheckLink } from '@/features/manage/TimePolicyPublishWarning';
import { MetricCandidatesSection } from './MetricCandidatesSection';
import {
  outcomeKeys,
  useConfirmedOutcome,
  useMetricSelection,
  useOutcomeDetail,
  useOutcomeEntryContext,
  useOutcomeHistory,
  useOutcomeReport,
} from './api';

type Definition = AppActivityOutcomeValueDto['definition'];
type EditableMetric = Pick<AppActivityOutcomeValueDto, 'metricDefinitionId' | 'definition'> & { required?: boolean };
type EntryAnchor = Pick<AppRecordActivityOutcomeDto, 'metricSetVersionId' | 'metricSetDefinitionHash' | 'expectedRevision'>;

function sameAnchor(left: EntryAnchor | null, right: EntryAnchor | null): boolean {
  return !!left && !!right && left.metricSetVersionId === right.metricSetVersionId &&
    left.metricSetDefinitionHash === right.metricSetDefinitionHash && left.expectedRevision === right.expectedRevision;
}

const SOURCE_LABEL: Record<string, string> = {
  manual: '人工填报',
  system: '系统计算',
  import: '导入',
  ai_suggested_confirmed: 'AI 建议已确认',
};

const FINALIZABLE = new Set(['completed', 'terminated']);

function unitOf(definition: Definition): string | null {
  return 'unit' in definition.configuration ? definition.configuration.unit : null;
}

function formatValue(definition: Definition, value: number | string | boolean): string {
  const config = definition.configuration;
  if (config.kindCode === 'boolean') return value ? '是' : '否';
  if (config.kindCode === 'single_choice')
    return config.options.find((option) => option.code === value)?.label ?? '选项名称暂不可用';
  return String(value);
}

/** 表单文本 → 后端取值；不合法时返回错误说明。 */
function parseInput(
  definition: Definition,
  raw: string,
): { value: number | string | boolean } | { error: string } {
  const text = raw.trim();
  const config = definition.configuration;
  if (config.kindCode === 'non_negative_integer') {
    if (!/^\d+$/.test(text)) return { error: '请输入非负整数' };
    const value = Number(text);
    if (value < config.minimum || value > config.maximum)
      return { error: `需在 ${config.minimum}–${config.maximum} 之间` };
    return { value };
  }
  if (config.kindCode === 'non_negative_decimal') {
    if (!/^\d+(\.\d+)?$/.test(text)) return { error: '请输入非负数' };
    const [whole, fraction = ''] = text.split('.');
    const digits = fraction.replace(/0+$/, '');
    if (digits.length > config.scale) return { error: `最多 ${config.scale} 位小数` };
    // 后端要求规范小数（不带尾零、不带前导零），这里替用户规整。
    const canonical = digits ? `${whole.replace(/^0+(?=\d)/, '')}.${digits}` : whole.replace(/^0+(?=\d)/, '');
    const numeric = Number(canonical);
    if (numeric < Number(config.minimum) || numeric > Number(config.maximum))
      return { error: `需在 ${config.minimum}–${config.maximum} 之间` };
    return { value: canonical };
  }
  if (config.kindCode === 'boolean') {
    if (text !== 'true' && text !== 'false') return { error: '请选择是或否' };
    return { value: text === 'true' };
  }
  if (config.kindCode === 'single_choice') {
    if (!config.options.some((option) => option.code === text)) return { error: '请选择一项' };
    return { value: text };
  }
  return { error: '该项目暂不支持在手机端填写' };
}

function toInput(definition: Definition, value: number | string | boolean): string {
  return definition.configuration.kindCode === 'boolean' ? String(value) : String(value);
}

function MetricRows({ values }: { values: AppActivityOutcomeValueDto[] }) {
  return (
    <div className="divide-y divide-hairline">
      {values.map((value) => (
        <div key={value.valueRevisionId} className="flex items-baseline justify-between gap-4 py-2.5">
          <div className="min-w-0">
            <p className="text-sm text-ink">{value.definition.name}</p>
            <p className="mt-0.5 text-xs text-ink-3">
              {SOURCE_LABEL[value.sourceCode] ?? '其他来源'}
              {value.evidence.length > 0 ? ` · 证据 ${value.evidence.length} 份` : ' · 无证据'}
            </p>
          </div>
          <p className="shrink-0 text-right text-base font-medium text-ink tabular">
            {formatValue(value.definition, value.value)}
            {unitOf(value.definition) && (
              <span className="ml-1 text-sm font-normal text-ink-2">{unitOf(value.definition)}</span>
            )}
          </p>
        </div>
      ))}
    </div>
  );
}

interface EditorProps {
  title: string;
  description: string;
  submitLabel: string;
  definitions: EditableMetric[];
  initial: Record<string, string>;
  evidenceFor: (metricDefinitionId: string) => string[];
  uploadEvidence?: (file: File) => Promise<string>;
  blocked: boolean;
  completeSnapshot: boolean;
  loading: boolean;
  onSubmit: (values: AppActivityOutcomeValueInputDto[]) => void;
  onClose: () => void;
}

/** 录入 / 更正表单：按指标定义生成输入控件，整份快照一起提交。 */
function OutcomeEditor({
  title,
  description,
  submitLabel,
  definitions,
  initial,
  evidenceFor,
  uploadEvidence,
  blocked,
  completeSnapshot,
  loading,
  onSubmit,
  onClose,
}: EditorProps) {
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [attempted, setAttempted] = useState(false);
  const [newEvidence, setNewEvidence] = useState<Record<string, string[]>>({});
  const [uploading, setUploading] = useState(false);

  const addEvidence = async (metricDefinitionId: string, file: File) => {
    if (!uploadEvidence || uploading || loading || blocked) return;
    setUploading(true);
    try {
      const id = await uploadEvidence(file);
      setNewEvidence((previous) => ({
        ...previous,
        [metricDefinitionId]: [...(previous[metricDefinitionId] ?? []), id],
      }));
    } finally {
      setUploading(false);
    }
  };

  const change = (metricDefinitionId: string, text: string) => {
    setValues((previous) => ({ ...previous, [metricDefinitionId]: text }));
    setErrors((previous) => ({ ...previous, [metricDefinitionId]: '' }));
  };

  const submit = () => {
    setAttempted(true);
    const nextErrors: Record<string, string> = {};
    const payload: AppActivityOutcomeValueInputDto[] = [];
    if (uploading || blocked) return;
    for (const { metricDefinitionId, definition } of definitions) {
      const raw = values[metricDefinitionId] ?? '';
      if (!raw.trim() && !completeSnapshot) {
        if (newEvidence[metricDefinitionId]?.length) nextErrors[metricDefinitionId] = '有证据的统计项目需要填写值';
        continue;
      }
      const parsed = parseInput(definition, raw);
      if ('error' in parsed) {
        nextErrors[metricDefinitionId] = parsed.error;
        continue;
      }
      payload.push({
        metricDefinitionId,
        value: parsed.value,
        evidenceAttachmentIds: [...evidenceFor(metricDefinitionId), ...(newEvidence[metricDefinitionId] ?? [])],
      });
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0 || payload.length === 0) return;
    onSubmit(payload);
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={title}
      description={description}
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" block onClick={onClose} disabled={loading || uploading}>
            取消
          </Button>
          <Button
            variant="primary"
            block
            onClick={submit}
            loading={loading}
            disabled={blocked || uploading || !Object.values(values).some((value) => value.trim())}
          >
            {submitLabel}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {blocked && <p role="alert" className="text-sm text-warn-ink">统计项目或草稿版本已更新，请重新打开录入后核对。</p>}
        {definitions.map(({ metricDefinitionId, definition, required }) => {
          const id = `metric-${metricDefinitionId}`;
          const config = definition.configuration;
          const value = values[metricDefinitionId] ?? '';
          const error = attempted ? errors[metricDefinitionId] : undefined;
          const evidenceCount = evidenceFor(metricDefinitionId).length + (newEvidence[metricDefinitionId]?.length ?? 0);
          return (
            <div key={metricDefinitionId} className="space-y-2">
              <Field
                label={unitOf(definition) ? `${definition.name}（${unitOf(definition)}）` : definition.name}
                htmlFor={id}
                required={required}
                error={error || undefined}
                hint={
                  config.kindCode === 'non_negative_integer'
                    ? `${config.minimum}–${config.maximum} 的整数`
                    : config.kindCode === 'non_negative_decimal'
                      ? `${config.minimum}–${config.maximum}，最多 ${config.scale} 位小数`
                      : undefined
                }
              >
                {config.kindCode === 'boolean' ? (
                  <Select
                    id={id}
                    value={value}
                    invalid={!!error}
                    onChange={(event) => change(metricDefinitionId, event.target.value)}
                  >
                    <option value="">请选择</option>
                    <option value="true">是</option>
                    <option value="false">否</option>
                  </Select>
                ) : config.kindCode === 'single_choice' ? (
                  <Select
                    id={id}
                    value={value}
                    invalid={!!error}
                    onChange={(event) => change(metricDefinitionId, event.target.value)}
                  >
                    <option value="">请选择</option>
                    {config.options.map((option) => (
                      <option key={option.code} value={option.code}>
                        {option.label}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Input
                    id={id}
                    value={value}
                    invalid={!!error}
                    inputMode={config.kindCode === 'non_negative_integer' ? 'numeric' : 'decimal'}
                    placeholder={config.kindCode === 'non_negative_integer' ? '非负整数' : '非负数'}
                    onChange={(event) => change(metricDefinitionId, event.target.value)}
                  />
                )}
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs text-ink-3">证据 {evidenceCount} 份</p>
                {uploadEvidence && (
                  <ActivityImageInput
                    label={`添加${definition.name}证据图片`}
                    disabled={loading || uploading || blocked || evidenceCount >= 20}
                    upload={(file) => addEvidence(metricDefinitionId, file)}
                  />
                )}
              </div>
            </div>
          );
        })}
        <p className="text-xs text-ink-3">
          {completeSnapshot ? '保存更正时需要保留整份统计项目结果。' : '草稿可分次填写。'}
          确认正式成果前，请填完必填统计项目，并为每项已填统计项目附上本活动的证据。
        </p>
      </div>
    </Sheet>
  );
}

export default function OutcomesPage() {
  const { activityId = '' } = useParams();
  const activity = useManagedActivity(activityId, true);
  const needsCheck = useNeedsReviewCheck(activityId);
  if (needsCheck && !accessDenied(activity.error)) return <ReviewCheckLink activityId={activityId} />;
  if (activity.isError) return (
    <>
      <TopBar title="成果" back="/manage" />
      <ErrorState title="读不到这个活动" error={activity.error} onRetry={() => void activity.refetch()} />
    </>
  );
  if (!activity.isFetchedAfterMount || !activity.data) return <Skeleton className="h-20" />;
  return <ActivityOutcomes key={activityId} activityId={activityId} title={activity.data.activity.title} />;
}

function ActivityOutcomes({ activityId, title }: { activityId: string; title: string }) {
  const queryClient = useQueryClient();
  const report = useOutcomeReport(activityId);
  const confirmed = useConfirmedOutcome(activityId);
  const selection = useMetricSelection(activityId);
  const history = useOutcomeHistory(activityId);
  const revisions = flattenPages(history.data?.pages);
  const latest = revisions[0];
  const latestDetail = useOutcomeDetail(activityId, latest?.outcomeRevisionId ?? null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const detail = useOutcomeDetail(activityId, detailId);
  const [editorAnchor, setEditorAnchor] = useState<EntryAnchor | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const editorOp = useOperationKey();
  const confirmOp = useOperationKey();
  const cancelOp = useOperationKey();

  const invalidate = () => queryClient.invalidateQueries({ queryKey: outcomeKeys.all });

  const record = useAppMutation({
    mutationFn: (body: AppRecordActivityOutcomeDto) =>
      api.app.AppManagedActivityOutcomesControllerRecord(activityId, body).then((response) => response.data),
    successMessage: '草稿已保存',
    onSuccess: () => {
      void invalidate();
      setEditorAnchor(null);
      editorOp.rotate();
    },
  });
  const prepare = useAppMutation({
    mutationFn: (
      body: Parameters<typeof api.app.AppManagedActivityOutcomeFinalizationsControllerPrepare>[1],
    ) =>
      api.app
        .AppManagedActivityOutcomeFinalizationsControllerPrepare(activityId, body)
        .then((response) => response.data),
    successMessage: '更正草稿已保存',
    onSuccess: () => {
      void invalidate();
      setEditorAnchor(null);
      editorOp.rotate();
    },
  });
  const confirmOutcome = useAppMutation({
    mutationFn: (
      body: Parameters<typeof api.app.AppManagedActivityOutcomeFinalizationsControllerConfirm>[1],
    ) =>
      api.app
        .AppManagedActivityOutcomeFinalizationsControllerConfirm(activityId, body)
        .then((response) => response.data),
    successMessage: '成果已确认',
    onSuccess: () => {
      void invalidate();
      setConfirmOpen(false);
      confirmOp.rotate();
    },
  });
  const cancelCorrection = useAppMutation({
    mutationFn: (
      body: Parameters<typeof api.app.AppManagedActivityOutcomeFinalizationsControllerCancel>[2],
    ) =>
      api.app
        .AppManagedActivityOutcomeFinalizationsControllerCancel(
          activityId,
          latest?.outcomeRevisionId ?? '',
          body,
        )
        .then((response) => response.data),
    successMessage: '更正已取消',
    onSuccess: () => {
      void invalidate();
      setCancelOpen(false);
      cancelOp.rotate();
    },
  });

  const formal = confirmed.data ?? null;
  const draft = latest?.statusCode === 'draft' ? (latestDetail.data ?? null) : null;
  const status = report.data?.activityStatusCode ?? '';
  const requirement = report.data?.metricRequirementCode ?? 'unconfigured';
  const isCorrection = !!formal;
  const canCorrect = report.isSuccess && report.data.actions?.canCorrect === true;
  const canConfirm = report.isSuccess && report.data.actions?.canConfirm === true;
  const correctionUnavailable = report.data?.actions
    ? '当前无法更正正式成果，请核对活动状态和你的成果更正权限。'
    : '暂时无法核实本活动的成果更正权限。';

  const entry = useOutcomeEntryContext(requirement === 'required' && !isCorrection ? activityId : undefined);
  const correctionSource = latestDetail.data;
  const correctionDefinitions = (draft ?? correctionSource ?? formal)?.values ?? [];
  const definitions: EditableMetric[] = isCorrection ? correctionDefinitions : entry.data?.definitions ?? [];
  const currentAnchor: EntryAnchor | null = isCorrection
    ? correctionSource
      ? {
          metricSetVersionId: correctionSource.metricSetVersionId,
          metricSetDefinitionHash: correctionSource.metricSetDefinitionHash,
          expectedRevision: latest?.revision ?? 0,
        }
      : null
    : entry.isSuccess && !history.isPending && !history.isError &&
      (latest?.statusCode !== 'draft' || !!draft) &&
      entry.data.expectedRevision === (latest?.revision ?? 0)
      ? entry.data
      : null;
  const editorStale = !sameAnchor(editorAnchor, currentAnchor);
  const openEditor = () => setEditorAnchor(currentAnchor);

  const evidencePool = useMemo(() => {
    const pool = new Map<string, string[]>();
    for (const value of [...(latestDetail.data?.values ?? []), ...(formal?.values ?? [])]) {
      const ids = value.evidence.map((item) => item.attachmentId);
      if (ids.length > 0 && !pool.has(value.metricDefinitionId)) pool.set(value.metricDefinitionId, ids);
    }
    return pool;
  }, [latestDetail.data, formal]);

  const editorInitial = useMemo(() => {
    const source = draft ?? formal;
    const initial: Record<string, string> = {};
    for (const value of source?.values ?? [])
      initial[value.metricDefinitionId] = toInput(value.definition, value.value);
    return initial;
  }, [draft, formal]);

  // 确认时每项都要有证据：先用草稿自带的，没有再沿用正式成果里同一指标的。
  const confirmPlan = useMemo(() => {
    if (!draft) return { values: [] as AppOutcomeFinalizationSelectionDto[], missing: [] as string[] };
    const values: AppOutcomeFinalizationSelectionDto[] = [];
    const missing: string[] = [];
    for (const value of draft.values) {
      const own = value.evidence.map((item) => item.attachmentId);
      const evidenceAttachmentIds = own.length > 0 ? own : (evidencePool.get(value.metricDefinitionId) ?? []);
      if (evidenceAttachmentIds.length === 0) missing.push(value.definition.name);
      values.push({
        metricDefinitionId: value.metricDefinitionId,
        sourceKind: 'manual',
        sourceValueId: value.valueRevisionId,
        evidenceAttachmentIds,
      });
    }
    return { values, missing };
  }, [draft, evidencePool]);

  const blocked = (() => {
    if (!draft) return null;
    if (!FINALIZABLE.has(status)) return '活动完结或终止后才能确认成果。';
    if (!isCorrection && currentAnchor && entry.data) {
      const entered = new Set(draft.values.map((value) => value.metricDefinitionId));
      const required = entry.data.definitions.filter((item) => item.required && !entered.has(item.metricDefinitionId));
      if (required.length > 0) return `请先填写必填统计项目「${required.map((item) => item.definition.name).join('」「')}」。`;
    }
    if (confirmPlan.missing.length > 0)
      return `请先为「${confirmPlan.missing.join('」「')}」补齐活动证据。`;
    return null;
  })();

  const submitEditor = (values: AppActivityOutcomeValueInputDto[]) => {
    if (!editorAnchor || editorStale || (isCorrection && !canCorrect)) return;
    const base = {
      operationKey: editorOp.key,
      metricSetVersionId: editorAnchor.metricSetVersionId,
      metricSetDefinitionHash: editorAnchor.metricSetDefinitionHash,
    };
    if (formal) {
      const correctionValues: AppOutcomeCorrectionValueDto[] = values.map((value) => ({
        metricDefinitionId: value.metricDefinitionId,
        sourceKind: 'manual',
        value: value.value,
        evidenceAttachmentIds: value.evidenceAttachmentIds ?? [],
      }));
      prepare.mutate({
        ...base,
        expectedLatestRevision: editorAnchor.expectedRevision,
        expectedConfirmedRevision: formal.revision,
        values: correctionValues,
      });
      return;
    }
    record.mutate({ ...base, expectedRevision: editorAnchor.expectedRevision, values });
  };

  const submitConfirm = () => {
    if (!canConfirm || blocked || !draft || !latest) return;
    confirmOutcome.mutate({
      operationKey: confirmOp.key,
      expectedLatestRevision: latest.revision,
      expectedConfirmedRevision: formal?.revision ?? 0,
      metricSetVersionId: draft.metricSetVersionId,
      metricSetDefinitionHash: draft.metricSetDefinitionHash,
      manualDraftId: draft.outcomeRevisionId,
      values: confirmPlan.values,
    });
  };

  const submitCancel = () => {
    if (!canCorrect || !latest) return;
    cancelCorrection.mutate({
      operationKey: cancelOp.key,
      expectedLatestRevision: latest.revision,
      expectedConfirmedRevision: formal?.revision ?? 0,
    });
  };

  const header = (
    <TopBar title="成果" subtitle={title} back={`/manage/activities/${activityId}`} />
  );

  if (report.isPending || confirmed.isPending) {
    return (
      <div>
        {header}
        <div className="space-y-4 px-4 pt-4" aria-hidden>
          <Skeleton className="h-32 rounded-card" />
          <Skeleton className="h-40 rounded-card" />
          <Skeleton className="h-28 rounded-card" />
        </div>
      </div>
    );
  }

  if (report.isError || !report.data) {
    const denied = isApiError(report.error) && report.error.isNotFound;
    return (
      <div>
        {header}
        {denied ? (
          <EmptyState
            icon={<ShieldCheck size={22} />}
            title="看不到这个活动的成果"
            description="活动不存在或不可访问。发起人（草稿）或现任负责人也需要该活动所在组织的成果读取权限；请联系组织管理员核对。"
            action={
              <ButtonLink to="/manage" variant="secondary">
                回到管理
              </ButtonLink>
            }
            className="pt-16"
          />
        ) : (
          <ErrorState error={report.error} onRetry={() => void report.refetch()} className="pt-16" />
        )}
      </div>
    );
  }

  const pointer = selection.data?.metricSetPointer ?? null;
  const canEdit = requirement === 'required' && !!currentAnchor && definitions.length > 0
    && (!isCorrection || canCorrect);
  const entryDenied = isApiError(entry.error) && (entry.error.isForbidden || entry.error.isNotFound);

  return (
    <div>
      {header}
      <div className="space-y-6 pt-4 pb-8">
        {/* 正式成果：一屏的主角数字 */}
        <Section>
          <Card>
            {formal ? (
              <>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-ink-2">正式成果</div>
                    <div className="mt-1 flex items-baseline gap-1.5">
                      <span className="text-hero font-semibold tracking-tight text-ink">
                        第 {formal.revision} 版
                      </span>
                    </div>
                    <p className="mt-2 text-sm text-ink-2">确认于 {fmtDateTime(formal.confirmedAt)}</p>
                  </div>
                  <StatusBadge tone="ok" size="md">
                    已确认
                  </StatusBadge>
                </div>
                <MetricRows values={formal.values} />
              </>
            ) : (
              <div className="py-2">
                <div className="flex items-center gap-2 text-ink-2">
                  <Award size={18} />
                  <span className="text-sm font-medium">正式成果</span>
                </div>
                <p className="mt-2 text-md font-medium text-ink">还没有正式成果</p>
                <p className="mt-1 text-sm text-ink-2">
                  {requirement === 'required'
                    ? FINALIZABLE.has(status)
                      ? '录入草稿并确认后，这里会出现正式成果。'
                      : '活动完结或终止后，才能把草稿确认为正式成果。'
                    : requirement === 'not_required'
                      ? '本活动不要求填报成果统计项目。'
                      : status === 'draft'
                        ? '还未选择是否填报成果。请在活动设置中选择。'
                        : '本活动尚未配置成果统计项目，请联系负责人核对。'}
                </p>
              </div>
            )}
          </Card>
        </Section>

        {/* 待处理：草稿 / 更正 */}
        {requirement === 'required' && (
          <Section
            title={isCorrection ? '更正' : '草稿'}
            hint={
              isCorrection
                ? '确认更正前，正式成果保持不变。'
                : '确认前可以反复录入，每次保存都是一份完整记录。'
            }
          >
            {draft ? (
              <Card>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-md font-semibold text-ink">
                      {isCorrection ? '更正草稿' : '人工草稿'} · 第 {draft.revision} 版
                    </p>
                    <p className="mt-0.5 text-sm text-ink-2">保存于 {fmtDateTime(draft.createdAt)}</p>
                  </div>
                  <StatusBadge tone={toneOf(OUTCOME_STATUS, draft.statusCode)}>
                    {labelOf(OUTCOME_STATUS, draft.statusCode)}
                  </StatusBadge>
                </div>
                <MetricRows values={draft.values} />
                {blocked && (
                  <p className="mt-3 rounded-control bg-surface-2 px-3 py-2 text-sm text-ink-2">{blocked}</p>
                )}
                {isCorrection && !canCorrect && (
                  <p className="mt-3 text-sm text-ink-2">{correctionUnavailable}</p>
                )}
                {!blocked && !canConfirm && (
                  <p className="mt-3 text-sm text-ink-2">当前无法确认成果，请核对你的成果确认权限。</p>
                )}
                <div className="mt-4 flex flex-wrap gap-2">
                  {canConfirm && (
                    <Button variant="primary" onClick={() => setConfirmOpen(true)} disabled={!!blocked}>
                      {isCorrection ? '确认更正' : '确认成果'}
                    </Button>
                  )}
                  {(!isCorrection || canCorrect) && (
                    <Button
                      variant="secondary"
                      icon={<PencilLine size={16} />}
                      onClick={openEditor}
                      disabled={!canEdit}
                    >
                      {isCorrection ? '修改更正' : '重新录入'}
                    </Button>
                  )}
                  {isCorrection && canCorrect && (
                    <Button variant="danger" onClick={() => setCancelOpen(true)}>
                      取消更正
                    </Button>
                  )}
                </div>
              </Card>
            ) : (
              <Card>
                <p className="text-md font-medium text-ink">
                  {isCorrection ? '没有待确认的更正' : '还没有草稿'}
                </p>
                <p className="mt-1 text-sm text-ink-2">
                  {canEdit
                    ? isCorrection
                      ? '需要修正正式成果时，发起一份更正草稿。'
                      : '把统计项目取值录入成草稿，确认后成为正式成果。'
                    : isCorrection && !canCorrect
                      ? correctionUnavailable
                      : entry.isPending && !isCorrection
                      ? '正在读取本活动选择的统计项目。'
                      : entryDenied
                        ? '当前无法录入。请核对活动的统计项目设置和你的成果录入权限。'
                        : '暂时无法读取本活动的统计项目。'}
                </p>
                {entry.isError && !entryDenied && !isCorrection && (
                  <Button variant="secondary" className="mt-2" onClick={() => void entry.refetch()}>重新读取统计项目</Button>
                )}
                {canEdit && (
                  <div className="mt-4">
                    <Button
                      variant={formal ? 'secondary' : 'primary'}
                      icon={<FilePlus2 size={16} />}
                      onClick={openEditor}
                    >
                      {isCorrection ? '发起更正' : '录入草稿'}
                    </Button>
                  </div>
                )}
              </Card>
            )}
          </Section>
        )}

        {/* 统计项目要求 */}
        <Section title="统计项目要求">
          <Card>
            <KeyValue
              items={[
                {
                  label: '填报要求',
                  value: (
                    <StatusBadge tone={toneOf(METRIC_REQUIREMENT, requirement)}>
                      {labelOf(METRIC_REQUIREMENT, requirement)}
                    </StatusBadge>
                  ),
                },
                { label: '成果统计项目', value: pointer || selection.data?.metricSetName ? metricSetLabel(selection.data?.metricSetName) : '—' },
                { label: '选择版本', value: `第 ${report.data.metricSelectionRevision} 版` },
                ...(isCorrection
                  ? [{ label: '可否更正成果', value: canEdit ? '可以' : '暂不可用' }]
                  : requirement === 'required'
                    ? [{
                        label: '可否继续录入',
                        value: canEdit ? '可以' : entry.isPending || history.isPending ? '读取中' : '暂不可用',
                      }]
                    : []),
              ]}
            />
            <ButtonLink to={`/manage/activities/${activityId}/setup?tab=policy`} variant="secondary">
              打开活动设置
            </ButtonLink>
          </Card>
        </Section>

        <MetricCandidatesSection key={activityId} activityId={activityId} isDraft={status === 'draft'} />

        {/* 历史版本 */}
        <Section
          title="历史版本"
          hint={
            revisions.length > 0 ? `共 ${history.data?.pages[0]?.total ?? revisions.length} 版` : undefined
          }
        >
          {revisions.length === 0 ? (
            <Card>
              <p className="text-sm text-ink-2">还没有任何成果版本。</p>
            </Card>
          ) : (
            <Card flush>
              <List>
                {revisions.map((revision) => (
                  <ListRow
                    key={revision.outcomeRevisionId}
                    title={`第 ${revision.revision} 版`}
                    subtitle={`${fmtRelative(revision.createdAt)} · ${fmtDateTime(revision.createdAt)}`}
                    meta={
                      <StatusBadge tone={toneOf(OUTCOME_STATUS, revision.statusCode)}>
                        {labelOf(OUTCOME_STATUS, revision.statusCode)}
                      </StatusBadge>
                    }
                    onClick={() => setDetailId(revision.outcomeRevisionId)}
                  />
                ))}
              </List>
              <LoadMore
                loading={history.isFetchingNextPage}
                hasMore={!!history.hasNextPage}
                onClick={() => void history.fetchNextPage()}
                endLabel={revisions.length > 3 ? '没有更多版本了' : ''}
              />
            </Card>
          )}
        </Section>
      </div>

      {editorAnchor && (!isCorrection || canCorrect) && (
        <OutcomeEditor
          title={isCorrection ? '修改更正' : draft ? '重新录入' : '录入草稿'}
          description={
            isCorrection ? '保存后会替换当前的更正草稿，正式成果不变。' : '保存后会替换当前的草稿。'
          }
          submitLabel={isCorrection ? '保存更正草稿' : '保存草稿'}
          definitions={definitions}
          initial={editorInitial}
          evidenceFor={(metricDefinitionId) => evidencePool.get(metricDefinitionId) ?? []}
          uploadEvidence={canEdit && !editorStale ? (file) => uploadActivityImage(activityId, file) : undefined}
          blocked={editorStale}
          completeSnapshot={isCorrection}
          loading={record.isPending || prepare.isPending}
          onSubmit={submitEditor}
          onClose={() => setEditorAnchor(null)}
        />
      )}

      <ConfirmDialog
        open={confirmOpen && canConfirm}
        title={isCorrection ? '确认更正' : '确认成果'}
        description={
          isCorrection
            ? `确认后，第 ${latest?.revision ?? 0} 版成为正式成果，原来的第 ${formal?.revision ?? 0} 版转为历史。`
            : `确认后，第 ${latest?.revision ?? 0} 版成为正式成果，草稿转为历史。`
        }
        confirmLabel={isCorrection ? '确认更正' : '确认成果'}
        loading={confirmOutcome.isPending}
        onConfirm={submitConfirm}
        onCancel={() => setConfirmOpen(false)}
      />

      <ConfirmDialog
        open={cancelOpen && canCorrect}
        title="取消更正"
        description={`第 ${latest?.revision ?? 0} 版更正草稿会作废并留在历史里，正式成果保持不变。`}
        confirmLabel="取消更正"
        danger
        loading={cancelCorrection.isPending}
        onConfirm={submitCancel}
        onCancel={() => setCancelOpen(false)}
      />

      <Sheet
        open={!!detailId}
        onClose={() => setDetailId(null)}
        title={detail.data ? `第 ${detail.data.revision} 版` : '成果版本'}
        description={detail.data ? `保存于 ${fmtDateTime(detail.data.createdAt)}` : undefined}
      >
        {detail.isPending ? (
          <Skeleton className="h-40 rounded-card" />
        ) : detail.isError || !detail.data ? (
          <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
        ) : (
          <div className="space-y-4">
            <KeyValue
              items={[
                {
                  label: '状态',
                  value: (
                    <StatusBadge tone={toneOf(OUTCOME_STATUS, detail.data.statusCode)}>
                      {labelOf(OUTCOME_STATUS, detail.data.statusCode)}
                    </StatusBadge>
                  ),
                },
                { label: '成果版本', value: `第 ${detail.data.revision} 版` },
              ]}
            />
            <div>
              <h3 className="mb-1 flex items-center gap-1.5 text-sm font-medium text-ink-2">
                <History size={15} />
                统计项目取值
              </h3>
              <MetricRows values={detail.data.values} />
            </div>
            {detail.data.statusCode === 'superseded' && <Tag>已被后续版本替代</Tag>}
          </div>
        )}
      </Sheet>
    </div>
  );
}
