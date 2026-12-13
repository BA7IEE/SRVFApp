import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

it.each(['retry', 'discard'])('修改资格规则失败后，%s 仅清除本次保存的旧提示', async (choice) => {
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
  fireEvent.click(await screen.findByRole('button', { name: '编辑队员等级规则' }));
  fireEvent.change(screen.getByLabelText('提示文案'), { target: { value: '修改后的等级要求' } });
  fireEvent.click(screen.getByRole('button', { name: '应用修改' }));
  expect(save).not.toHaveBeenCalled();
  const unrelated = '其他操作提醒' + choice;
  act(() => { toast.info(unrelated); });
  const submit = screen.getByRole('button', { name: '保存资格规则' });
  fireEvent.click(submit);
  expect(await screen.findByText(errorMessage(failure))).toBeTruthy();
  expect(screen.getByText('提示：修改后的等级要求')).toBeTruthy();
  if (choice === 'retry') {
    fireEvent.click(submit);
    expect(await screen.findByText('资格规则已保存')).toBeTruthy();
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
