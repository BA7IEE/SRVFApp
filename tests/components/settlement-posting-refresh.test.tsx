import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { useSession } from '@/auth/session';
import { useSettings } from '@/api/settings';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import { useSealEvidence, useSettlementWorkbench } from '@/features/settlement/api';
import { useCreateOnsiteParticipation } from '@/features/manage-people/api';
import { useRecordManualAttendance, usePostEndCheckouts, usePreparationRoster } from '@/features/manage-people/onsite-api';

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


it.each(['onsite', 'checkout'] as const)('等待本活动的 %s 实际保存后才可封场，其他活动不受影响', async (op) => {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const priorSession = useSession.getState();
  const priorSettings = useSettings.getState();
  useSettings.setState({ source: 'mock' });
  useSession.setState({ status: 'authenticated', me: { userId: 'attendance-staff' } as never });
  let complete!: () => void;
  const pause = new Promise<void>((resolve) => { complete = resolve; });
  const endpoint = op === 'onsite'
    ? 'AppManagedActivityOnsiteParticipationsControllerCreate'
    : 'AppManagedActivityAttendancesControllerPostEndCheckouts';
  const write = vi.spyOn(api.app, endpoint).mockImplementation(async () => {
    await pause;
    return { data: { items: [{}] } } as never;
  });
  const seal = vi.spyOn(api.app, 'AppManagedActivitiesControllerEvidenceSeal').mockResolvedValue({ data: {} } as never);
  const view = renderHook(() => ({
    current: useSealEvidence('same'),
    other: useSealEvidence('different'),
    onsite: useCreateOnsiteParticipation('same'),
    checkout: usePostEndCheckouts('same', 'session'),
  }), { wrapper });
  try {
    act(() => { view.result.current[op].mutate({} as never); });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(view.result.current.current.preparing).toBe(true));
    expect(view.result.current.other.preparing).toBe(false);
    await act(async () => {
      await expect(view.result.current.current.mutateAsync()).rejects.toThrow(/考勤还在保存/);
    });
    expect(seal).not.toHaveBeenCalled();
    complete();
    await waitFor(() => expect(view.result.current.current.preparing).toBe(false));
    await act(async () => { await view.result.current.current.mutateAsync(); });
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
});

it('纸质表写入和名单核对均断网时，切出再回来也不能封场；原键重试成功才放行', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const priorSession = useSession.getState();
  const priorSettings = useSettings.getState();
  useSettings.setState({ source: 'mock' });
  useSession.setState({ status: 'authenticated', me: { userId: 'attendance-staff' } as never });
  const roster = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockResolvedValueOnce({ data: { items: [], page: 1, pageSize: 50, total: 0 } } as never)
    .mockRejectedValue(new ApiError({ method: 'GET', code: -1, status: 0, message: '断网' }));
  const seal = vi.spyOn(api.app, 'AppManagedActivitiesControllerEvidenceSeal').mockResolvedValue({ data: {} } as never);
  const save = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerRecordManualAttendance')
    .mockRejectedValueOnce(new ApiError({ method: 'POST', code: -1, status: 0, message: '断网' }))
    .mockResolvedValue({ data: { items: [{}] } } as never);
  const first = renderHook(() => ({
    record: useRecordManualAttendance('A', 'S'),
    roster: usePreparationRoster('A', 'S'),
  }), { wrapper });
  const body = { operationKey: 'op-retry', mode: 'paper', items: [{ participationIdentityId: 'test' }] } as never;
  try {
    await waitFor(() => expect(first.result.current.roster.isSuccess).toBe(true));
    await act(async () => { await expect(first.result.current.record.mutateAsync(body)).rejects.toThrow(); });
    await waitFor(() => expect(first.result.current.roster.isError).toBe(true));
    first.unmount();
    const view = renderHook(() => ({
      retry: useRecordManualAttendance('A', 'S'),
      current: useSealEvidence('A'),
      other: useSealEvidence('B'),
    }), { wrapper });
    try {
      await act(async () => {
        await expect(view.result.current.current.mutateAsync()).rejects.toThrow(/核对/);
      });
      expect(seal).not.toHaveBeenCalled();
      await act(async () => { await view.result.current.other.mutateAsync(); });
      expect(seal).toHaveBeenCalledTimes(1);
      await act(async () => { await view.result.current.retry.mutateAsync(body); });
      expect(save.mock.calls[0]).toEqual(save.mock.calls[1]);
      await act(async () => { await view.result.current.current.mutateAsync(); });
      expect(seal).toHaveBeenCalledTimes(2);
    } finally { view.unmount(); }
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
