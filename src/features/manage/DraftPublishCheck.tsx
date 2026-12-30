import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { authBridge } from '@/api/auth-bridge';
import { errorMessage, isApiError, isResultUnknown } from '@/api/errors';
import type { AppManagedActivityDetailDto as Detail } from '@/api/generated/app/types';
import { outcomeKeys } from '@/features/outcomes/api';
import { SelectionEditor } from '@/features/outcomes/MetricSelectionSection';
import { useOnline } from '@/lib/hooks';
import { useAppMutation } from '@/lib/query';
import { Button, ButtonLink, Sheet } from '@/ui';
import { manageKeys } from './api';
import { accessDenied, useManagementScope } from './managed-access';
import { createdStamp, forgetCreatedDraft } from './quick-activity-input';
import { initialDraft, readPrerequisites, saveDraftStep, type DraftStep } from './quick-draft-setup';
import { setupKeys } from './setup-api';

const SessionSheet = lazy(() =>
  import('./ActivitySetupPage').then(({ SessionSheet }) => ({ default: SessionSheet })),
);

export function useDraftPublishCheck(detail?: Detail) {
  const id = detail?.activity.id;
  const stamp = detail && createdStamp(detail.activity);
  const scope = useManagementScope();
  const client = useQueryClient();
  const active = useRef<AbortController | null>(null);
  // 重读时办理按钮会随旧权限卸载。等新按钮实际出现，再恢复键盘位置。
  const rechecking = useRef(false);
  const attach = useCallback((button: HTMLButtonElement | null) => {
    if (!button || !rechecking.current) return;
    rechecking.current = false;
    if (document.activeElement !== document.body) return;
    button.focus({ preventScroll: true });
    button.scrollIntoView?.({ block: 'nearest' });
  }, []);
  const focusAfterSave = useRef(false);
  const takeFocus = useCallback(() => {
    const pending = focusAfterSave.current;
    focusAfterSave.current = false;
    return pending;
  }, []);
  const query = useQuery({
    queryKey: ['manage', 'draft-check', id, scope.key, stamp],
    enabled: !!id,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    queryFn: ({ signal }) => readPrerequisites(id!, scope, signal, stamp),
  });
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [id, scope.key],
  );
  const mutation = useAppMutation({
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    showErrorToast: false,
    mutationFn: ({
      detail,
      step,
      controller,
    }: {
      detail: Detail;
      step: DraftStep;
      key: string;
      controller: AbortController;
    }) => saveDraftStep(detail, scope, step, controller.signal),
    onSettled: async (_, error, { detail, step, controller }) => {
      if (controller.signal.aborted || scope.version !== authBridge.getIdentityVersion()) return;
      const activityId = detail.activity.id;
      if (accessDenied(error)) forgetCreatedDraft(activityId);
      focusAfterSave.current = true;
      // 所有结果（包括编号碰撞和回执丢失）只重读本场，不重放写操作。
      await Promise.all([
        client.invalidateQueries({ queryKey: manageKeys.detail(activityId) }),
        client.invalidateQueries({ queryKey: ['manage', 'draft-check', activityId] }),
        client.invalidateQueries({ queryKey: manageKeys.list() }),
        client.invalidateQueries({
          queryKey:
            step.kind === 'session' ? setupKeys.sessions(activityId) : outcomeKeys.selection(activityId),
        }),
      ]);
      if (active.current === controller) active.current = null;
    },
  });
  function save(detail: Detail, step: DraftStep) {
    if (!id || detail.activity.id !== id || active.current || mutation.isPending || !navigator.onLine) return;
    const controller = new AbortController();
    active.current = controller;
    mutation.mutate({ detail, step, key: scope.key, controller });
  }
  const result = id && query.isSuccess && query.isFetchedAfterMount && !query.isFetching ? query.data : null;
  const ready = result?.sessions === 'scheduled' && result.metrics.configured;
  const submitted = mutation.variables;
  let notice = '';
  let savedStep: DraftStep['kind'] | undefined;
  if (result && !mutation.isPending && submitted?.detail.activity.id === id && submitted?.key === scope.key) {
    const session = submitted.step.kind === 'session';
    const subject = session ? '场次' : '成果要求';
    const exists = session ? result.sessions === 'scheduled' : result.metrics.configured;
    if (mutation.data === 'saved' && exists) {
      savedStep = submitted.step.kind;
      notice = subject + '已保存';
    } else if (exists) notice = '已重新核对，当前已有' + subject + '。请查看最新设置。';
    else if (mutation.data === 'changed') notice = '内容或权限已变化，本次未写入。请核对后再操作。';
    else if (isApiError(mutation.error) && !isResultUnknown(mutation.error))
      notice = errorMessage(mutation.error);
    else notice = '未能确认' + subject + '是否保存，请先在活动设置中核对。';
  }
  return {
    result,
    ready,
    failed: query.isError,
    retry: () => void query.refetch(),
    saving: mutation.isPending,
    save,
    notice,
    savedStep,
    acknowledge: savedStep && ready ? mutation.reset : undefined,
    takeFocus,
    recheckFocus: { request: () => { rechecking.current = true; }, attach },
    key: scope.key,
  };
}

