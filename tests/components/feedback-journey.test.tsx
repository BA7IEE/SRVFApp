import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, matchRoutes, RouterProvider } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import { authBridge } from '@/api/auth-bridge';
import type {
  AppActivityFeedbackResponseDto,
  AppMyActivityListItemDto,
  UpsertActivityFeedbackDto,
} from '@/api/generated/app/types';
import { routes } from '@/app/router';
import { useSession } from '@/auth/session';
import { MyActivityItem } from '@/features/activities/components/MyActivityItem';

const original = useSession.getState();
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useSession.setState(original);
  vi.restoreAllMocks();
});

function identify(id: string) {
  useSession.setState({ status: 'authenticated', me: { userId: id, memberId: id } as never });
}

async function enter(id: string, closes = '2099-01-01T00:00:00Z') {
  identify(id);
  const item = {
    activityId: id,
    title: '合成夜巡' + id,
    location: '合成集合点',
    statusCode: 'completed',
    myRegistrationStatusCode: 'pass',
    startAt: '2026-11-01T10:00:00Z',
    endAt: '2026-11-01T11:00:00Z',
  } as AppMyActivityListItemDto;
  const data: AppActivityFeedbackResponseDto = { canSubmit: true, windowClosesAt: closes, feedback: null };
  const response = () => ({ code: 0, message: 'ok', data: { ...data } });
  vi.spyOn(api.app, 'AppMyRegistrationsControllerListMyActivities').mockResolvedValue({
    code: 0,
    message: 'ok',
    data: {
      items: [item, { ...item, activityId: 'other', title: '另一场' }],
      page: 1,
      pageSize: 20,
      total: 2,
    },
  } as never);
  const read = vi
    .spyOn(api.app, 'AppActivityFeedbacksControllerGetMine')
    .mockImplementation(async () => response());
  const save = vi
    .spyOn(api.app, 'AppActivityFeedbacksControllerUpsertMine')
    .mockRejectedValue(new Error('断网'));
  const path = '/my/activities/' + id + '/feedback';
  const route = matchRoutes(routes, path)!.at(-1)!.route;
  const router = createMemoryRouter(
    [
      { path: '/my/activities', element: <MyActivityItem item={item} /> },
      { ...route, path: '/' + route.path },
    ],
    { initialEntries: ['/my/activities'] },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('link', { name: '评价活动' }));
  await screen.findByRole('heading', { name: item.title });
  return { data, read, save, router, path };
}

function fill() {
  fireEvent.click(screen.getByRole('radio', { name: /4 分/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '合成草稿' } });
  fireEvent.click(screen.getByRole('button', { name: '提交评价' }));
}

it('未选星定位到第一颗，断包后按本人记录核实，已保存不重写', async () => {
  const { data, save, router } = await enter('confirmed');
  fireEvent.click(await screen.findByRole('button', { name: '提交评价' }));
  expect(screen.getByRole('radio', { name: /1 分/ })).toHaveFocus();
  save.mockImplementationOnce(async () => {
    const now = new Date().toISOString();
    data.feedback = {
      rating: 4,
      comment: '合成草稿',
      createdAt: now,
      updatedAt: now,
      eligibilityCorrected: false,
    };
    throw new Error('回包丢失');
  });
  fill();
  expect(await screen.findByRole('button', { name: '已保存' })).toBeDisabled();
  expect(screen.getByRole('radio', { name: /4 分/ })).toBeChecked();
  expect(screen.getByRole('textbox')).toHaveValue('合成草稿');
  expect(screen.getByRole('heading', { name: '已保存的评价 · 4 星' })).toBeVisible();
  expect(screen.getByText('合成草稿', { selector: 'p' })).toBeVisible();
  expect(save).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/my/activities'));
});

