import {
  matchReceipt, projection, type Port, type Command, type revisionAtPage,
  withdrawalTarget, withdrawnVersion, mayContinueWithdrawal, isolateWithdrawal, offeredVersion, type Target,
} from './withdrawal-guard';

type State = { phase: 'read' | 'ready' | 'confirm' | 'sending' | 'retry' | 'closed' | 'isolated';
  message: string; target?: Target };
function code(e: unknown) {
  return e && typeof e === 'object' && 'code' in e && typeof e.code === 'number' ? e.code : 0;
}
export function createFlow(port: Port, activityId: string, readOnly = false, page?: ReturnType<typeof revisionAtPage>) {
  const identity = port.identity();
  let epoch = 0;
  let state: State = { phase: 'read', message: '' };
  const listeners = new Set<() => void>();
  const show = (next: State) => { state = next; listeners.forEach(fn => fn()); };
  let intent: { target: Target; body: Command } | undefined;
  let writing: AbortController | undefined;
  let stoppedWrite = false;
  let unknown = port.pendingReceipt ?? false;
  let accepted = false;
  let refusal = '';
  let visible: Target | undefined;
  const isolate = () => {
    epoch++;
    writing?.abort();
    writing = undefined;
    intent = undefined;
    visible = undefined;
    show({ phase: 'isolated', message: (unknown ? '原操作结果待核。' : '') + '身份或权限已变化，请从活动列表重新进入核对。' });
  };
  function active(seq: number) {
    if (seq !== epoch || state.phase === 'isolated') return false;
    if (identity !== port.identity()) { isolate(); return false; }
    return true;
  }
  const stop = (message: string) => show({ phase: 'closed', target: visible, message:
    unknown ? '原操作结果待核。' + message : message });
  async function read(seq: number, expected?: Target) {
    const { capability, activity } = await port.rights(activityId);
    if (!active(seq)) return;
    if (activity.activity.id !== activityId || activity.myResponsibility?.responsibilityType !== 'owner' ||
        activity.myResponsibility.canManageAttendance !== true || capability.canSubmitManagedAttendance !== true) {
      isolate(); return;
    }
    const { work, offered, withdrawn } = projection(await port.board(activityId, () => seq === epoch));
    if (!active(seq)) return;
    const s = work.submitted;
    if ((page && (page.activityId !== activityId || page.runId !== work.run?.id ||
        page.versionId !== s?.id || page.versionNumber !== s?.version)) ||
        work.activityId !== activityId || !work.run?.id || !s?.id ||
        (expected && (expected.runId !== work.run.id || expected.versionId !== s.id ||
        expected.versionNumber !== s.version))) {
      stop('送审记录已变化，请重新核对。'); return;
    }
    const ref = { activityId, runId: work.run.id, versionId: s.id, versionNumber: s.version };
    if (withdrawnVersion(work, offered, withdrawn, ref)) {
      stop(accepted ? '已撤回，可继续核对' : '该版已撤回，可继续核对。'); return;
    }
    if (work.run.statusCode === 'pending_final_review') {
      stop('一审已通过，正在等终审。'); return;
    }
    if (!offeredVersion(s.id, offered, withdrawn) || work.run.statusCode !== 'pending_first_review') {
      stop('当前没有可撤回的送审记录。'); return;
    }
    const detail = await port.detail(activityId, s.id);
    if (!active(seq)) return;
    const t = withdrawalTarget(activityId, identity, capability, activity, work, detail, offered, withdrawn);
    if (!t || (expected && !mayContinueWithdrawal(expected, t, true))) {
      stop('送审资料已变化，请重新核对。'); return;
    }
    return t;
  }
  function failure(e: unknown, seq: number) {
    if (!active(seq)) return;
    if (isolateWithdrawal(code(e)) || code(e) === 20001) isolate();
    else stop('暂时无法核对，请重新读取。');
  }
  async function refresh() {
    if (state.phase === 'sending' || state.phase === 'isolated') return;
    const seq = ++epoch;
    show({ phase: 'read', target: visible, message: unknown ? '撤回结果待核' : '正在核对送审状态。' });
    try {
      const t = await read(seq, intent?.target);
      if (!active(seq) || !t) return;
      visible = t;
      if (refusal) return stop(refusal);
      if (readOnly && unknown) {
        show({ phase: 'closed', target: t, message: '此前的撤回结果待核，请只核对最新状态。' });
        return;
      }
      if (stoppedWrite || readOnly) return stop('请只核对最新状态，不要重复撤回。');
      if (accepted) return stop('请核对最新送审状态。');
      if (intent) {
        if (unknown) show({ phase: 'retry', target: t, message: '撤回结果待核。继续办理可能使本次撤回生效。' });
        else stop('本次撤回未获受理，请重新核对。');
      } else show({ phase: 'ready', target: t, message: '' });
    } catch (e) { failure(e, seq); }
  }
  async function confirm() {
    if (state.phase !== 'confirm' || !state.target || readOnly || !active(epoch)) return;
    const t = state.target;
    const seq = ++epoch;
    show({ phase: 'sending', target: t, message: '正在核对这次送审，请勿重复操作。' });
    try {
      const fresh = await read(seq, t);
      if (!fresh || !active(seq)) return;
      if (!intent && port.reserve && !port.reserve(t)) return stop('这份送审已有办理记录，请只核对最新状态。');
      if (!intent) intent = { target: t, body: Object.freeze({ ...t.evidence, operationKey: port.key() }) };
      if (!mayContinueWithdrawal(intent.target, fresh, true)) return stop('送审资料已变化。');
      writing = new AbortController();
      try {
        const receipt = await port.post(intent.body, t, writing.signal);
        if (!active(seq)) return;
        accepted = matchReceipt(t, receipt) === 'matched';
        if (!accepted) unknown = true;
      } catch (e) {
        if (!active(seq)) return;
        if (isolateWithdrawal(code(e)) || code(e) === 20001) {
          port.reconcile?.(unknown);
          isolate(); return;
        }
        if (port.uncertain(e)) unknown = true;
        else {
          switch (code(e)) {
            case 20061: refusal = '操作记录不一致，请核对送审记录，不要重复撤回。'; break;
            case 20052:
            case 20116: refusal = '送审状态已变化，请核对最新记录。'; break;
            case 20153:
            case 20158: refusal = '当前暂不能办理，请稍后重新查看。'; break;
          }
        }
      }
      if (!active(seq)) return;
      writing = undefined;
      if (accepted) unknown = false;
      port.reconcile?.(unknown);
      show({ phase: 'read', message: unknown ? '撤回结果待核' : '正在核对撤回结果' });
      await refresh();
    } catch (e) { failure(e, seq); }
  }
  return { refresh, confirm, isolate, snapshot: () => state,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    leave() {
      epoch++;
      writing?.abort();
      writing = undefined;
      state = { phase: 'closed', message: '' };
    },
    stopWaiting() {
      if ((state.phase !== 'sending' && state.phase !== 'read') || !active(epoch)) return;
      epoch++;
      if (writing) {
        // 已交给传输层。中止等待也不能证明服务端没有收到请求。
        stoppedWrite = true;
        unknown = true;
        writing.abort();
        writing = undefined;
        stop('已停止等待，请重新读取核对状态。');
      } else if (state.phase === 'sending') {
        stop('已停止核对，本次未发送撤回请求。');
      } else {
        stop('已停止读取，请稍后重新核对。');
      }
    },
    open() {
      if (active(epoch) && (state.phase === 'ready' || state.phase === 'retry'))
        show({ ...state, phase: 'confirm' });
    },
    cancel() {
      if (state.phase === 'confirm') show({ ...state, phase: intent ? 'retry' : 'ready' });
    },
  };
}
