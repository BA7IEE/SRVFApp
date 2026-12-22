import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError, errorMessage } from '@/api/errors';
import { RulesTab } from '@/features/manage/ActivitySetupPage';
import { toast, ToastViewport } from '@/ui';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each(['retry', 'discard'])('修改资格条件失败后，%s 仅清除本次保存的旧提示', async (choice) => {
  const failure = new ApiError({
    status: 0,
    code: -1,
    message: '网络中断',
    method: 'PUT',
    path: '/api/app/v1/my/managed-activities/synthetic-activity/qualification-rules',
  });
  const rule = { id: 'synthetic-rule', ruleTypeCode: 'grade', operator: 'in', enforcementCode: 'block',
    codes: ['formal'], message: '原提示', sortOrder: 0 };
  const version = (saved: boolean) => ({
    ruleSets: [{
      scope: { sessionId: null, positionId: null }, version: saved ? 2 : 1,
      rules: [saved ? { ...rule, message: '修改后的等级要求' } : rule],
    }],
  });
  let saved = false;
  vi.spyOn(api.app, 'AppManagedActivitiesControllerGetQualificationRules')
    .mockImplementation(async () => ({ code: 0, data: version(saved), message: 'ok' }) as never);
  vi.spyOn(api.app, 'AppManagedActivitiesControllerListSessions')
    .mockResolvedValue({ code: 0, data: { items: [], total: 0, page: 1, pageSize: 100 } } as never);
  vi.spyOn(api.app, 'AppManagedActivitiesControllerOrganizationOptions')
    .mockResolvedValue({ code: 0, data: [] } as never);
  const save = vi.spyOn(api.app, 'AppManagedActivitiesControllerPutQualificationRules')
    .mockRejectedValueOnce(failure)
    .mockImplementationOnce(async () => {
      saved = true;
      return { code: 0, data: version(true), message: 'ok' } as never;
    });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastViewport />
      <RulesTab activityId="synthetic-activity" canEdit />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: '编辑队员等级限制' }));
  fireEvent.change(screen.getByLabelText('给报名人的提示'), { target: { value: '修改后的等级要求' } });
  fireEvent.click(screen.getByRole('button', { name: '应用修改' }));
  expect(save).not.toHaveBeenCalled();
  const unrelated = '其他操作提醒' + choice;
  act(() => { toast.info(unrelated); });
  const submit = screen.getByRole('button', { name: '保存资格条件' });
  fireEvent.click(submit);
  expect(await screen.findByText(errorMessage(failure))).toBeTruthy();
  expect(screen.getByText('提示：修改后的等级要求')).toBeTruthy();
  if (choice === 'retry') {
    fireEvent.click(submit);
    expect(await screen.findByText('资格条件已保存')).toBeTruthy();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
  } else {
    fireEvent.click(screen.getByRole('button', { name: '放弃修改' }));
    expect(await screen.findByText('提示：原提示')).toBeTruthy();
    expect(save).toHaveBeenCalledTimes(1);
  }
  await waitFor(() => expect(screen.queryByText(errorMessage(failure))).toBeNull(), { timeout: 800 });
  expect(screen.getByText(unrelated)).toBeTruthy();
  client.clear();
});

it.each(['读回时', '提交时'])('编辑活动改过等级后，资格读取失败或%s发生冲突不能用旧规则覆盖新限制', async (phase) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  const key = ['manage', 'setup', 'synthetic-activity', 'qualification-rules'];
  client.setQueryData(key, { ruleSets: [] });
  vi.spyOn(api.app, 'AppManagedActivitiesControllerListSessions').mockResolvedValue({
    code: 0,
    data: { items: [], total: 0, page: 1, pageSize: 100 },
  } as never);
  vi.spyOn(api.app, 'AppManagedActivitiesControllerOrganizationOptions').mockResolvedValue({
    code: 0,
    data: [],
  } as never);
  const rule = {
    ruleTypeCode: 'grade',
    operator: 'in',
    enforcementCode: 'block',
    codes: ['reserve'],
    message: '仅后备',
    sortOrder: 0,
  };
  const get = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerGetQualificationRules')
    .mockRejectedValueOnce(new ApiError({ status: 503, code: 50000, message: '网络中断' }))
    .mockResolvedValue({
      code: 0,
      data: { ruleSets: [{ scope: { sessionId: null, positionId: null }, version: 2, rules: [rule] }] },
    } as never);
  const put = vi.spyOn(api.app, 'AppManagedActivitiesControllerPutQualificationRules');
  render(
    <QueryClientProvider client={client}>
      <RulesTab activityId="synthetic-activity" canEdit />
    </QueryClientProvider>,
  );
  expect(await screen.findByText('资格条件加载失败')).toBeVisible();
  expect(screen.queryByRole('button', { name: '保存资格条件' })).toBeNull();
  await act(async () => {
    await client.invalidateQueries({ queryKey: key });
  });
  fireEvent.click(await screen.findByRole('button', { name: '编辑队员等级限制' }));
  fireEvent.change(screen.getByLabelText('给报名人的提示'), { target: { value: '后备队员可报' } });
  fireEvent.click(screen.getByRole('button', { name: '应用修改' }));
  if (phase === '提交时') {
    get.mockResolvedValueOnce({
      code: 0,
      data: { ruleSets: [{ scope: { sessionId: null, positionId: null }, version: 2, rules: [rule] }] },
    } as never);
    put.mockRejectedValueOnce(new ApiError({
      method: 'PUT', code: 20255, status: 409, message: '草稿已变化',
    }));
  }
  get.mockResolvedValue({
    code: 0,
    data: {
      ruleSets: [
        {
          scope: { sessionId: null, positionId: null },
          version: 3,
          rules: [{ ...rule, codes: ['volunteer'] }],
        },
      ],
    },
  } as never);
  fireEvent.click(screen.getByRole('button', { name: '保存资格条件' }));
  expect(await screen.findByText(/这份资格条件刚被别人修改/)).toBeVisible();
  expect(screen.getByText('提示：后备队员可报')).toBeVisible();
  if (phase === '提交时') {
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0]?.[1]).toMatchObject({
      expectedVersions: [{ scope: { sessionId: null, positionId: null }, version: 2 }],
    });
  } else {
    expect(put).not.toHaveBeenCalled();
  }
  expect(screen.getByRole('button', { name: '保存资格条件' })).toBeDisabled();
  client.clear();
});