it('核对也失败只许重查，同人重进保留，换场、换人隔离', async () => {
  const { read, save, router, path } = await enter('lost');
  await screen.findByRole('textbox');
  read.mockRejectedValueOnce(new Error('仍然断网'));
  fill();
  const retry = await screen.findByRole('button', { name: '重新核对' });
  expect(screen.queryByRole('button', { name: '提交评价' })).toBeNull();
  fireEvent.click(retry);
  expect(await screen.findByRole('textbox')).toHaveValue('合成草稿');
  await act(() => router.navigate('/my/activities/other/feedback'));
  expect(await screen.findByRole('textbox')).toHaveValue('');
  await act(() => router.navigate(path));
  expect(await screen.findByRole('textbox')).toHaveValue('合成草稿');
  act(() => identify('second'));
  expect(await screen.findByRole('textbox')).toHaveValue('');
  expect(save).toHaveBeenCalledTimes(1);
});

it('到期即停，即使缓存仍允许提交', async () => {
  const { save } = await enter('closed', '2020-01-01T00:00:00Z');
  expect(await screen.findByText(/评价窗口已于/)).toBeVisible();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it('提交时资格被撤回，读回后不能继续修改', async () => {
  const { data, save } = await enter('revoked');
  await screen.findByRole('textbox');
  save.mockImplementationOnce(async () => {
    data.canSubmit = false;
    throw new ApiError({ status: 403, code: 35032, message: '拒绝' });
  });
  fill();
  expect(await screen.findByText(/没有这次活动的有效到场结算记录/)).toBeVisible();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
});

it('提交尚未结束就返回重进，等待原请求后读回，不发第二笔', async () => {
  const { save, router, path, data } = await enter('pending');
  await screen.findByRole('textbox');
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  save.mockImplementationOnce(async () => {
    await pending;
    const now = new Date().toISOString();
    data.feedback = {
      rating: 4,
      comment: '合成草稿',
      createdAt: now,
      updatedAt: now,
      eligibilityCorrected: false,
    };
    throw new Error('写入后断包');
  });
  fill();
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  await act(() => router.navigate('/my/activities'));
  await act(() => router.navigate(path));
  expect(screen.queryByRole('button', { name: '提交评价' })).toBeNull();
  finish();
  expect(await screen.findByRole('button', { name: '已保存' })).toBeDisabled();
  expect(screen.getByRole('heading', { name: '已保存的评价 · 4 星' })).toBeVisible();
  expect(screen.getByRole('textbox')).toHaveValue('合成草稿');
  expect(screen.getByText('合成草稿', { selector: 'p' })).toBeVisible();
  expect(save).toHaveBeenCalledTimes(1);
});

type FeedbackRecord = NonNullable<AppActivityFeedbackResponseDto['feedback']>;
type FeedbackRecords = Record<string, FeedbackRecord | null>;

function record(rating: number, comment: string | null): FeedbackRecord {
  const at = '2026-11-01T12:00:00.000Z';
  return { rating, comment, createdAt: at, updatedAt: at, eligibilityCorrected: false };
}

function currentPerson() {
  return useSession.getState().me?.userId ?? 'anonymous';
}

function switchPerson(id: string) {
  authBridge.invalidateIdentity();
  useSession.setState({ status: 'authenticated', me: { userId: id, memberId: id } as never });
}

function saveRecord(
  records: FeedbackRecords,
  person: string,
  activityId: string,
  body: UpsertActivityFeedbackDto,
) {
  const key = `${person}:${activityId}`;
  const now = new Date().toISOString();
  records[key] = {
    rating: body.rating,
    comment: body.comment ?? null,
    createdAt: records[key]?.createdAt ?? now,
    updatedAt: now,
    eligibilityCorrected: false,
  };
}

async function openShared(activityId: string, records: FeedbackRecords, closes = '2099-01-01T00:00:00Z') {
  const item = {
    activityId,
    title: '合成夜巡' + activityId,
    location: '合成集合点',
    statusCode: 'completed',
    myRegistrationStatusCode: 'pass',
    startAt: '2026-11-01T10:00:00Z',
    endAt: '2026-11-01T11:00:00Z',
  } as AppMyActivityListItemDto;
  vi.spyOn(api.app, 'AppMyRegistrationsControllerListMyActivities').mockResolvedValue({
    code: 0,
    message: 'ok',
    data: {
      items: [item, { ...item, activityId: 'other', title: '合成夜巡other' }],
      page: 1,
      pageSize: 20,
      total: 2,
    },
  } as never);
  const reads: Array<{ person: string; activityId: string }> = [];
  const writes: Array<{ person: string; activityId: string; body: UpsertActivityFeedbackDto }> = [];
  const response = (id: string) => {
    const person = currentPerson();
    return {
      code: 0,
      message: 'ok',
      data: { canSubmit: true, windowClosesAt: closes, feedback: records[`${person}:${id}`] ?? null },
    };
  };
  const read = vi
    .spyOn(api.app, 'AppActivityFeedbacksControllerGetMine')
    .mockImplementation(async (id: string) => {
      reads.push({ person: currentPerson(), activityId: id });
      return response(id);
    });
  const save = vi
    .spyOn(api.app, 'AppActivityFeedbacksControllerUpsertMine')
    .mockImplementation(async (id: string, body: UpsertActivityFeedbackDto) => {
      const person = currentPerson();
      writes.push({ person, activityId: id, body });
      saveRecord(records, person, id, body);
      return response(id);
    });
  const path = '/my/activities/' + activityId + '/feedback';
  const route = matchRoutes(routes, path)!.at(-1)!.route;
  const router = createMemoryRouter(
    [
      { path: '/my/activities', element: <MyActivityItem item={item} /> },
      { ...route, path: '/' + route.path },
    ],
    { initialEntries: ['/my/activities'] },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('link', { name: '评价活动' }));
  await screen.findByRole('heading', { name: item.title });
  return { read, save, reads, writes, router, path };
}

it('修改已生效但回包丢失先读回，准确回显后还能继续修改', async () => {
  switchPerson('edit-a');
  const records: FeedbackRecords = { 'edit-a:edit': record(2, '原评价') };
  const { save, reads, writes } = await openShared('edit', records);
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('原评价'));
  expect(screen.getByRole('radio', { name: /2 分/ })).toBeChecked();
  expect(screen.getByRole('heading', { name: '已保存的评价 · 2 星' })).toBeVisible();
  expect(screen.getByRole('button', { name: '已保存' })).toBeDisabled();
  const readsBefore = reads.length;
  save.mockImplementationOnce(async (id: string, body: UpsertActivityFeedbackDto) => {
    const person = currentPerson();
    writes.push({ person, activityId: id, body });
    saveRecord(records, person, id, body);
    throw new Error('回包丢失');
  });
  fireEvent.click(screen.getByRole('radio', { name: /4 分/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '合成首次修改' } });
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
  expect(await screen.findByRole('button', { name: '已保存' })).toBeDisabled();
  expect(screen.getByRole('heading', { name: '已保存的评价 · 4 星' })).toBeVisible();
  expect(screen.getByRole('textbox')).toHaveValue('合成首次修改');
  expect(screen.getByText('合成首次修改', { selector: 'p' })).toBeVisible();
  expect(screen.getByRole('radio', { name: /4 分/ })).toBeChecked();
  expect(save).toHaveBeenCalledTimes(1);
  expect(reads.slice(readsBefore)).not.toHaveLength(0);
  expect(
    reads.slice(readsBefore).every((call) => call.person === 'edit-a' && call.activityId === 'edit'),
  ).toBe(true);
  expect(writes).toEqual([
    { person: 'edit-a', activityId: 'edit', body: { rating: 4, comment: '合成首次修改' } },
  ]);
  fireEvent.click(screen.getByRole('radio', { name: /5 分/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '继续修改' } });
  expect(screen.getByRole('button', { name: '保存修改' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
  expect(await screen.findByRole('button', { name: '已保存' })).toBeDisabled();
  expect(screen.getByRole('heading', { name: '已保存的评价 · 5 星' })).toBeVisible();
  expect(screen.getByRole('textbox')).toHaveValue('继续修改');
  expect(screen.getByText('继续修改', { selector: 'p' })).toBeVisible();
  expect(save).toHaveBeenCalledTimes(2);
  expect(writes).toEqual([
    { person: 'edit-a', activityId: 'edit', body: { rating: 4, comment: '合成首次修改' } },
    { person: 'edit-a', activityId: 'edit', body: { rating: 5, comment: '继续修改' } },
  ]);
});

it('换人后旧重试迟回不泄漏旧评价，新人可继续修改', async () => {
  switchPerson('甲');
  const records: FeedbackRecords = {
    '甲:retry-late': record(2, '甲原评价'),
    '乙:retry-late': record(5, '乙原评价'),
  };
  const { read, save, reads, writes } = await openShared('retry-late', records);
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('甲原评价'));
  save.mockImplementationOnce(async (id: string, body: UpsertActivityFeedbackDto) => {
    const person = currentPerson();
    writes.push({ person, activityId: id, body });
    saveRecord(records, person, id, body);
    throw new Error('回包丢失');
  });
  read.mockRejectedValueOnce(new Error('核对断网'));
  fireEvent.click(screen.getByRole('radio', { name: /4 分/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '甲修改已生效' } });
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
  const retry = await screen.findByRole('button', { name: '重新核对' });
  expect(screen.queryByRole('button', { name: '保存修改' })).toBeNull();
  let finishRetry!: (
    value: Awaited<ReturnType<typeof api.app.AppActivityFeedbacksControllerGetMine>>,
  ) => void;
  const oldRetry = new Promise<Awaited<ReturnType<typeof api.app.AppActivityFeedbacksControllerGetMine>>>(
    (resolve) => {
      finishRetry = resolve;
    },
  );
  read.mockImplementationOnce(() => {
    reads.push({ person: currentPerson(), activityId: 'retry-late' });
    return oldRetry;
  });
  const readsBeforeRetry = reads.length;
  fireEvent.click(retry);
  await waitFor(() => expect(reads.length).toBe(readsBeforeRetry + 1));
  await act(() => switchPerson('乙'));
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('乙原评价'));
  expect(screen.getByRole('heading', { name: '已保存的评价 · 5 星' })).toBeVisible();
  expect(screen.queryByText('甲原评价')).toBeNull();
  expect(screen.queryByText('甲修改已生效')).toBeNull();
  expect(reads.at(-1)).toEqual({ person: '乙', activityId: 'retry-late' });
  await act(async () => {
    finishRetry({
      code: 0,
      message: 'ok',
      data: {
        canSubmit: true,
        windowClosesAt: '2099-01-01T00:00:00Z',
        feedback: records['甲:retry-late'] ?? null,
      },
    });
    await oldRetry;
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(screen.getByRole('textbox')).toHaveValue('乙原评价');
  expect(screen.getByRole('heading', { name: '已保存的评价 · 5 星' })).toBeVisible();
  expect(screen.queryByText('甲修改已生效')).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: /3 分/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '乙新修改' } });
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
  expect(await screen.findByRole('button', { name: '已保存' })).toBeDisabled();
  expect(screen.getByRole('heading', { name: '已保存的评价 · 3 星' })).toBeVisible();
  expect(screen.getByRole('textbox')).toHaveValue('乙新修改');
  expect(screen.getByText('乙新修改', { selector: 'p' })).toBeVisible();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith('retry-late', { rating: 3, comment: '乙新修改' });
  expect(writes).toEqual([
    { person: '甲', activityId: 'retry-late', body: { rating: 4, comment: '甲修改已生效' } },
    { person: '乙', activityId: 'retry-late', body: { rating: 3, comment: '乙新修改' } },
  ]);
});

it.each([
  ['失败', 'switch-fail'],
  ['成功', 'switch-ok'],
] as const)(
  '换人后旧提交%s迟回不触发新人核对或覆盖',
  async (outcome: '失败' | '成功', activityId: string) => {
    switchPerson('甲');
    const records: FeedbackRecords = {
      [`甲:${activityId}`]: record(1, null),
      [`乙:${activityId}`]: record(2, '乙原评价'),
    };
    const { save, reads, writes } = await openShared(activityId, records);
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
    let finishWrite!: () => void;
    const oldWrite = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    save.mockImplementationOnce(async (id: string, body: UpsertActivityFeedbackDto) => {
      const person = currentPerson();
      writes.push({ person, activityId: id, body });
      saveRecord(records, person, id, body);
      const reply = {
        code: 0,
        message: 'ok',
        data: {
          canSubmit: true,
          windowClosesAt: '2099-01-01T00:00:00Z',
          feedback: records[`${person}:${id}`] ?? null,
        },
      };
      await oldWrite;
      if (outcome === '失败') throw new Error('旧回包丢失');
      return reply;
    });
    fireEvent.click(screen.getByRole('radio', { name: /3 分/ }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '甲旧草稿' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    await screen.findByText('正在核对保存结果');
    await act(() => switchPerson('乙'));
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('乙原评价'));
    expect(screen.getByRole('heading', { name: '已保存的评价 · 2 星' })).toBeVisible();
    fireEvent.click(screen.getByRole('radio', { name: /4 分/ }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '乙新草稿' } });
    const readsBeforeLate = reads.length;
    await act(async () => {
      finishWrite();
      await oldWrite;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByRole('textbox')).toHaveValue('乙新草稿');
    expect(screen.getByRole('radio', { name: /4 分/ })).toBeChecked();
    expect(screen.getByRole('heading', { name: '已保存的评价 · 2 星' })).toBeVisible();
    expect(screen.queryByText('甲旧草稿')).toBeNull();
    expect(reads).toHaveLength(readsBeforeLate);
    expect(writes).toEqual([{ person: '甲', activityId, body: { rating: 3, comment: '甲旧草稿' } }]);
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(await screen.findByRole('button', { name: '已保存' })).toBeDisabled();
    expect(screen.getByRole('heading', { name: '已保存的评价 · 4 星' })).toBeVisible();
    expect(screen.getByRole('textbox')).toHaveValue('乙新草稿');
    expect(screen.getByText('乙新草稿', { selector: 'p' })).toBeVisible();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith(activityId, { rating: 4, comment: '乙新草稿' });
    expect(writes).toEqual([
      { person: '甲', activityId, body: { rating: 3, comment: '甲旧草稿' } },
      { person: '乙', activityId, body: { rating: 4, comment: '乙新草稿' } },
    ]);
  },
);

it('换场后旧提交迟回不触发旧场核对或覆盖新场', async () => {
  switchPerson('move-a');
  const records: FeedbackRecords = {
    'move-a:from': record(1, null),
    'move-a:other': record(2, '另一场原评价'),
  };
  const { save, reads, writes, router } = await openShared('from', records);
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
  let finishWrite!: () => void;
  const oldWrite = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  save.mockImplementationOnce(async (id: string, body: UpsertActivityFeedbackDto) => {
    const person = currentPerson();
    writes.push({ person, activityId: id, body });
    saveRecord(records, person, id, body);
    await oldWrite;
    throw new Error('旧场回包丢失');
  });
  fireEvent.click(screen.getByRole('radio', { name: /3 分/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '旧场草稿' } });
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
  await screen.findByText('正在核对保存结果');
  await act(() => router.navigate('/my/activities/other/feedback'));
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('另一场原评价'));
  expect(screen.getByRole('heading', { name: '已保存的评价 · 2 星' })).toBeVisible();
  fireEvent.click(screen.getByRole('radio', { name: /5 分/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '新场草稿' } });
  const readsBeforeLate = reads.length;
  await act(async () => {
    finishWrite();
    await oldWrite;
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(screen.getByRole('textbox')).toHaveValue('新场草稿');
  expect(screen.getByRole('heading', { name: '已保存的评价 · 2 星' })).toBeVisible();
  expect(screen.queryByText('旧场草稿')).toBeNull();
  expect(reads).toHaveLength(readsBeforeLate);
  expect(writes).toEqual([
    { person: 'move-a', activityId: 'from', body: { rating: 3, comment: '旧场草稿' } },
  ]);
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
  expect(await screen.findByRole('button', { name: '已保存' })).toBeDisabled();
  expect(screen.getByRole('heading', { name: '已保存的评价 · 5 星' })).toBeVisible();
  expect(screen.getByRole('textbox')).toHaveValue('新场草稿');
  expect(screen.getByText('新场草稿', { selector: 'p' })).toBeVisible();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith('other', { rating: 5, comment: '新场草稿' });
  expect(writes).toEqual([
    { person: 'move-a', activityId: 'from', body: { rating: 3, comment: '旧场草稿' } },
    { person: 'move-a', activityId: 'other', body: { rating: 5, comment: '新场草稿' } },
  ]);
});

it('页面仍显示表单但时间已过窗，提交也不发写请求', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
  const { save, read } = await enter('near-close', '2030-01-01T00:00:02.000Z');
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
  fireEvent.click(screen.getByRole('radio', { name: /3 分/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '临期草稿' } });
  const readsBefore = read.mock.calls.length;
  vi.setSystemTime(new Date('2030-01-01T00:00:03.000Z'));
  fireEvent.click(screen.getByRole('button', { name: '提交评价' }));
  await act(async () => {
    await Promise.resolve();
  });
  expect(save).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledTimes(readsBefore);
});

it('重新核对读回旧 A 不清新草稿 B，且不多写', async () => {
  switchPerson('draft-a');
  const records: FeedbackRecords = { 'draft-a:recheck-old': null };
  const { read, save, writes, router, path } = await openShared('recheck-old', records);
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
  save.mockImplementationOnce(async (id: string, body: UpsertActivityFeedbackDto) => {
    const person = currentPerson();
    writes.push({ person, activityId: id, body });
    saveRecord(records, person, id, body);
    throw new Error('A回包丢失');
  });
  read.mockRejectedValueOnce(new Error('A核对断网'));
  fireEvent.click(screen.getByRole('radio', { name: /4 分/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '旧尝试A' } });
  fireEvent.click(screen.getByRole('button', { name: '提交评价' }));
  expect(await screen.findByRole('button', { name: '重新核对' })).toBeVisible();
  expect(save).toHaveBeenCalledTimes(1);
  await act(() => router.navigate('/my/activities'));
  await act(() => router.navigate(path));
  expect(await screen.findByRole('button', { name: '已保存' })).toBeDisabled();
  expect(screen.getByRole('heading', { name: '已保存的评价 · 4 星' })).toBeVisible();
  expect(screen.getByRole('textbox')).toHaveValue('旧尝试A');
  expect(screen.getByText('旧尝试A', { selector: 'p' })).toBeVisible();
  fireEvent.click(screen.getByRole('radio', { name: /5 分/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '新草稿B' } });
  save.mockImplementationOnce(async (id: string, body: UpsertActivityFeedbackDto) => {
    const person = currentPerson();
    writes.push({ person, activityId: id, body });
    throw new Error('B回包丢失');
  });
  read.mockRejectedValueOnce(new Error('B核对断网'));
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
  expect(await screen.findByRole('button', { name: '重新核对' })).toBeVisible();
  expect(save).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: '重新核对' }));
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('新草稿B'));
  expect(screen.getByRole('radio', { name: /5 分/ })).toBeChecked();
  expect(screen.getByRole('heading', { name: '已保存的评价 · 4 星' })).toBeVisible();
  expect(screen.getByText('旧尝试A', { selector: 'p' })).toBeVisible();
  expect(screen.getByRole('button', { name: '保存修改' })).toBeEnabled();
  expect(screen.getByText('当前内容与已保存记录不一致，请确认后再提交。')).toBeVisible();
  expect(save).toHaveBeenCalledTimes(2);
  expect(writes).toEqual([
    { person: 'draft-a', activityId: 'recheck-old', body: { rating: 4, comment: '旧尝试A' } },
    { person: 'draft-a', activityId: 'recheck-old', body: { rating: 5, comment: '新草稿B' } },
  ]);
});

