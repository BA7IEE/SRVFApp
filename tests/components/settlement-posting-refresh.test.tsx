import { webcrypto } from 'node:crypto';
import { IdentityChangedError } from '@/api/auth-bridge';
import { usePreparationReceipts } from '@/features/manage-people/preparation-receipts';
import { QueryClient, QueryClientProvider, focusManager, onlineManager } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { useSession } from '@/auth/session';
import { useSettings } from '@/api/settings';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import { useSealEvidence, useSettlementActivity, useSettlementWorkbench, useUpdateDraftItems } from '@/features/settlement/api';
import { useCreateOnsiteParticipation } from '@/features/manage-people/api';
import { useRecordManualAttendance, usePostEndCheckouts, usePreparationRoster } from '@/features/manage-people/onsite-api';

it('草稿排队、处理中及成功未读回时继续轮询，读到指定版本自动停止', async () => {
  vi.useFakeTimers();
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  const response = (statusCode:string, draftId?:string) => ({data:{
    activityId:'queued',run:{statusCode:'drafting'},draft:{id:draftId ?? 'old'},
    draftGenerationJob:{jobId:'job',statusCode,settlementVersionId:'next'},
  }}) as never;
  const read=vi.spyOn(api.app,'AppManagedActivitiesControllerSettlementWorkbench')
    .mockResolvedValueOnce(response('pending'))
    .mockResolvedValueOnce(response('processing'))
    .mockResolvedValueOnce(response('succeeded'))
    .mockResolvedValue(response('succeeded','next'));
  const view=renderHook(()=>useSettlementWorkbench('queued'),{
    wrapper:({children})=><QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  try {
    await act(()=>vi.advanceTimersByTimeAsync(4600));
    expect(read).toHaveBeenCalledTimes(4);
    expect(view.result.current.data?.draft?.id).toBe('next');
    await act(()=>vi.advanceTimersByTimeAsync(30_000));
    expect(read).toHaveBeenCalledTimes(4);
  } finally {
    view.unmount();
    client.clear();
    read.mockRestore();
    vi.useRealTimers();
  }
});

it('等待初审和终审时自动轮询，切回立即读取，已入账后停止且不影响其他查询', async () => {
  vi.useFakeTimers();
  const defaults = { retry: false, staleTime: 30_000, refetchOnWindowFocus: false };
  const client = new QueryClient({ defaultOptions: { queries: defaults } });
  const read = vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench')
    .mockResolvedValueOnce({ data: { run: { statusCode: 'pending_first_review' } } } as never)
    .mockResolvedValue({ data: { run: { statusCode: 'pending_final_review' } } } as never);
  const detail = vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail')
    .mockResolvedValue({ data: { activity: { id: 'review', statusCode: 'published' } } } as never);
  const view = renderHook(() => ({
    workbench: useSettlementWorkbench('review'),
    activity: useSettlementActivity('review'),
  }), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  try {
    await act(() => vi.advanceTimersByTimeAsync(9_900));
    expect(read).toHaveBeenCalledTimes(1);
    expect(view.result.current.workbench.data?.run?.statusCode).toBe('pending_first_review');
    expect(view.result.current.workbench.isStale).toBe(true);
    expect(view.result.current.activity.isStale).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(read).toHaveBeenCalledTimes(2);
    expect(view.result.current.workbench.data?.run?.statusCode).toBe('pending_final_review');
    await act(() => vi.advanceTimersByTimeAsync(21_000));
    expect(read).toHaveBeenCalledTimes(4);
    expect(view.result.current.activity.isStale).toBe(true);
    read.mockResolvedValue({ data: { run: { statusCode: 'posted' } } } as never);
    await act(async () => {
      focusManager.setFocused(false);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(read).toHaveBeenCalledTimes(4);
      focusManager.setFocused(true);
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(view.result.current.workbench.data?.run?.statusCode).toBe('posted');
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(read).toHaveBeenCalledTimes(5);
    expect(detail).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    client.clear();
    read.mockRestore();
    detail.mockRestore();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  }
});

it.each(['posted', 'drafting'])('终审入账中自动读回 %s，离开入账中后停止轮询', async (statusCode) => {
  vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30000 } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const workbench = vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench')
    .mockResolvedValueOnce({ data: { run: { statusCode: 'posting' } } } as never)
    .mockResolvedValue({ data: { run: { statusCode } } } as never);
  const view = renderHook(() => useSettlementWorkbench('activity-m25'), { wrapper });
  try {
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(view.result.current.data?.run?.statusCode).toBe('posting');
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(view.result.current.data?.run?.statusCode).toBe(statusCode);
    expect(workbench).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(30000));
    expect(workbench).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
    workbench.mockRestore();
    client.clear();
    vi.useRealTimers();
  }
});

it.each([
  { status: 409, code: 20046, message: '已有生效封场' },
  { status: 0, code: 0, message: '提交响应中断' },
])('封场后 $message 时重新读取现场状态，不能自动重复提交', async (error) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30000 } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const read = vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench')
    .mockResolvedValueOnce({ data: { seal: null } } as never)
    .mockResolvedValue({ data: { seal: { sealRevision: 1 } } } as never);
  const seal = vi.spyOn(api.app, 'AppManagedActivitiesControllerEvidenceSeal').mockRejectedValue(new ApiError(error));
  const view = renderHook(() => ({
    current: useSettlementWorkbench('same-activity'),
    command: useSealEvidence('same-activity'),
  }), { wrapper });
  try {
    await waitFor(() => expect(view.result.current.current.data?.seal).toBeNull());
    await act(async () => {
      await expect(view.result.current.command.mutateAsync()).rejects.toMatchObject(error);
    });
    await waitFor(() => expect(view.result.current.current.data?.seal?.sealRevision).toBe(1));
    expect(read).toHaveBeenCalledTimes(2);
    expect(seal).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    read.mockRestore();
    seal.mockRestore();
    client.clear();
  }
});


it.each(['onsite', 'checkout'] as const)(
  '等待本活动的 %s 实际保存后才可封场，其他活动不受影响',
  async (op) => {
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const priorSession = useSession.getState();
    const priorSettings = useSettings.getState();
    useSettings.setState({ source: 'mock' });
    useSession.setState({ status: 'authenticated', me: { userId: 'attendance-staff' } as never });
    let complete!: () => void;
    const pause = new Promise<void>((resolve) => {
      complete = resolve;
    });
    const endpoint =
      op === 'onsite'
        ? 'AppManagedActivityOnsiteParticipationsControllerCreate'
        : 'AppManagedActivityAttendancesControllerPostEndCheckouts';
    const write = vi.spyOn(api.app, endpoint).mockImplementation(async () => {
      await pause;
      return { data: { items: [{}] } } as never;
    });
    const seal = vi
      .spyOn(api.app, 'AppManagedActivitiesControllerEvidenceSeal')
      .mockResolvedValue({ data: {} } as never);
    const view = renderHook(
      () => ({
        current: useSealEvidence('same'),
        other: useSealEvidence('different'),
        onsite: useCreateOnsiteParticipation('same'),
        checkout: usePostEndCheckouts('same', 'session'),
      }),
      { wrapper },
    );
    try {
      act(() => {
        view.result.current[op].mutate({} as never);
      });
      await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(view.result.current.current.preparing).toBe(true));
      expect(view.result.current.other.preparing).toBe(false);
      await act(async () => {
        await expect(view.result.current.current.mutateAsync()).rejects.toThrow(/考勤还在保存/);
      });
      expect(seal).not.toHaveBeenCalled();
      complete();
      await waitFor(() => expect(view.result.current.current.preparing).toBe(false));
      await act(async () => {
        await view.result.current.current.mutateAsync();
      });
      expect(seal).toHaveBeenCalledTimes(1);
    } finally {
      complete();
      view.unmount();
      write.mockRestore();
      useSession.setState(priorSession, true);
      useSettings.setState(priorSettings, true);
      seal.mockRestore();
      client.clear();
    }
  },
);

