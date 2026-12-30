import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  api,
  type EffectiveTargetDto as Target,
  type EffectiveComparisonDto as Preview,
  type ConfirmEffectiveDto,
} from '@/api/client';
import { authBridge } from '@/api/auth-bridge';
import { errorMessage, isApiError, isResultUnknown } from '@/api/errors';
import { withSignal } from '@/api/transport';
import { useAppMutation } from '@/lib/query';
import { Button, ConfirmDialog, Field, Input, Select, Sheet } from '@/ui';
import { useCommandKey } from './api';
import { editSchedule, linked, requestFor, type ScheduleForm } from './effective-schedule';
import { accessDenied, useManagementScope } from './managed-access';
import { MapPlaceField } from './MapPlaceField';
import { EffectiveConfirmation, EffectiveNote, rememberGesture, suppressRepeat } from './EffectiveConfirmation';
import { ScheduleField } from './ScheduleField';
import { changeValue, currentChanges, describeChange, sameSchedule, validTarget } from './schedule-change';

type Props = {
  id: string;
  target: Target | null | undefined;
  loading: boolean;
  error: unknown;
  reload: () => Promise<Target | null | undefined>;
};
type Review = {
  data: Preview;
  command: ConfirmEffectiveDto;
  summary: NonNullable<ReturnType<typeof describeChange>>;
};
type Editor = { base: Target; id: string; form: ScheduleForm };
type Phase =
  | { step: 'edit' | 'previewing' }
  | { step: 'review' | 'sending' | 'retry'; review: Review }
  | { step: 'unknown' | 'reading'; review: Review; received: boolean };
type Result = {
  current: Target;
  label: string;
  rows: NonNullable<ReturnType<typeof currentChanges>>;
};

function start(base: Target, id = '') {
  return { base, id, form: editSchedule(base, id) };
}

export function ScheduleChange(props: Props) {
  const { id, target, error, loading, reload } = props;
  // 失权立即卸载编辑器。权限重读为空后仍应让本次办理人知道为什么退出。
  const [revoked, setRevoked] = useState(false);
  const notice = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (revoked) notice.current?.focus();
  }, [revoked]);
  if (revoked) return (
    <p ref={notice} tabIndex={-1} role="status" className="py-2 text-sm text-ink-2">
      当前无法调整，请刷新活动核对权限。
    </p>
  );
  if (target === null || accessDenied(error)) return null;
  if (target && validTarget(target, id)) {
    return <Adjustment {...props} target={target} onAccessLost={() => setRevoked(true)} />;
  }
  if (!error && !target) return null;
  return (
    <Button variant="ghost" size="sm" disabled={loading} onClick={() => void reload().catch(() => undefined)}>
      重新核对调整权限
    </Button>
  );
}