it('挂载无旧尝试时提交实存失联，重新核对读回 B 应清当前尝试并正常保存', async () => {
  switchPerson('fresh-b');
  const records: FeedbackRecords = { 'fresh-b:fresh-save': null };
  const { read, save, writes } = await openShared('fresh-save', records);
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
  save.mockImplementationOnce(async (id: string, body: UpsertActivityFeedbackDto) => {
    const person = currentPerson();
    writes.push({ person, activityId: id, body });
    saveRecord(records, person, id, body);
    throw new Error('回包丢失');
  });
  read.mockRejectedValueOnce(new Error('核对断网'));
  fireEvent.click(screen.getByRole('radio', { name: /4 分/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '实存失联B' } });
  fireEvent.click(screen.getByRole('button', { name: '提交评价' }));
  const retry = await screen.findByRole('button', { name: '重新核对' });
  expect(save).toHaveBeenCalledTimes(1);
  fireEvent.click(retry);
  expect(await screen.findByRole('button', { name: '已保存' })).toBeDisabled();
  expect(screen.getByRole('heading', { name: '已保存的评价 · 4 星' })).toBeVisible();
  expect(screen.getByRole('textbox')).toHaveValue('实存失联B');
  expect(screen.getByText('实存失联B', { selector: 'p' })).toBeVisible();
  fireEvent.click(screen.getByRole('radio', { name: /2 分/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '改为C' } });
  expect(screen.queryByText('当前内容与已保存记录不一致，请确认后再提交。')).toBeNull();
  expect(screen.getByRole('button', { name: '保存修改' })).toBeEnabled();
  expect(save).toHaveBeenCalledTimes(1);
  expect(writes).toEqual([
    { person: 'fresh-b', activityId: 'fresh-save', body: { rating: 4, comment: '实存失联B' } },
  ]);
});

