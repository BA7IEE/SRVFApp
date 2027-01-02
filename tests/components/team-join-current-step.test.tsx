import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import TeamJoinPage from '@/features/me/TeamJoinPage';
import { resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/demo';

let client: QueryClient | undefined;
afterEach(() => {
  cleanup();
  client?.clear();
  vi.restoreAllMocks();
});

async function show() {
  resetDb();
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('zhoumo', DEMO_PASSWORD);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/me/team-join']}>
        <TeamJoinPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const sectionTitles = () =>
  screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);

it('先看当前这一步，再改候选部门；提交与更新仍各写一次', async () => {
  const submit = vi.spyOn(api.app, 'TeamJoinApplicationsAppControllerSubmit');
  const update = vi.spyOn(api.app, 'TeamJoinApplicationsAppControllerUpdateTargets');
  await show();

  // 上一轮申请未通过：先说清当前状态，再给发起入口。
  expect(await screen.findByText('本次申请未通过。')).toBeVisible();
  expect(screen.getByText('综合评估未通过')).toBeVisible();
  expect(sectionTitles().slice(0, 2)).toEqual(['当前这一步', '发起新一轮申请']);

  // 上一轮候选（罗湖区救援队）默认带入，改一个再提交。
  fireEvent.click(screen.getByRole('checkbox', { name: /南山区救援队/ }));
  fireEvent.click(screen.getByRole('button', { name: '提交入队申请' }));
  expect(await screen.findByText(/还差 8 项通用门槛/)).toBeVisible();
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledWith({ targetOrganizationIds: ['org-city', 'org-mountain'] });

  // 当前这一步之后紧跟候选部门，门槛与贡献分退到后面。
  expect(sectionTitles().slice(0, 3)).toEqual(['当前这一步', '候选部门', '贡献分']);
  const unchanged = screen.getByRole('button', { name: '更新候选部门' });
  expect(unchanged).toBeDisabled();

  fireEvent.click(screen.getByRole('checkbox', { name: /罗湖区救援队/ }));
  const updateButton = screen.getByRole('button', { name: '更新候选部门' });
  expect(updateButton).toBeEnabled();
  fireEvent.click(updateButton);
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update).toHaveBeenCalledWith(expect.any(String), { targetOrganizationIds: ['org-mountain'] });
  await waitFor(() => expect(screen.getByRole('button', { name: '更新候选部门' })).toBeDisabled());
  expect(submit).toHaveBeenCalledTimes(1);
});
