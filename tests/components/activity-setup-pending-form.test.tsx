import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import ActivitySetupPage from '@/features/manage/ActivitySetupPage';

const review = vi.hoisted(() => ({ status: 'pending' }));
vi.mock('@/features/manage/setup-api', () => ({
  useSetupActivity: () => ({ data: {
    activity: { title: '送审中的活动', statusCode: 'draft', startAt: '2026-12-16T01:00:00Z', endAt: '2026-12-16T03:00:00Z' },
    publishReview: { status: review.status },
  } }),
  useRegistrationForm: () => ({ data: { version: 1, fields: [
    { label: '集合备注', fieldCode: 'note', required: true, typeCode: 'short_text',
      visibilityCode: 'self_only', exportable: false, options: null },
  ] } }),
  useInvalidateSetup: () => vi.fn(),
  useQualificationRules: () => ({ data: { ruleSets: [] } }),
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
  expect(screen.queryByRole('button', { name: '保存报名表' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '编辑「集合备注」' })).not.toBeInTheDocument();
  expect(screen.getByText(/报名表.*撤回/)).toBeInTheDocument();
});

it('编辑期间进入待审须停用修改，撤回后仍可以编辑', () => {
  review.status = 'withdrawn';
  const client = new QueryClient();
  const view = render(show('form', client));
  fireEvent.click(screen.getByRole('button', { name: '编辑「集合备注」' }));
  expect(screen.getByRole('dialog', { name: '编辑字段' })).toBeInTheDocument();
  review.status = 'pending';
  view.rerender(show('form', client));
  expect(screen.queryByRole('dialog', { name: '编辑字段' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '保存报名表' })).not.toBeInTheDocument();
  review.status = 'withdrawn';
  view.rerender(show('form', client));
  expect(screen.getByRole('button', { name: '保存报名表' })).toBeInTheDocument();
});

it('待审期间资格仍可改，提示需要重新提审', () => {
  render(show('rules', new QueryClient()));
  expect(screen.getByRole('button', { name: '保存资格规则' })).toBeInTheDocument();
  expect(screen.getByText(/资格规则.*重新提审/)).toBeInTheDocument();
});