it('重新核对在途切场并编辑新场，旧迟回不清新稿', async () => {
  switchPerson('retry-move');
  const records: FeedbackRecords = {
    'retry-move:retry-from': null,
    'retry-move:other': record(2, '另一场原评价'),
  };
  const { read, save, reads, writes, router } = await openShared('retry-from', records);
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''));
  save.mockImplementationOnce(async (id: string, body: UpsertActivityFeedbackDto) => {
    const person = currentPerson();
    writes.push({ person, activityId: id, body });
    saveRecord(records, person, id, body);
    throw new Error('旧场回包丢失');
  });
  read.mockRejectedValueOnce(new Error('旧场核对断网'));
  fireEvent.click(screen.getByRole('radio', { name: /3 分/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '旧场A' } });
  fireEvent.click(screen.getByRole('button', { name: '提交评价' }));
  const retry = await screen.findByRole('button', { name: '重新核对' });
  let finishRetry!: (
    value: Awaited<ReturnType<typeof api.app.AppActivityFeedbacksControllerGetMine>>,
  ) => void;
  const oldRetry = new Promise<Awaited<ReturnType<typeof api.app.AppActivityFeedbacksControllerGetMine>>>(
    (resolve) => {
      finishRetry = resolve;
    },
  );
  read.mockImplementationOnce(() => {
    reads.push({ person: currentPerson(), activityId: 'retry-from' });
    return oldRetry;
  });
  const readsBeforeRetry = reads.length;
  fireEvent.click(retry);
  await waitFor(() => expect(reads.length).toBe(readsBeforeRetry + 1));
  await act(() => router.navigate('/my/activities/other/feedback'));
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('另一场原评价'));
  expect(screen.getByRole('heading', { name: '已保存的评价 · 2 星' })).toBeVisible();
  fireEvent.click(screen.getByRole('radio', { name: /5 分/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '新场草稿C' } });
  await act(async () => {
    finishRetry({
      code: 0,
      message: 'ok',
      data: {
        canSubmit: true,
        windowClosesAt: '2099-01-01T00:00:00Z',
        feedback: records['retry-move:retry-from'] ?? null,
      },
    });
    await oldRetry;
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(screen.getByRole('textbox')).toHaveValue('新场草稿C');
  expect(screen.getByRole('radio', { name: /5 分/ })).toBeChecked();
  expect(screen.getByRole('heading', { name: '已保存的评价 · 2 星' })).toBeVisible();
  expect(screen.queryByText('旧场A')).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
  expect(writes).toEqual([
    { person: 'retry-move', activityId: 'retry-from', body: { rating: 3, comment: '旧场A' } },
  ]);
});
