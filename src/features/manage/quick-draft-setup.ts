import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { api } from '@/api/client';
import type {
  AppManagedActivityDetailDto as Detail,
  AppManagedActivitySessionDto,
  AppSelectActivityMetricSetDto,
  CreateAppManagedActivitySessionDto,
} from '@/api/generated/app/types';
import { withSignal } from '@/api/transport';
import { useSession } from '@/auth/session';
import { metricSetLabel } from '@/lib/labels';
import { assertReviewWritable, reviewKey } from './initial-review-record';
import { awaitingReview, ownDraft, readManagedDetail } from './managed-access';
import { currentCreator, isNewQuickDraft, readMetricSuggestion, rememberWholeSession, wholeSessionId, type CreationScope } from './quick-activity-input';

// 不用详情上的总数代替有效场次。已取消的场次仍占用编号，不可当作空稿。
async function readSessions(id: string, signal: AbortSignal) {
  const pageSize = 100;
  for (let page = 1; ; page += 1) {
    signal.throwIfAborted();
    const { data } = await withSignal(signal, () =>
      api.app.AppManagedActivitiesControllerListSessions(id, { page, pageSize }),
    );
    const rows: AppManagedActivitySessionDto[] = data.items;
    if (
      rows.some((item) => item.activityId !== id || !item.sessionId) ||
      !Number.isSafeInteger(data.total) ||
      data.total < (page - 1) * pageSize + rows.length
    ) {
      throw new Error('无法核对本场的场次');
    }
    if (rows.some((item) => item.statusCode === 'scheduled')) return 'scheduled';
    if (!data.total) return 'empty';
    if (rows.length !== Math.min(pageSize, data.total - (page - 1) * pageSize))
      throw new Error('场次信息不完整');
    if (page * pageSize >= data.total) return 'inactive';
  }
}

async function readMetrics(id: string, signal: AbortSignal) {
  const { data } = await withSignal(signal, () => api.app.AppManagedActivityMetricsControllerGet(id));
  if (
    data.activityId !== id ||
    !Number.isSafeInteger(data.metricSelectionRevision) ||
    data.metricSelectionRevision < 0
  )
    throw new Error('无法核对本场的成果要求');
  const pointer = data.metricSetPointer;
  const required = data.metricRequirementCode === 'required' && pointer?.id;
  const optional = data.metricRequirementCode === 'not_required' && !pointer;
  const version = pointer && pointer.version > 0 ? ' · 第 ' + pointer.version + ' 版' : '';
  return {
    configured: data.selectable && (!!required || optional),
    label: required ? '必须填报 · ' + metricSetLabel(data.metricSetName) + version : optional ? '无需填报' : '',
    unconfigured: data.metricRequirementCode === 'unconfigured' && !data.metricSetPointer,
    revision: data.metricSelectionRevision,
  };
}

export async function readPrerequisites(id: string, scope: CreationScope, signal: AbortSignal, stamp?: string) {
  if (scope.version !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
  const [sessions, metrics, quick] = await Promise.all([
    readSessions(id, signal),
    readMetrics(id, signal),
    isNewQuickDraft(id, scope),
  ]);
  signal.throwIfAborted();
  if (scope.version !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
  const suggestion = readMetricSuggestion(id, quick && metrics.unconfigured ? stamp : undefined);
  const wholeSession = quick && sessions === 'scheduled' ? wholeSessionId(id) : undefined;
  return { sessions, metrics, quick, suggestion, wholeSession };
}

export type DraftStep =
  | { kind: 'session'; body: CreateAppManagedActivitySessionDto }
  | { kind: 'metric'; body: AppSelectActivityMetricSetDto };

export function initialDraft(detail: Detail) {
  return (
    !detail.publishReview.emergencyDraft &&
    !detail.publishReview.latestRequestId &&
    !detail.publishReview.status &&
    !awaitingReview(detail)
  );
}

// 不用本机标记判断权限。保存前重查本人、当前对象和对应的条件，两个动作不能互相触发。
export async function saveDraftStep(
  detail: Detail,
  scope: CreationScope,
  step: DraftStep,
  signal: AbortSignal,
) {
  const { activity } = detail;
  const id = activity.id;
  const guard = () => {
    signal.throwIfAborted();
    if (!navigator.onLine || !currentCreator(scope)) throw new IdentityChangedError();
    assertReviewWritable(reviewKey(id, scope.userId, scope.memberId));
  };
  guard();
  await useSession.getState().reloadIdentity();
  guard();
  const current = await readManagedDetail(id, scope, signal);
  guard();
  if (
    !ownDraft(current, scope.memberId) ||
    !initialDraft(current) ||
    !(await isNewQuickDraft(id, scope)) ||
    current.activity.updatedAt !== activity.updatedAt ||
    current.activity.workflowRevision !== activity.workflowRevision ||
    current.activity.organizationId !== activity.organizationId
  )
    return 'changed';
  guard();
  if (step.kind === 'session') {
    // 同一活动内编号唯一。整场路径只用 S1，冲突或网络中断绝不换号补写。
    if (
      current.counts.sessions !== 0 ||
      step.body.code !== 'S1' ||
      (await readSessions(id, signal)) !== 'empty'
    )
      return 'changed';
    guard();
    const { data } = await api.app.AppManagedActivitiesControllerCreateSession(id, step.body);
    if (
      !data.sessionId ||
      data.activityId !== id ||
      data.code !== step.body.code ||
      data.statusCode !== 'scheduled'
    )
      return 'unknown';
    guard();
    rememberWholeSession(id, data.sessionId);
  } else {
    const metrics = await readMetrics(id, signal);
    if (!metrics.unconfigured || metrics.revision !== step.body.expectedRevision) return 'changed';
    guard();
    const { data } = await api.app.AppManagedActivityMetricsControllerSelect(id, step.body);
    const selection = step.body.metricSelection;
    if (
      data.activityId !== id ||
      data.metricRequirementCode !== selection.metricRequirementCode ||
      data.metricSetPointer?.id !== selection.metricSetPointer?.id ||
      data.metricSetPointer?.version !== selection.metricSetPointer?.version ||
      data.metricSetPointer?.definitionHash !== selection.metricSetPointer?.definitionHash ||
      data.metricSelectionRevision <= metrics.revision
    )
      return 'unknown';
  }
  guard();
  return 'saved';
}
