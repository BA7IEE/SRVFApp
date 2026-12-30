import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import ActivitySetupPage from '@/features/manage/ActivitySetupPage';

const review = vi.hoisted(() => ({ status: 'pending' }));
vi.mock('@/features/manage/setup-api', () => ({
  useSetupActivity: () => ({ isSuccess: true, isFetchedAfterMount: true, data: {
    activity: { allocationModeCode:'first_come',title: '送审中的活动', statusCode: 'draft', startAt: '2026-12-16T01:00:00Z', endAt: '2026-12-16T03:00:00Z' },
    publishReview: { status: review.status },
  } }),
  useRegistrationForm: () => ({ data: { version: 1, fields: [
    { label: '集合备注', fieldCode: 'note', required: true, typeCode: 'short_text',
      visibilityCode: 'self_only', exportable: false, options: null },
  ] } }),
  useInvalidateSetup: () => vi.fn(),
  useQualificationRules: () => ({ isFetchedAfterMount: true, data: { ruleSets: [] } }),
  useSetupSessions: () => ({ data: [] }),
  useSetupSessionPositions: () => [],
  useOrganizationOptions: () => ({ data: [] }),
}));

afterEach(() => { cleanup(); review.status = 'pending'; });

function show(tab: string, client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/manage/activities/a/setup?tab=' + tab]}>
        <Routes>
          <Route path="/manage/activities/:activityId/setup" element={<ActivitySetupPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

it('待审稿保留报名表可读性，不显示已被服务拒绝的编辑与保存操作', () => {
  render(show('form', new QueryClient()));
  expect(screen.getByText('集合备注')).toBeInTheDocument();
  expect(screen.getByText('发布审核中')).toBeVisible();
  expect(screen.queryByText('草稿')).toBeNull();
  expect(screen.queryByRole('button', { name: '保存报名表' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '编辑「集合备注」' })).not.toBeInTheDocument();
  expect(screen.getByText(/报名表.*撤回/)).toBeInTheDocument();
});

it('编辑期间进入待审须停用修改，撤回后仍可以编辑', () => {
  review.status = 'withdrawn';
  const client = new QueryClient();
  const view = render(show('form', client));
  fireEvent.click(screen.getByRole('button', { name: '编辑「集合备注」' }));
  expect(screen.getByRole('dialog', { name: '编辑题目' })).toBeInTheDocument();
  review.status = 'pending';
  view.rerender(show('form', client));
  expect(screen.queryByRole('dialog', { name: '编辑题目' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '保存报名表' })).not.toBeInTheDocument();
  review.status = 'withdrawn';
  view.rerender(show('form', client));
  expect(screen.getByRole('button', { name: '保存报名表' })).toBeInTheDocument();
});

it('待审核时只读资格条件，提示撤回后修改，重新提审前保留编辑能力', () => {
  const client = new QueryClient();
  const view = render(show('rules', client));
  expect(screen.queryByRole('button', { name: '保存资格条件' })).toBeNull();
  const guidance = /资格条件，请由提交人先撤回申请，修改后重新送审/;
  expect(screen.getByText(guidance)).toBeVisible();
  expect(screen.queryByRole('button', { name: /撤回/ })).toBeNull();
  review.status = 'withdrawn';
  view.rerender(show('rules', client));
  expect(screen.getByRole('button', { name: '保存资格条件' })).toBeInTheDocument();
  expect(screen.queryByText(guidance)).toBeNull();
  review.status = 'pending';
  view.rerender(show('rules', client));
  expect(screen.queryByRole('button', { name: '保存资格条件' })).toBeNull();
  expect(screen.getByText(guidance)).toBeVisible();
});

it('普通草稿七种报名条件都可以选，换成性别条件时不误用等级码', async () => {
  review.status = 'withdrawn';
  render(show('rules', new QueryClient()));
  fireEvent.click(screen.getByRole('button', { name: '添加一组条件' }));
  fireEvent.click(screen.getByRole('button', { name: '确定范围' }));
  const sheet = within(await screen.findByRole('dialog', { name: '添加条件' }));
  const select = sheet.getByRole('combobox', { name: /条件类型/ });
  expect(
    within(select)
      .getAllByRole('option')
      .map((o) => o.textContent),
  ).toEqual(['队员等级限制', '性别限制', '所属组织', '证书', '培训', '年龄', '保险']);
  fireEvent.click(sheet.getByRole('button', { name: '仅正式队员' }));
  expect(
    within(sheet.getByRole('group', { name: '队员等级限制' })).getAllByRole('checkbox', { checked: true }),
  ).toHaveLength(7);
  fireEvent.change(select, { target: { value: 'gender' } });
  fireEvent.click(sheet.getByRole('button', { name: '添加条件' }));
  expect(await sheet.findByText('请至少选一项')).toBeVisible();
});
