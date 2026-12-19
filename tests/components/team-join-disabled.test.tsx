import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import TeamJoinPage from '@/features/me/TeamJoinPage';
import { useSettings } from '@/api/settings';
import { api } from '@/api/client';
import type * as MeApi from '@/features/me/api';

const state = vi.hoisted(() => ({ record: null as Record<string, unknown> | null }));
vi.mock('@/features/me/api', async (original) => ({
  ...(await original<typeof MeApi>()),
  useTeamJoinApplication: () => ({ data: state.record, isPending: false, isError: false }),
}));

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><TeamJoinPage /></MemoryRouter></QueryClientProvider>);
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  state.record = null;
  useSettings.setState({ source: 'mock' });
});

it('真实模式不展示模拟部门或提交入口', () => {
  useSettings.setState({ source: 'real' });
  const submit = vi.spyOn(api.app, 'TeamJoinApplicationsAppControllerSubmit');
  mount();
  expect(screen.getByText(/入队申请暂未开放，已有申请可在此查看进度/)).toBeInTheDocument();
  expect(screen.queryByText('山地专业救援队')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '提交入队申请' })).not.toBeInTheDocument();
  expect(submit).not.toHaveBeenCalled();
});

it('真实模式保留已有申请的只读进度', () => {
  useSettings.setState({ source: 'real' });
  state.record = {
    id: 'existing', cycleName: '本轮申请', cycleYear: 2026, statusCode: 'joining', gates: [],
    targetOrganizationIds: ['real-org', 'org-mountain'], openOrganizationIds: ['real-org'], selectedOrganizationId: 'real-org', createdAt: '2026-01-01T00:00:00Z',
    contributionPoints: 0, contributionSatisfied: false,
  };
  const update = vi.spyOn(api.app, 'TeamJoinApplicationsAppControllerUpdateTargets');
  mount();
  expect(screen.getByText(/本轮申请/)).toBeInTheDocument();
  expect(screen.getAllByText(/部门名称暂不可用/).length).toBeGreaterThan(0);
  expect(screen.queryByText(/real-org|org-mountain|山地专业救援队/)).not.toBeInTheDocument();
  expect(screen.getByText(/入队申请暂未开放，已有申请可在此查看进度/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '更新候选部门' })).not.toBeInTheDocument();
  expect(update).not.toHaveBeenCalled();
});

it('真实模式展示本人现行候选和入队部门；查不到的名称仍保留占位', () => {
  useSettings.setState({ source: 'real' });
  state.record = {
    id: 'own', cycleName: '本轮申请', cycleYear: 2026, statusCode: 'joined', gates: [],
    targetOrganizationIds: ['own-candidate', 'archived'], openOrganizationIds: ['unrelated'],
    selectedOrganizationId: 'own-enrolled', createdAt: '2026-01-01T00:00:00Z',
    contributionPoints: '5', contributionSatisfied: true, generalGatesSatisfied: true,
    organizationLabels: [
      { id: 'own-candidate', name: '本人的候选部门' },
      { id: 'own-enrolled', name: '本人入队部门' },
      { id: 'unrelated', name: '无关部门' },
    ],
  };
  mount();
  expect(screen.getByText('本人的候选部门、部门名称暂不可用')).toBeInTheDocument();
  expect(screen.getByText('本人入队部门')).toBeInTheDocument();
  expect(screen.queryByText('无关部门')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '更新候选部门' })).not.toBeInTheDocument();
});
