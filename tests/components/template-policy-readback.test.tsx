import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ActivitySetupPage from '@/features/manage/ActivitySetupPage';

const reads = vi.hoisted(() => ({ time: vi.fn(), contribution: vi.fn() }));
const timed = { startAt: '2026-12-16T01:00:00Z', endAt: '2026-12-16T03:00:00Z' };
const session = { sessionId: 'session-1', name: '东站接力场', ...timed };
const position = { positionId: 'position-1', name: '补给岗' };
const activityScope = { layerCode: 'activity', sessionId: null, positionId: null };
const templateScope = { layerCode: 'template', sessionId: null, positionId: null };
const positionScope = { layerCode: 'position', sessionId: session.sessionId, positionId: position.positionId };
const timePointer = { versionId: 'time-version', definitionHash: 'time-hash' };
const overrideTimePointer = { versionId: 'time-override', definitionHash: 'override-hash' };
const contributionPointer = { versionId: 'contribution-version', definitionHash: 'contribution-hash' };
const inherit = { mode: 'inherit', pointer: null };
const explicit = (pointer: { versionId: string; definitionHash: string }) => ({ mode: 'explicit', pointer });

vi.mock('@/features/outcomes/MetricSelectionSection', () => ({ MetricSelectionSection: () => null }));
vi.mock('@/features/manage/setup-api', () => ({
  useInvalidateSetup: () => vi.fn(),
  useSetupCommandKey: () => ({ next: vi.fn(), reset: vi.fn() }),
  useSetupActivity: () => ({ isSuccess: true, isFetchedAfterMount: true, data: { activity: { title: '模板草稿', statusCode: 'draft', ...timed } } }),
  useSetupSessions: () => ({ data: [session] }),
  useSetupSessionPositions: () => [{ data: [position] }],
  useTimePolicySelection: reads.time,
  useContributionPolicySelection: reads.contribution,
  useTimePolicyOptions: () => ({ data: [
    { versionId: timePointer.versionId, policyName: '组织时长', effectiveFrom: '2026-01-01T00:00:00Z', effectiveUntil: '2070-01-01T00:00:00Z' },
    { versionId: overrideTimePointer.versionId, policyName: '岗位时长' },
  ] }),
  useContributionPolicyOptions: () => ({ data: [
    { versionId: contributionPointer.versionId, policyName: '模板贡献', effectiveFrom: '2026-12-31T16:00:00Z', effectiveUntil: null },
  ] }),
  useTemplateResolution: () => ({ data: {
    templateVersionId: 'approved-template',
    sessions: [
      { sessionId: 'not-a-current-session', code: 'S-ARCHIVED', positions: [{ positionId: position.positionId, code: 'P-FALLBACK' }] },
      { sessionId: session.sessionId, code: 'S-01', positions: [{ positionId: position.positionId, code: 'P-01' }] },
    ],
  } }),
}));