it('纸质表写入和名单核对均断网时，切出再回来也不能封场；原键重试成功才放行', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const priorSession = useSession.getState();
  const priorSettings = useSettings.getState();
  useSettings.setState({ source: 'mock' });
  useSession.setState({ status: 'authenticated', me: { userId: 'attendance-staff' } as never });
  const roster = vi
    .spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockResolvedValueOnce({ data: { items: [], page: 1, pageSize: 50, total: 0 } } as never)
    .mockRejectedValue(new ApiError({ method: 'GET', code: -1, status: 0, message: '断网' }));
  const seal = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerEvidenceSeal')
    .mockResolvedValue({ data: {} } as never);
  const save = vi
    .spyOn(api.app, 'AppManagedActivityAttendancesControllerRecordManualAttendance')
    .mockRejectedValueOnce(new ApiError({ method: 'POST', code: -1, status: 0, message: '断网' }))
    .mockResolvedValue({ data: { items: [{}] } } as never);
  const first = renderHook(
    () => ({
      record: useRecordManualAttendance('A', 'S'),
      roster: usePreparationRoster('A', 'S'),
    }),
    { wrapper },
  );
  const body = {
    operationKey: 'op-retry',
    mode: 'paper',
    items: [{ participationIdentityId: 'test' }],
  } as never;
  try {
    await waitFor(() => expect(first.result.current.roster.isSuccess).toBe(true));
    await act(async () => {
      await expect(first.result.current.record.mutateAsync(body)).rejects.toThrow();
    });
    await waitFor(() => expect(first.result.current.roster.isError).toBe(true));
    first.unmount();
    const view = renderHook(
      () => ({
        retry: useRecordManualAttendance('A', 'S'),
        current: useSealEvidence('A'),
        other: useSealEvidence('B'),
      }),
      { wrapper },
    );
    try {
      await act(async () => {
        await expect(view.result.current.current.mutateAsync()).rejects.toThrow(/核对/);
      });
      expect(seal).not.toHaveBeenCalled();
      await act(async () => {
        await view.result.current.other.mutateAsync();
      });
      expect(seal).toHaveBeenCalledTimes(1);
      await act(async () => {
        await view.result.current.retry.mutateAsync(body);
      });
      expect(save.mock.calls[0]).toEqual(save.mock.calls[1]);
      await act(async () => {
        await view.result.current.current.mutateAsync();
      });
      expect(seal).toHaveBeenCalledTimes(2);
    } finally {
      view.unmount();
    }
  } finally {
    first.unmount();
    roster.mockRestore();
    save.mockRestore();
    seal.mockRestore();
    useSession.setState(priorSession, true);
    useSettings.setState(priorSettings, true);
    client.clear();
  }
});