it.each([
  ['移除这组条件', '保存时'],
  ['删除队员等级限制', '保存时'],
  ['删除队员等级限制', '读回时'],
  ['删除队员等级限制', '已打开编辑框时'],
])('两端通过「%s」清空同一组等级，%s发现已一致，可继续新增条件', async (action, phase) => {
  const scope = { sessionId: null, positionId: null };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const before = { ruleSets: [{ scope, version: 1, rules: [{
    ruleTypeCode: 'grade', operator: 'in', enforcementCode: 'block',
    codes: ['reserve'], message: null, warnScore: null, sortOrder: 0,
  }] }] };
  let latest: { ruleSets: unknown[] } = before;
  let finishRead!: () => void;
  const deferred = new Promise<void>((resolve) => { finishRead = resolve; });
  const get = vi.spyOn(api.app, 'AppManagedActivitiesControllerGetQualificationRules')
    .mockImplementation(async () => {
      if (get.mock.calls.length > 1) await deferred;
      return { code: 0, data: latest, message: 'ok' } as never;
    });
  vi.spyOn(api.app, 'AppManagedActivitiesControllerListSessions')
    .mockResolvedValue({ code: 0, data: { items: [], total: 0, page: 1, pageSize: 100 } } as never);
  vi.spyOn(api.app, 'AppManagedActivitiesControllerOrganizationOptions')
    .mockResolvedValue({ code: 0, data: [] } as never);
  const put = vi.spyOn(api.app, 'AppManagedActivitiesControllerPutQualificationRules');
  if (phase === '保存时') {
    put.mockImplementationOnce(async () => {
      latest = { ruleSets: [] };
      throw new ApiError({ status: 409, code: 20255, method: 'PUT', message: '草稿已变化' });
    });
  }
  put.mockImplementationOnce(async (_, body) => {
    latest = { ruleSets: body.ruleSets.map(set => ({ ...set, version: 2 })) };
    return { code: 0, message: 'ok', data: latest } as never;
  });
  render(<QueryClientProvider client={client}><RulesTab activityId="two-editors" canEdit /></QueryClientProvider>);
  const button = (name: string) => screen.getByRole('button', { name });
  fireEvent.click(await screen.findByRole('button', { name: action }));
  if (action === '移除这组条件') {
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: action }));
  }
  const attempts = phase === '保存时' ? 1 : 0;
  const key = ['manage', 'setup', 'two-editors', 'qualification-rules'];
  if (phase === '已打开编辑框时') {
    fireEvent.click(button('添加条件'));
    latest = { ruleSets: [] };
    finishRead();
    await act(async () => { await client.invalidateQueries({ queryKey: key }); });
    expect(client.getQueryData(key)).toEqual({ ruleSets: [] });
  } else {
    if (phase === '读回时') latest = { ruleSets: [] };
    fireEvent.click(button('保存资格条件'));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(button('添加一组条件')).toBeDisabled();
    if (action === '删除队员等级限制') expect(button('添加条件')).toBeDisabled();
    finishRead();
    if (phase === '保存时') {
      await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
      expect(put.mock.calls[0]?.[1]).toEqual({ expectedVersions: [{ scope, version: 1 }], ruleSets: [] });
    }
    await waitFor(() => expect(client.getQueryData(key)).toEqual({ ruleSets: [] }));
    expect(await screen.findByText('还没有资格条件')).toBeVisible();
    expect(screen.queryByText(/这份资格条件刚被别人修改/)).toBeNull();
    expect(put).toHaveBeenCalledTimes(attempts);
    expect(screen.queryByText(/草稿已变化|资格条件已经变化/)).toBeNull();
    await waitFor(() => expect(button('添加一组条件')).toBeEnabled());
    fireEvent.click(button('添加一组条件'));
    fireEvent.click(button('确定范围'));
  }
  const sheet = within(await screen.findByRole('dialog', { name: '添加条件' }));
  fireEvent.click(sheet.getByRole('button', { name: '仅正式队员' }));
  fireEvent.click(sheet.getByRole('button', { name: '添加条件' }));
  expect(screen.queryByText(/这份资格条件刚被别人修改/)).toBeNull();
  expect(screen.queryByText(/草稿已变化|资格条件已经变化/)).toBeNull();
  expect(button('保存资格条件')).toBeEnabled();
  fireEvent.click(button('保存资格条件'));
  await waitFor(() => expect(put).toHaveBeenCalledTimes(attempts + 1));
  expect(put.mock.calls[attempts]?.[1].expectedVersions).toEqual([]);
  expect(put.mock.calls[attempts]?.[1].ruleSets[0].rules[0].codes).toHaveLength(7);
  await waitFor(() => expect(client.getQueryData(key)).toEqual(latest));
  expect(button('保存资格条件')).toBeDisabled();
  client.clear();
});