function renderPolicy() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/manage/activities/a/setup?tab=policy']}>
        <Routes><Route path="/manage/activities/:activityId/setup" element={<ActivitySetupPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('活动设置显示真实生效规则和场次岗位', () => {
  it('时长读取模板项与精确岗位覆盖，贡献采用 API 的最终解析，名称按各自真实标识关联', () => {
    reads.time.mockReturnValue({ data: { revision: 1, items: [
      { scope: activityScope, selection: inherit },
      { scope: templateScope, selection: explicit(timePointer) },
      { scope: positionScope, selection: explicit(overrideTimePointer) },
    ] } });
    reads.contribution.mockReturnValue({ data: { revision: 1,
      items: [{ scope: activityScope, selection: inherit }],
      resolved: [
        { scope: activityScope, pointer: contributionPointer, sourceLayerCode: 'template' },
        { scope: positionScope, pointer: contributionPointer, sourceLayerCode: 'template' },
      ],
    } });
    renderPolicy();
    expect(screen.getAllByText('生效：组织时长（来源：模板默认）')).toHaveLength(2);
    expect(screen.getByText('生效：岗位时长（来源：岗位 · 东站接力场 / 补给岗）')).toBeInTheDocument();
    expect(screen.getAllByText('生效：模板贡献（来源：模板默认）')).toHaveLength(2);
    expect(screen.getAllByText('场次 · 东站接力场')).toHaveLength(2);
    expect(screen.getByText('补给岗', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('场次 · 未命名场次')).toBeInTheDocument();
    expect(screen.getByText('未命名岗位')).toBeInTheDocument();
  });

  it('未指定和尚无法核对不会显示生效，未配置时保留设置入口', () => {
    reads.time.mockReturnValue({ data: { revision: 0, items: [] } });
    reads.contribution.mockReturnValue({ data: { revision: 1,
      items: [{ scope: activityScope, selection: inherit }],
      resolved: [{ scope: activityScope, pointer: null, sourceLayerCode: null }],
    } });
    renderPolicy();
    expect(screen.getByText('还没有选择时长规则')).toBeInTheDocument();
    expect(screen.getByText('还没有适用的规则')).toBeInTheDocument();
    expect(screen.getByText('暂时无法核对这里生效的规则')).toBeInTheDocument();
    expect(screen.queryByText(/^生效：/)).not.toBeInTheDocument();
  });
});

it.each([
  ['时长', 0, '组织时长 · 2026-01-01 08:00 – 2070-01-01 08:00'],
  ['贡献', 1, '模板贡献 · 2027-01-01 00:00 起'],
] as const)('%s规则的选项按北京时间标明完整年份，无截止不虚构结束日期', async (_, index, label) => {
  reads.time.mockReturnValue({ data: { revision: 1, items: [] } });
  reads.contribution.mockReturnValue({ data: { revision: 1, items: [], resolved: [] } });
  renderPolicy();
  fireEvent.click(screen.getAllByRole('button', { name: '设置活动规则' })[index]);
  fireEvent.click(await screen.findByRole('radio', { name: /^指定规则/ }));
  const option = screen.getByRole('option', { name: label }) as HTMLOptionElement;
  expect(option).toBeInTheDocument();
  fireEvent.change(screen.getByRole('combobox', { name: /时长规则|贡献分规则/ }), { target: { value: option.value } });
  expect(screen.getByText('已选：' + label)).toBeVisible();
});

it('取消岗位覆盖后不再返回本级行，时长仍继承场次、贡献仍继承活动', () => {
  reads.time.mockReturnValue({ data: { revision: 4, items: [
    { scope: activityScope, selection: inherit },
    { scope: templateScope, selection: explicit(timePointer) },
    { scope: { layerCode: 'session', sessionId: session.sessionId, positionId: null }, selection: explicit(overrideTimePointer) },
  ] } });
  reads.contribution.mockReturnValue({ data: { revision: 2,
    items: [{ scope: activityScope, selection: explicit(contributionPointer) }],
    resolved: [activityScope, positionScope].map((scope) => ({ scope, pointer: contributionPointer, sourceLayerCode: 'activity' })),
  } });
  renderPolicy();
  expect(screen.getAllByText('生效：岗位时长（来源：场次 · 东站接力场）')).toHaveLength(2);
  expect(screen.getAllByText('生效：模板贡献（来源：活动）')).toHaveLength(2);
  expect(screen.getAllByText('沿用默认规则')).toHaveLength(3);
  expect(screen.getAllByText('指定规则')).toHaveLength(2);
  expect(screen.queryByText('未设置')).not.toBeInTheDocument();
  expect(screen.queryByText('还没有选择')).not.toBeInTheDocument();
});

it('取消岗位覆盖但父级未生效或无法核实，未指定的岗位不能推断为已继承', () => {
  reads.time.mockReturnValue({ data: { revision: 4, items: [{ scope: activityScope, selection: inherit }] } });
  reads.contribution.mockReturnValue({ data: { revision: 2, items: [
    { scope: activityScope, selection: explicit(contributionPointer) },
  ], resolved: [{ scope: activityScope, pointer: contributionPointer, sourceLayerCode: 'activity' }] } });
  renderPolicy();
  expect(screen.getAllByText('未设置')).toHaveLength(3);
  expect(screen.getAllByText('还没有适用的规则')).toHaveLength(3);
  expect(screen.getByText('暂时无法核对这里生效的规则')).toBeInTheDocument();
  expect(screen.getAllByText('生效：模板贡献（来源：活动）')).toHaveLength(1);
});