it('断网时的批量认定、补签退、现场补录或封场都不会在重新联网后偷偷发出', async () => {
  const client = new QueryClient();
  const endpoints = [
    'AppManagedActivitiesControllerUpdateSettlementDraftItems',
    'AppManagedActivityAttendancesControllerPostEndCheckouts',
    'AppManagedActivityOnsiteParticipationsControllerCreate',
    'AppManagedActivitiesControllerEvidenceSeal',
  ] as const;
  const writes = endpoints.map((name) =>
    vi.spyOn(api.app, name).mockResolvedValue({ data: { items: [] } } as never),
  );
  const view = renderHook(
    () => ({
      batch: useUpdateDraftItems('offline', { identity: 0, draftId: 'draft', sealId: 'seal', ordinary: true, unresolved: false, search: '' }, []),
      checkout: usePostEndCheckouts('offline', 's'),
      add: useCreateOnsiteParticipation('offline'),
      seal: useSealEvidence('offline'),
    }),
    { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> },
  );
  try {
    onlineManager.setOnline(false);
    await act(async () => {
      for (const cmd of Object.values(view.result.current))
        await expect(cmd.mutateAsync({} as never)).rejects.toThrow(/网络已断开/);
    });
    await act(async () => {
      onlineManager.setOnline(true);
      await client.resumePausedMutations();
    });
    expect(client.isMutating()).toBe(0);
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  } finally {
    onlineManager.setOnline(true);
    view.unmount();
    writes.forEach((s) => s.mockRestore());
    client.clear();
  }
});

it('网关 504 后刷新整个应用和换标签仍须先查新名单，不能靠旧读数、换场或换账号解除', async () => {
  const priorSettings = useSettings.getState();
  const priorSession = useSession.getState();
  vi.stubGlobal('crypto', webcrypto);
  useSettings.setState({ source: 'real' });
  useSession.setState({ status: 'authenticated', me: { userId: 'opaque-operator' } as never });
  const save = vi
    .spyOn(api.app, 'AppManagedActivityOnsiteParticipationsControllerCreate')
    .mockRejectedValue(new ApiError({ method: 'POST', status: 504, code: -1, message: '网关超时' }));
  const seal = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerEvidenceSeal')
    .mockResolvedValue({ data: {} } as never);
  const clients: QueryClient[] = [];
  const mount = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    clients.push(client);
    return renderHook(
      () => ({
        add: useCreateOnsiteParticipation('same'),
        guard: usePreparationReceipts('same'),
        seal: useSealEvidence('same'),
      }),
      { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> },
    );
  };
  const otherTab = mount();
  const first = mount();
  try {
    const staleRead = Date.now();
    await act(async () => {
      await expect(
        first.result.current.add.mutateAsync({
          memberId: 'private-member',
          reason: '隐私依据',
          sessionId: 's1',
          operationKey: 'lost-request',
        }),
      ).rejects.toMatchObject({ status: 504 });
    });
    await waitFor(() => expect(otherTab.result.current.seal.awaitingCheck).toBe(true));
    const marker = Object.entries(localStorage).filter(([k]) => k.startsWith('srvf.preparation.'));
    expect(marker).toHaveLength(1);
    expect(JSON.stringify(marker)).not.toMatch(/opaque-operator|private-member|隐私依据/);
    first.unmount();
    clients[1].clear();
    const fresh = mount();
    try {
      await act(async () => {
        await expect(fresh.result.current.seal.mutateAsync()).rejects.toThrow(/还不确定/);
      });
      await waitFor(() => expect(fresh.result.current.guard.pending).toHaveLength(1));
      await waitFor(() => expect(Date.now()).toBeGreaterThan(fresh.result.current.guard.pending[0].since));
      act(() => fresh.result.current.guard.verified('s2', Date.now()));
      act(() => fresh.result.current.guard.verified('s1', Date.now() + 60_000));
      act(() => fresh.result.current.guard.verified('s1', staleRead));
      expect(await fresh.result.current.guard.hasPending()).toBe(true);
      expect(seal).not.toHaveBeenCalled();
      act(() => useSession.setState({ me: { userId: 'other-operator' } as never }));
      expect(await fresh.result.current.guard.hasPending()).toBe(false);
      act(() => useSession.setState({ me: { userId: 'opaque-operator' } as never }));
      await waitFor(() => expect(fresh.result.current.guard.pending).toHaveLength(1));
      act(() => fresh.result.current.guard.verified('s1', Date.now()));
      await waitFor(() => expect(otherTab.result.current.seal.awaitingCheck).toBe(false));
      await act(async () => {
        await fresh.result.current.seal.mutateAsync();
      });
      expect(seal).toHaveBeenCalledTimes(1);
    } finally {
      fresh.unmount();
    }
  } finally {
    first.unmount();
    otherTab.unmount();
    for (const client of clients) client.clear();
    for (const k of Object.keys(localStorage))
      if (k.startsWith('srvf.preparation.')) localStorage.removeItem(k);
    save.mockRestore();
    seal.mockRestore();
    useSession.setState(priorSession, true);
    useSettings.setState(priorSettings, true);
    vi.unstubAllGlobals();
  }
});