type Check = ReturnType<typeof useDraftPublishCheck>;

export function DraftPublishCheck({
  detail,
  check,
}: {
  detail: Detail;
  check: Check;
}) {
  const { result, failed, retry, notice, takeFocus, saving } = check;
  const { activity } = detail;
  const id = activity.id;
  const [edit, setEdit] = useState<'session' | 'metric'>();
  const sessionButton = useRef<HTMLButtonElement>(null);
  const metricButton = useRef<HTMLButtonElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const online = useOnline();
  useEffect(() => {
    if (!notice || !takeFocus()) return;
    const next = sessionButton.current ?? metricButton.current ?? feedback.current;
    next?.focus({ preventScroll: true });
    next?.scrollIntoView?.({ block: 'nearest' });
  }, [notice, takeFocus]);
  if (failed)
    return (
      <div className="flex w-full flex-wrap items-center gap-2">
        <p role="alert" className="text-sm text-ink-2">
          暂时无法核对场次和成果要求。
        </p>
        <Button variant="secondary" onClick={retry}>
          重新核对
        </Button>
      </div>
    );
  if (!result)
    return (
      <p role="status" className="self-center text-sm text-ink-2">
        正在核对发布条件…
      </p>
    );
  const state = { managedDetailId: id };
  const path = '/manage/activities/' + id + '/setup?tab=';
  const quick = result.quick && initialDraft(detail);
  const first = quick && result.sessions === 'empty' && detail.counts.sessions === 0;
  const choose = quick && result.metrics.unconfigured;
  const close = () => {
    if (!saving) setEdit(undefined);
  };
  const message = notice && (
    <p ref={feedback} tabIndex={-1} role="status" className="w-full scroll-my-20 text-sm text-ink-2">
      {notice}
    </p>
  );
  const savedChoice = result.metrics.label && (
    <p className="w-full text-sm wrap-anywhere text-ink-2">成果要求 · {result.metrics.label}</p>
  );
  if (check.ready) {
    const count = detail.counts.sessions;
    const sessionSummary = count === 1 ? '已安排 1 场' : count != null && count > 1 ? `共 ${count} 场` : '已安排';
    const lastSave = check.savedStep;
    return (
      <div className="w-full space-y-2 pb-1">
        <div
          role="group"
          aria-label="场次与成果"
          className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-sm"
        >
          {lastSave === 'session' ? message : <span className="text-ink-2">活动场次</span>}
          <p>{sessionSummary}</p>
          {lastSave === 'metric' ? message : <span className="text-ink-2">成果要求</span>}
          <p className="wrap-anywhere">{result.metrics.label}</p>
        </div>
        {!check.savedStep && message}
      </div>
    );
  }
  return (
    <section className="w-full space-y-2 border-t border-hairline pt-3 text-sm">
      <h3 className="text-base font-semibold">发布前还需补充</h3>
      {message}
      {savedChoice}
      {result.sessions !== 'scheduled' && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-28 flex-1 text-ink-2">{first ? '安排活动场次' : '至少安排一个场次'}</p>
          {first ? (
            <Button ref={sessionButton} onClick={() => setEdit('session')} disabled={saving}>
              按整场安排
            </Button>
          ) : (
            <ButtonLink to={path + 'structure'} state={state} variant="secondary">
              补充场次
            </ButtonLink>
          )}
        </div>
      )}
      {!result.metrics.configured && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-28 flex-1 text-ink-2">
            {choose && result.suggestion ? (
              <>
                {result.suggestion.metricRequirementCode === 'required' ? '必须填报' : '无需填报'}
                <span className="block text-warn-ink">预选，尚未保存</span>
              </>
            ) : '是否填报成果'}
          </p>
          {choose ? (
            <Button
              ref={metricButton}
              variant={first ? 'secondary' : 'primary'}
              onClick={() => setEdit('metric')}
              disabled={saving}
            >
              选择成果要求
            </Button>
          ) : (
            <ButtonLink to={path + 'policy'} state={state} variant="secondary">
              设置成果要求
            </ButtonLink>
          )}
        </div>
      )}
      {first && (
        <ButtonLink to={path + 'structure'} state={state} className="px-0!" variant="ghost">
          自定义场次和岗位
        </ButtonLink>
      )}
      {first && edit === 'session' && (
        <Suspense fallback={<p role="status">正在打开场次…</p>}>
          <SessionSheet
            activityId={id}
            activity={activity}
            session={null}
            firstSession
            onClose={close}
            firstDraft={{
              save: (body) => check.save(detail, { kind: 'session', body }),
              busy: saving,
              offline: !online,
            }}
          />
        </Suspense>
      )}
      {choose && edit === 'metric' && (
        <Sheet open onClose={close} title="选择成果要求">
          <SelectionEditor
            activityId={id}
            organizationId={activity.organizationId}
            revision={result.metrics.revision}
            current=""
            firstDraft={{
              suggestion: result.suggestion,
              save: (body) => check.save(detail, { kind: 'metric', body }),
              cancel: close,
              busy: saving,
              offline: !online,
              scope: check.key,
            }}
          />
        </Sheet>
      )}
    </section>
  );
}