function Adjustment({
  id, target, loading, error, reload, onAccessLost,
}: Props & { target: Target; onAccessLost: () => void }) {
  const scope = useManagementScope();
  const client = useQueryClient();
  const key = useCommandKey();
  const confirm = useAppMutation({
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    showErrorToast: false,
    mutationFn: async (command: ConfirmEffectiveDto) => {
      const { data } = await api.app.AppManagedActivitiesControllerConfirmEffective(id, command);
      return data?.activityId === id && typeof data.receiptId === 'string' && !!data.receiptId.trim();
    },
  });
  const [editor, edit] = useState<Editor>();
  const [open, display] = useState(false);
  const [phase, setPhase] = useState<Phase>({ step: 'edit' });
  const [discard, askDiscard] = useState<{ next?: string }>();
  const [message, fail] = useState('');
  const [result, finish] = useState<Result>();
  // refetch 的 Promise 可能先于观察者更新完成。旧查询值不能作为新回执的读屏结果。
  const feedbackReady = result && !error && sameSchedule(result.current, target);
  const heading = useRef<HTMLHeadingElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const request = useRef<AbortController | null>(null);
  const descriptionId = useId();
  const { step } = phase;
  const review = 'review' in phase ? phase.review : null;
  const waiting = step === 'sending' || step === 'reading';
  const checking = step === 'unknown' || step === 'reading';
  const dirty = editor && JSON.stringify(editor.form) !== JSON.stringify(editSchedule(editor.base, editor.id));

  const unsaved = dirty && (step === 'edit' || step === 'previewing' || step === 'review');
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  function cancelRead() {
    request.current?.abort();
    request.current = null;
  }
  useLayoutEffect(() => () => cancelRead(), []);
  useLayoutEffect(() => {
    if (open) {
      const h = heading.current;
      h?.parentElement?.parentElement?.scrollTo?.({ top: 0 });
      (message ? alert.current : h)?.focus({ preventScroll: true });
    } else if (feedbackReady) {
      feedback.current?.focus({ preventScroll: true });
      const overview = feedback.current?.closest('section');
      const fits = overview?.querySelector('#managed-activity-title') && overview.offsetHeight <= window.innerHeight * 0.75;
      (fits ? overview : feedback.current)?.scrollIntoView?.({ block: 'center' });
    }
  }, [open, phase, feedbackReady, message]);
  useLayoutEffect(() => {
    function onLeave() {
      if (phase.step === 'previewing' || phase.step === 'review') {
        cancelRead();
        setPhase({ step: 'edit' });
        fail('已保留本次输入，请重新核对变更。');
      } else if (phase.step === 'retry') {
        setPhase({ step: 'unknown', review: phase.review, received: false });
      }
    }
    const onVisibilityChange = () => { if (document.hidden) onLeave(); };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onLeave);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onLeave);
    };
  }, [phase]);
  function backToEdit(text = '') {
    cancelRead();
    setPhase({ step: 'edit' });
    fail(text);
  }
  function leave(next?: string) {
    askDiscard(undefined);
    backToEdit();
    if (next !== undefined && editor) edit(start(editor.base, next));
    else {
      edit(undefined);
      display(false);
    }
  }
  function close() {
    if (waiting || checking || step === 'retry') {
      if (phase.step === 'retry') setPhase({ step: 'unknown', review: phase.review, received: false });
      display(false);
    } else if (step !== 'edit') backToEdit();
    else if (dirty) askDiscard({});
    else leave();
  }

  function active(signal: AbortSignal) {
    return !signal.aborted && scope.version === authBridge.getIdentityVersion();
  }
  function refreshOtherViews() {
    void client.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'effective' });
  }
  function noAccess() {
    onAccessLost();
    refreshOtherViews();
    void reload().catch(() => undefined);
  }

  async function preview() {
    if (!editor || request.current || step !== 'edit' || scope.version !== authBridge.getIdentityVersion()) return;
    if (!navigator.onLine) return fail('网络已断开，输入已保留。联网后再核对。');
    const { base, id: selected, form } = editor;
    let dto;
    try {
      dto = requestFor(base, selected, form);
    } catch (e) {
      return fail(errorMessage(e));
    }
    const controller = new AbortController();
    request.current = controller;
    setPhase({ step: 'previewing' });
    fail('');
    try {
      const { data } = await withSignal(controller.signal, () =>
        api.app.AppManagedActivitiesControllerPreviewEffective(id, dto),
      );
      if (!active(controller.signal)) return;
      const summary = describeChange(base, dto, data);
      if (!summary) {
        backToEdit('变更预览与本次安排不一致。输入已保留，请重新核对或关闭后查看最新安排。');
        void reload().catch(() => undefined);
        return;
      }
      const command: ConfirmEffectiveDto = {
        ...dto, confirmation: true,
        operationKey: key.next(JSON.stringify([id, dto, data.snapshotHash])),
        expectedSnapshotHash: data.snapshotHash,
      };
      setPhase({ step: 'review', review: { data, command, summary } });
    } catch (e) {
      if (!active(controller.signal)) return;
      if (accessDenied(e)) return noAccess();
      backToEdit(isResultUnknown(e) ? '暂时无法读取变更预览。输入已保留，请重新核对。' : errorMessage(e));
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  // 确认接口只返回回执。结果只取重新读到的安排，读回不能证明是哪次操作导致的。
  async function readResult(review: Review, received: boolean) {
    if (!editor || request.current || scope.version !== authBridge.getIdentityVersion()) return;
    const pending = { step: 'unknown', review, received } as const;
    if (!navigator.onLine) {
      setPhase(pending);
      fail('网络已断开。请联网后核对最新安排。');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setPhase({ step: 'reading', review, received });
    fail('');
    try {
      const current = await reload();
      if (!active(controller.signal)) return;
      if (!current) return noAccess();
      const rows = currentChanges(editor.base, review.data, current);
      if (!rows) {
        setPhase(pending);
        fail('活动或场次信息已变化，暂时无法核实本次调整。请返回详情查看。');
        return;
      }
      if (!received && sameSchedule(editor.base, current)) {
        setPhase({ step: 'retry', review });
        return;
      }
      const label = sameSchedule(review.data, current)
        ? received ? '安排已生效' : '当前安排'
        : '安排已有变化，以下为当前安排';
      finish({ current, rows, label });
      key.reset();
      leave();
      refreshOtherViews();
    } catch (e) {
      if (!active(controller.signal)) return;
      if (accessDenied(e)) return noAccess();
      setPhase(pending);
      fail('暂时无法读取最新安排，请稍后再核对。');
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  async function send() {
    if (!review || (step !== 'review' && step !== 'retry') || request.current ||
        scope.version !== authBridge.getIdentityVersion()) return;
    if (document.hidden) return;
    if (!navigator.onLine) return fail('网络已断开。请联网后再确认。');
    const controller = new AbortController();
    request.current = controller;
    setPhase({ step: 'sending', review });
    fail('');
    try {
      const received = await confirm.mutateAsync(review.command);
      if (!active(controller.signal)) return;
      if (!received) {
        setPhase({ step: 'unknown', review, received: false });
        return;
      }
      request.current = null;
      await readResult(review, true);
    } catch (e) {
      if (!active(controller.signal)) return;
      if (accessDenied(e)) return noAccess();
      if (!isApiError(e) || isResultUnknown(e) || e.status >= 500) {
        setPhase({ step: 'unknown', review, received: false });
      } else {
        backToEdit(e.code === 20144 ? '活动或名单有变化，输入已保留，请重新核对最新差异。' : errorMessage(e));
      }
    } finally {
      if (request.current === controller) request.current = null;
    }
  }
  const title = step === 'review' ? '核对变更' : step === 'previewing' ? '正在核对安排'
    : step === 'sending' ? '正在提交变更' : step === 'retry' ? '确认重试' : checking ? '核对变更结果' : '调整安排';
  return (
    <>
      {result && feedbackReady && (
        <div ref={feedback} tabIndex={-1} role="status" className="mt-3 space-y-1 border-l-2 border-brand pl-3 text-sm wrap-anywhere text-ink">
          <p className="font-semibold">{result.label}</p>
          {result.rows.map(({ id, name, text }) => <p key={id}>{name} · <span className="font-medium tabular">{text}</span></p>)}
        </div>
      )}
      {editor && !open && <p className="mt-2 text-sm text-ink-2" role="status">
        {waiting ? title + '…' : step === 'edit' ? '变更未完成，输入已保留。' : '本次调整还需核对结果。'}
      </p>}
      <Button
        variant="ghost"
        size="sm"
        className="justify-start px-0 text-left text-navy"
        disabled={loading && !editor}
        onClick={() => {
          if (!editor && error) {
            void reload().catch(() => undefined);
            return;
          }
          if (!editor) edit(start(target));
          finish(undefined);
          display(true);
        }}
      >
        {editor && !open ? step === 'edit' ? '继续调整' : '查看变更进度' : error ? '重新核对调整权限' : '调整时间、地点或名额'}
      </Button>
      {editor && open && (
        <Sheet
          open
          title={title}
          className="animate-none"
          onClose={close}
          footer={
            <>
              {message && <p ref={alert} tabIndex={-1} role="alert" className="mb-2 text-sm text-pretty text-danger-ink">{message}</p>}
              {step === 'review' || step === 'retry' ? (
                <>
                  <div className="flex gap-2">
                    <Button variant="secondary" onClick={close}>{step === 'review' ? '返回修改' : '稍后核对'}</Button>
                    <EffectiveConfirmation key={step} onConfirm={() => void send()}>
                      {step === 'review' ? '确认立即生效' : '用原操作重试'}
                    </EffectiveConfirmation>
                  </div>
                  <EffectiveNote>
                    {step === 'review' ? '确认后立即生效，已有报名保留' : '重试可能使调整立即生效'}
                  </EffectiveNote>
                </>
              ) : step === 'edit' ? (
                <Button key="preview" block onKeyDown={suppressRepeat} onClick={(e) => { rememberGesture(e); void preview(); }}>核对变更</Button>
              ) : step === 'unknown' ? (
                <Button key="read" block onKeyDown={suppressRepeat} onClick={(e) => { rememberGesture(e); void readResult(phase.review, phase.received); }}>
                  核对最新安排
                </Button>
              ) : (
                <Button key="busy" block loading>{title}…</Button>
              )}
            </>
          }
        >
          <div className="space-y-3 text-sm wrap-anywhere text-ink">
            <h3 ref={heading} tabIndex={-1} aria-describedby={descriptionId} className="text-base leading-snug font-semibold">
              {editor.base.title}
            </h3>
            {review ? (
              <>
                {step === 'review' || step === 'retry' ? (
                  <div id={descriptionId} className="space-y-3">
                    {step === 'retry' && <p className="text-pretty">目前仍是原安排，尚未收到回执。请核对后决定是否重试。</p>}
                    {review.summary.rows.map(({ id, name, changes }) => (
                      <div key={id}>
                        <p className="font-medium text-ink-2">{name}</p>
                        <dl className="mt-1 divide-y divide-hairline">
                          {changes.map(({ label, before, after }) => (
                            <div key={label} className="grid grid-cols-[4.25em_minmax(0,1fr)] items-baseline gap-x-2 py-1.5">
                              <dt className="text-ink-2">{label}</dt>
                              <dd className="flex flex-wrap items-baseline gap-x-2 tabular">
                                <span className="text-ink-2">{before}</span>
                                <span className="font-semibold">
                                  <span aria-hidden>→ </span><span className="sr-only">改为</span>
                                  {changeValue({ label, before, after })}
                                </span>
                              </dd>
                            </div>
                          ))}
                        </dl>
                      </div>
                    ))}
                    <p className="border-t border-hairline pt-3 text-pretty text-ink-2">{review.summary.notice}</p>
                  </div>
                ) : (
                  <p id={descriptionId} className="text-pretty">
                    {step === 'sending' ? '正在等待回执。离开不会撤销本次提交。'
                      : step === 'reading' ? '正在读取最新安排，不会重复提交。'
                        : phase.step === 'unknown' && phase.received ? '已收到回执，仍需核对当前安排。'
                          : '未收到本场回执，结果暂时无法确认。核对只会读取最新安排。'}
                  </p>
                )}
              </>
            ) : step === 'previewing' ? (
              <p id={descriptionId}>正在读取变更前后的安排。返回修改会保留输入。</p>
            ) : (
              <ScheduleFields
                editor={editor}
                descriptionId={descriptionId}
                select={(next) => dirty ? askDiscard({ next }) : leave(next)}
                set={(form) => {
                  edit({ ...editor, form });
                  fail('');
                }}
              />
            )}
            {(waiting || step === 'previewing') && (
              <Button variant="secondary" onClick={close}>{step === 'previewing' ? '返回修改' : '稍后核对'}</Button>
            )}
          </div>
        </Sheet>
      )}
      <ConfirmDialog
        open={!!discard}
        title="放弃本次修改？"
        description={discard?.next !== undefined ? '切换调整范围后，当前输入将丢失。' : '退出后不会保留本次输入。'}
        danger
        confirmLabel="放弃修改"
        cancelLabel="继续编辑"
        onCancel={() => askDiscard(undefined)}
        onConfirm={() => leave(discard?.next)}
      />
    </>
  );
}

function ScheduleFields({ editor, descriptionId, select, set }: {
  editor: Editor;
  descriptionId: string;
  select: (next: string) => void;
  set: (form: ScheduleForm) => void;
}) {
  const { base, id, form } = editor;
  const together = linked(base);
  return (
    <>
      <Field label="调整范围" htmlFor="schedule-scope">
        <Select id="schedule-scope" value={id} onChange={(e) => select(e.target.value)}>
          <option value="">{together ? '整场与唯一场次' : '整场安排'}</option>
          {base.sessions.map((s) => <option key={s.sessionId} value={s.sessionId}>{s.name}</option>)}
        </Select>
      </Field>
      <p id={descriptionId} className="text-pretty text-ink-2">
        {id ? '只调整本场次，整场信息保持不变。' : together ? '同步调整整场与唯一场次。' : '只改整场安排，各场次不变。'}
        时间按北京时间填写。
      </p>
      <div className="divide-y divide-hairline">
        {(['startAt', 'endAt'] as const).map((k) => (
          <ScheduleField
            key={k}
            id={k}
            label={k === 'startAt' ? '开始时间' : '结束时间'}
            className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 space-y-0!"
            value={form[k]}
            change={(value) => set({ ...form, [k]: value })}
          />
        ))}
      </div>
      <Field label="名额（留空不限）" htmlFor="capacity">
        <Input
          id="capacity"
          inputMode="numeric"
          value={form.capacity}
          onChange={(e) => set({ ...form, capacity: e.target.value })}
        />
      </Field>
      <MapPlaceField
        compact
        online={base.isOnline}
        address={form.location}
        point={form.locationLongitude == null ? null : {
          longitude: Number(form.locationLongitude), latitude: Number(form.locationLatitude),
        }}
        supplement={form.locationSupplement}
        onPlace={(location, pt, locationSupplement) => set({
          ...form, location, locationSupplement,
          locationLongitude: pt ? String(pt.longitude) : null,
          locationLatitude: pt ? String(pt.latitude) : null,
        })}
        onSupplement={(locationSupplement) => set({ ...form, locationSupplement })}
      />
    </>
  );
}
