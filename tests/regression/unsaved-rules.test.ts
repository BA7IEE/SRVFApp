import React from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '@/api/client';
import { queryClient } from '@/api/query';
import { RulesTab } from '@/features/manage/ActivitySetupPage';

afterEach(() => { cleanup(); queryClient.clear(); vi.restoreAllMocks(); onlineManager.setOnline(true); });

test('network reconnect preserves unsaved edits, and a changed server snapshot blocks overwrite', async () => {
  const payload = {
    ruleSets: [{ scope: { sessionId: null, positionId: null }, version: 1,
      rules: [{ id: 'synthetic-rule', ruleTypeCode: 'grade', operator: 'in',
        enforcementCode: 'block', codes: ['formal'], message: 'stored synthetic note', sortOrder: 0 }],
    }],
  };
  const get = vi.spyOn(api.app, 'AppManagedActivitiesControllerGetQualificationRules')
    .mockResolvedValue({ code: 0, data: payload, message: 'ok' } as never);
  vi.spyOn(api.app, 'AppManagedActivitiesControllerListSessions')
    .mockResolvedValue({ code: 0, data: { items: [], total: 0, page: 1, pageSize: 100 } } as never);
  vi.spyOn(api.app, 'AppManagedActivitiesControllerOrganizationOptions')
    .mockResolvedValue({ code: 0, data: [] } as never);
  const save = vi.spyOn(api.app, 'AppManagedActivitiesControllerPutQualificationRules');
  const page = render(React.createElement(QueryClientProvider, { client: queryClient },
    React.createElement(RulesTab, { activityId: 'synthetic-activity', canEdit: true })));
  fireEvent.click(await page.findByRole('button', { name: '编辑队员等级限制' }));
  fireEvent.change(page.getByLabelText('给报名人的提示'), { target: { value: 'unsaved synthetic note' } });
  fireEvent.click(page.getByRole('button', { name: '应用修改' }));
  expect(page.getByText('提示：unsaved synthetic note')).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  // The actual QueryClient disables focus refetch, but retains default reconnect refetch.
  // Advance the perceived clock beyond its 30-second staleTime, then restore connectivity.
  onlineManager.setOnline(false);
  const later = Date.now() + 31_000;
  vi.spyOn(Date, 'now').mockReturnValue(later);
  await act(async () => { onlineManager.setOnline(true); });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(page.getByText('提示：unsaved synthetic note')).toBeVisible();
  expect(page.getByRole('button', { name: '保存资格条件' })).toBeEnabled();
  const changed = structuredClone(payload);
  changed.ruleSets[0].rules[0].message = 'changed on server';
  changed.ruleSets[0].version = 2;
  get.mockResolvedValue({ code: 0, data: changed, message: 'ok' } as never);
  await act(async () => { await queryClient.invalidateQueries(); });
  expect(await page.findByRole('alert')).toHaveTextContent('你的修改已保留');
  expect(page.getByText('提示：unsaved synthetic note')).toBeVisible();
  expect(page.getByRole('button', { name: '保存资格条件' })).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(page.getByRole('button', { name: '放弃修改' }));
  expect(page.getByText('提示：changed on server')).toBeVisible();
});