it.each(['gateway', 'identity'])('另一页不能确认正在写入的考勤，%s 中断后必须从第一页重新核对', async (kind) => {
  const priorSettings = useSettings.getState();
  const priorSession = useSession.getState();
  useSettings.setState({ source: 'mock' });
  useSession.setState({ status: 'authenticated', me: { userId: 'person' } as never });
  let settle!: () => void;
  let releasePage!: () => void;
  const sent = new Promise<void>((done) => { settle = done; });
  const paused = new Promise<void>((done) => { releasePage = done; });
  const list = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockImplementation(async (_a, _s, query) => {
      const page = query?.page ?? 1;
      if (page === 2) await paused;
      return { data: { items: [{ participationIdentityId: 'p'+page }], page, total: 2, pageSize: 1 } } as never;
    });
  const clients: QueryClient[] = [];
  const mount = (enabled:boolean) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    clients.push(client);
    return renderHook(() => ({
      guard: usePreparationReceipts('timed'),
      roster: usePreparationRoster('timed',enabled ? 'one' : ''),
      seal: useSealEvidence('timed'),
    }), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  };
  const first = mount(false);
  const other = mount(true);
  try {
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    const failure = kind === 'gateway'
      ? new ApiError({ method: 'POST',status:504,code:-1,message:'超时' })
      : new IdentityChangedError();
    const result = first.result.current.guard.track('one','same-key',async () => {
      await sent;
      throw failure;
    }).catch(e => e);
    await waitFor(() => expect(other.result.current.seal.awaitingCheck).toBe(true));
    act(() => other.result.current.guard.verified('one', Date.now()+1));
    expect(await other.result.current.guard.hasPending()).toBe(true);
    await act(async () => { settle(); expect(await result).toBe(failure); releasePage(); });
    await waitFor(() => expect(other.result.current.roster.isSuccess).toBe(true));
    act(() => other.result.current.guard.verified('one',other.result.current.roster.data!.readStartedAt));
    expect(await other.result.current.guard.hasPending()).toBe(true);
    const edited = vi.fn(async () => 'edited');
    await expect(other.result.current.guard.track('one', 'new-key', edited)).rejects.toThrow(/先核对/);
    expect(edited).not.toHaveBeenCalled();
    await waitFor(() => expect(Date.now()).toBeGreaterThan(other.result.current.guard.pending[0].since));
    await act(async () => {
      const fresh=await other.result.current.roster.refetch();
      expect(fresh.data?.items).toHaveLength(2);
      other.result.current.guard.verified('one',fresh.data!.readStartedAt);
    });
    await waitFor(() => expect(first.result.current.seal.awaitingCheck).toBe(false));
    expect(list).toHaveBeenCalledTimes(4);
  } finally {
    settle(); releasePage();
    first.unmount(); other.unmount();
    clients.forEach(c => c.clear());
    for (const k of Object.keys(localStorage)) if (k.startsWith('srvf.preparation.')) localStorage.removeItem(k);
    list.mockRestore();
    useSession.setState(priorSession, true);
    useSettings.setState(priorSettings, true);
  }
});
