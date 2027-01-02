import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { authBridge } from '@/api/auth-bridge';
import { useSettings } from '@/api/settings';
import type { AppSettlementItemDto } from '@/api/generated/app/types';
import SettlementPage, { CloseoutFlow } from '@/features/settlement/SettlementPage';
import { toast } from '@/ui/Toast';

const previous = useSettings.getState().source;
const root = '/api/app/v1/my/managed-activities/paper/settlement';
const ok = (data: unknown) => Response.json({ code: 0, message: 'ok', data });
const reason = '已核纸表到离';
const names = ['合成甲', '合成乙', '合成丙'];
const hours = [6, 5, 4];
const scores = [0, 2, 3];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useSettings.setState({ source: previous });
});

function setup(staleTime = 0) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime } } });
  useSettings.setState({ source: 'real' });
  const success = vi.spyOn(toast, 'success').mockImplementation(() => undefined);
  const warning = vi.spyOn(toast, 'error').mockImplementation(() => undefined);
  const rows: AppSettlementItemDto[] = names.map((label, i) => ({
    identityId: 'id' + i,
    member: { id: 'member' + i, label, realName: label, nickname: null, memberNo: 'P' + i },
    session: { id: 'night', name: '夜间搜救', code: 'A' },
    decisionCode: 'pending',
    resultCode: null,
    evidenceHoursLimit: hours[i],
    calculatedServiceHours: null,
    calculatedContributionPoints: null,
    recognizedServiceHours: null,
    recognizedContributionPoints: null,
  }));
  const state = {
    loseReceipt: false,
    denied: false,
    denyList: false,
    waitForList: undefined as Promise<void> | undefined,
    requests: [] as string[],
    effects: 0,
    deniedReads: 0,
    missingLast: false,
    drift: '',
    reads: 0,
  };
  const writes: unknown[] = [];
  const unexpected: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url, 'https://example.invalid').pathname;
    if (init.method === 'GET') {
      state.requests.push(path);
      if (path === root + '/items') await state.waitForList;
    }
    if (init.method === 'GET' && (state.denied || (state.denyList && path === root + '/items'))) {
      state.deniedReads++;
      return Response.json({ code: 40300, message: '无权' }, { status: 403 });
    }
    if (init.method === 'GET' && path === root) {
      const count = rows.filter((r) => r.decisionCode === 'pending').length;
      return ok({
        activityId: 'paper',
        activityStatusCode: 'published',
        canEditDraftItems: true,
        run: { id: 'run', statusCode: 'drafting', currentDraftVersion: 3 },
        seal: { id: 'seal', sealRevision: 1 },
        draft: {
          id: state.drift === 'draft' && writes.length ? 'other' : 'draft',
          version: 3,
          evidenceSealId: 'seal',
          statusCode: 'draft',
        },
        gaps: count ? [{ gapCode: 'pending_result', count }] : [],
      });
    }
    if (init.method === 'GET' && path === root + '/items') {
      state.reads++;
      const items = structuredClone(rows);
      if (writes.length && state.drift === 'session') items[0].session.id = 'other';
      if (writes.length && state.drift === 'member') items[0].member.id = 'other';
      return ok({ items, total: 3, page: 1, pageSize: 50 });
    }
    const single = path === root + '/items/id0' || path === root + '/items/id1';
    if (init.method !== 'PATCH' || (!single && path !== root + '/items')) {
      unexpected.push(path);
      return Response.json({ code: 40000, message: '非预期操作' }, { status: 400 });
    }
    const body = JSON.parse(String(init.body));
    writes.push({ path, body });
    const ids: string[] = single ? [path.split('/').pop()!] : body.items.map((x: { identityId: string }) => x.identityId);
    const staged = structuredClone(rows);
    const receipts = [];
    for (const id of ids) {
      const i = staged.findIndex((r) => r.identityId === id);
      if ((single || i === 2) && state.missingLast) {
        return Response.json({ code: 20060, message: '合成末项缺少规则' }, { status: 409 });
      }
      const leave = single && body.resultCode === 'leave';
      const result = {
        identityId: id,
        resultCode: leave ? 'leave' : 'present',
        recognizedServiceHours: leave ? 0 : hours[i],
        recognizedContributionPoints: leave ? 0 : scores[i],
        adjustmentReason: reason,
        calculatedServiceHours: 0,
        calculatedContributionPoints: 0,
        lateFlag: false,
        earlyLeaveFlag: false,
      };
      Object.assign(staged[i], result, { decisionCode: 'determined' });
      receipts.push({ ...result, settlementVersion: 3, settlementVersionId: 'draft' });
    }
    rows.splice(0, rows.length, ...staged);
    state.effects++;
    if (state.loseReceipt) {
      state.denied = true;
      throw new TypeError('合成整批已写后丢回包');
    }
    return ok(single ? receipts[0] : { items: receipts });
  });
  function mount(fromList = false) {
    return render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[fromList ? '/' : '/manage/activities/paper/settlement']}>
          {fromList && <Link to="/manage/activities">管理活动</Link>}
          <Routes>
            <Route path="/" element={<span>首页</span>} />
            <Route path="/manage/activities" element={<Link to="/manage/activities/paper">夜间搜救活动</Link>} />
            <Route path="/manage/activities/paper" element={<CloseoutFlow activityId="paper" overview />} />
            <Route path="/manage/activities/:activityId/settlement" element={<SettlementPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }
  return { mount, state, writes, rows, success, warning, unexpected };
}

async function prepare(batch: boolean) {
  const trigger = await screen.findByRole('button', { name: batch ? '批量认定到场' : /合成甲/ });
  await waitFor(() => expect(trigger).toBeEnabled());
  fireEvent.click(trigger);
  const form = within(screen.getByRole('dialog'));
  if (batch) fireEvent.click(form.getByLabelText('全选下列待认定人员'));
  else expect(form.getByText('待核算')).toBeVisible();
  fireEvent.change(form.getByLabelText(/认定依据/), { target: { value: reason } });
  const save = form.getByRole('button', { name: batch ? '保存 3 人次' : '保存认定' });
  await waitFor(() => expect(save).toBeEnabled());
  return save;
}

const singleWire = {
  path: root + '/items/id0',
  body: {
    expectedDraftVersion: 3,
    resultCode: 'present',
    recognizedServiceHours: 6,
    reason,
  },
};
const batchWire = {
  path: root + '/items',
  body: {
    expectedDraftVersion: 3,
    reason,
    items: [6, 5, 4].map((recognizedServiceHours, i) => ({
      identityId: 'id' + i,
      resultCode: 'present',
      recognizedServiceHours,
    })),
  },
};

it('逐人经生成客户端省略分值，按重读结果显示六小时和核定零分', async () => {
  const f = setup();
  f.mount();
  const save = await prepare(false);
  const reads = f.state.reads;
  fireEvent.click(save);
  fireEvent.click(save);
  await waitFor(() => expect(f.success).toHaveBeenCalledWith('已保存认定结果'));
  expect(f.writes).toStrictEqual([singleWire]);
  expect(f.state.reads).toBeGreaterThan(reads);
  expect(await screen.findByText(/认定 6 小时 · 贡献分 0/)).toBeVisible();
  expect(f.unexpected).toEqual([]);
});

it('末人缺规则整批拒绝，重开不补写，补齐后重新确认取得各人的核定值', async () => {
  const f = setup();
  f.state.missingLast = true;
  const before = structuredClone(f.rows);
  const view = f.mount();
  const save = await prepare(true);
  fireEvent.click(save);
  expect(await screen.findByText(/本次未保存。请联系行政外联部补齐/)).toBeVisible();
  expect(save).toBeDisabled();
  fireEvent.click(save);
  expect(f.success).not.toHaveBeenCalled();
  expect(f.rows).toEqual(before);
  view.unmount();
  f.mount();
  expect(await screen.findByText('暂无已确认记录')).toBeVisible();
  expect(f.writes).toStrictEqual([batchWire]);
  f.state.missingLast = false;
  fireEvent.click(await prepare(true));
  await waitFor(() => expect(f.success).toHaveBeenCalledWith('已保存 3 项认定'));
  expect(f.writes).toStrictEqual([batchWire, batchWire]);
  expect(f.rows.map((r) => r.recognizedContributionPoints)).toEqual([0, 2, 3]);
  expect(await screen.findByText(/贡献分合计 5/)).toBeVisible();
  expect(screen.getByText('草稿认定服务时长').parentElement).toHaveTextContent(/15\s*小时/);
  expect(f.unexpected).toEqual([]);
});

it.each([true, false])('确认前身份改变不发出旧表单，批量 %s', async (batch) => {
  const f = setup();
  f.mount();
  const save = await prepare(batch);
  const current = authBridge.getIdentityVersion();
  vi.spyOn(authBridge, 'getIdentityVersion').mockReturnValue(current + 1);
  fireEvent.click(save);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(f.writes).toEqual([]);
});

it.each(['draft', 'session', 'member'])('保存后 %s 变化不可报核对成功或自动重写', async (drift) => {
  const f = setup();
  f.state.drift = drift;
  f.mount();
  fireEvent.click(await prepare(false));
  await waitFor(() => expect(f.warning).toHaveBeenCalledWith(expect.stringContaining('请刷新核对')));
  expect(f.success).not.toHaveBeenCalled();
  expect(f.writes).toStrictEqual([singleWire]);
});

it('逐人缺规则不改发分值，原表单不重试', async () => {
  const f = setup();
  f.state.missingLast = true;
  f.mount();
  const save = await prepare(false);
  fireEvent.click(save);
  expect(await screen.findByText(/本次未保存。请联系行政外联部补齐/)).toBeVisible();
  expect(save).toBeDisabled();
  fireEvent.click(save);
  expect(f.success).not.toHaveBeenCalled();
  expect(f.writes).toStrictEqual([singleWire]);
  expect(f.rows[0].decisionCode).toBe('pending');
});

it('批量已生效后断包，回读失权及换绑均不泄露，原人恢复后只读', async () => {
  const f = setup();
  const identity = vi.spyOn(authBridge, 'getIdentityVersion').mockReturnValue(41);
  const view = f.mount();
  f.state.loseReceipt = true;
  const record = (stage: string) => {
    console.log(stage, {
      patches: f.writes.length,
      commits: f.state.effects,
      reads: f.state.reads,
      denied: f.state.deniedReads,
    });
    expect(f.writes).toStrictEqual([batchWire]);
    expect(f.state.effects).toBe(1);
    expect(f.success).not.toHaveBeenCalled();
  };
  fireEvent.click(await prepare(true));
  await waitFor(() => expect(f.state.deniedReads).toBeGreaterThan(0));
  expect(await screen.findByText(/结果可能已生效/)).toBeVisible();
  expect(document.body).not.toHaveTextContent(/合成甲|已核纸表到离|本次未保存/);
  record('回读失权');
  view.unmount();
  identity.mockReturnValue(42);
  const foreign = f.mount();
  expect(document.body).not.toHaveTextContent(/合成甲|已核纸表到离/);
  expect(await screen.findByText(/结果可能已生效/)).toBeVisible();
  expect(document.body).not.toHaveTextContent(/合成甲|已核纸表到离/);
  record('换绑拒绝');
  foreign.unmount();
  identity.mockReturnValue(43);
  f.state.denied = false;
  const reads = f.state.reads;
  f.mount();
  expect(await screen.findByText(/贡献分合计 5/)).toBeVisible();
  expect(f.state.reads).toBeGreaterThan(reads);
  for (const [i, label] of names.entries()) {
    expect(screen.getByRole('button', { name: new RegExp(label) })).toHaveTextContent(
      '认定 ' + hours[i] + ' 小时 · 贡献分 ' + scores[i],
    );
  }
  record('原人复权重开');
});


// 列表只负责导航。实际概览和逐人页共用同一客户端，保留最近成功数据和 403。
it.each(['直接复权', '再拒一次', '仅名单拒绝', '换绑后拒绝'] as const)(
  '乙已写入后断包，经列表重进 %s',
  async (scenario) => {
    const f = setup(30_000);
    const identity = vi.spyOn(authBridge, 'getIdentityVersion').mockReturnValue(41);
    const list = root + '/items';
    const enter = async () => {
      fireEvent.click(screen.getByRole('link', { name: '管理活动' }));
      fireEvent.click(await screen.findByRole('link', { name: '夜间搜救活动' }));
    };
    const details = async () => {
      fireEvent.click(await screen.findByRole('link', { name: '查看逐人结果' }));
    };
    const hidden = () => {
      expect(document.body).not.toHaveTextContent(/合成甲|合成乙|合成丙|已核纸表到离|本次未保存/);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByDisplayValue(reason)).toBeNull();
      expect(f.writes).toStrictEqual([{
        path: list + '/id1',
        body: { ...singleWire.body, recognizedServiceHours: 5 },
      }]);
      expect(f.state.effects).toBe(1);
    };
    f.mount(true);
    await enter();
    await details();
    const trigger = await screen.findByRole('button', { name: /合成乙/ });
    await waitFor(() => expect(trigger).toBeEnabled());
    fireEvent.click(trigger);
    const form = within(screen.getByRole('dialog'));
    fireEvent.change(form.getByLabelText(/认定依据/), { target: { value: reason } });
    const save = form.getByRole('button', { name: '保存认定' });
    await waitFor(() => expect(save).toBeEnabled());
    f.state.loseReceipt = true;
    fireEvent.click(save);
    await waitFor(() => expect(f.state.deniedReads).toBe(2));
    expect(await screen.findByText(/结果可能已生效/)).toBeVisible();
    hidden();
    expect(f.state.requests).toEqual([root, root, list, root, list]);
    if (scenario === '再拒一次' || scenario === '换绑后拒绝') {
      if (scenario === '换绑后拒绝') identity.mockReturnValue(42);
      const start = f.state.requests.length;
      await enter();
      await waitFor(() => expect(f.state.deniedReads).toBe(3));
      expect(await screen.findByText(/当前无法查看/)).toBeVisible();
      expect(screen.queryByRole('link', { name: '查看逐人结果' })).toBeNull();
      expect(f.state.requests.slice(start)).toEqual([root]);
      hidden();
      if (scenario === '换绑后拒绝') identity.mockReturnValue(43);
    }
    f.state.denied = false;
    if (scenario === '仅名单拒绝') {
      f.state.denyList = true;
      const start = f.state.requests.length;
      await enter();
      await details();
      await waitFor(() => expect(f.state.deniedReads).toBe(3));
      expect(await screen.findByText(/当前无法查看/)).toBeVisible();
      expect(f.state.requests.slice(start)).toEqual([root, root, list]);
      hidden();
      f.state.denyList = false;
    }
    const start = f.state.requests.length;
    let release!: () => void;
    f.state.waitForList = new Promise<void>((resolve) => { release = resolve; });
    await enter();
    await details();
    await waitFor(() => expect(f.state.requests.slice(start)).toEqual([root, root, list]));
    hidden();
    release();
    expect(await screen.findByRole('button', { name: /合成乙/ })).toHaveTextContent('认定 5 小时 · 贡献分 2');
    expect(f.state.requests.slice(start)).toEqual([root, root, list]);
    expect(f.writes).toHaveLength(1);
    expect(f.state.effects).toBe(1);
    expect(f.success).not.toHaveBeenCalled();
    expect(f.unexpected).toEqual([]);
  },
);

it('刚读过的名单仍在缓存时换绑，工作台通过也要等名单复权', async () => {
  const f = setup(30_000);
  const identity = vi.spyOn(authBridge, 'getIdentityVersion').mockReturnValue(51);
  f.mount(true);
  const enter = async () => {
    fireEvent.click(screen.getByRole('link', { name: '管理活动' }));
    fireEvent.click(await screen.findByRole('link', { name: '夜间搜救活动' }));
    fireEvent.click(await screen.findByRole('link', { name: '查看逐人结果' }));
  };
  await enter();
  await screen.findByRole('button', { name: /合成乙/ });
  const start = f.state.requests.length;
  let release!: () => void;
  f.state.waitForList = new Promise<void>((resolve) => { release = resolve; });
  f.state.denyList = true;
  identity.mockReturnValue(52);
  await enter();
  await waitFor(() => expect(f.state.requests.slice(start)).toEqual([root, root, root + '/items']));
  expect(document.body).not.toHaveTextContent(/合成甲|合成乙|合成丙/);
  release();
  expect(await screen.findByText(/当前无法查看/)).toBeVisible();
  expect(document.body).not.toHaveTextContent(/合成甲|合成乙|合成丙/);
  expect(f.writes).toEqual([]);
  expect(f.state.effects).toBe(0);
});

it('无扫码，甲按个人时段认定，乙请假，丙待核实，不能整批判缺席', async () => {
  const f = setup();
  f.rows[1].evidenceHoursLimit = null;
  f.rows[2].evidenceHoursLimit = null;
  f.mount();
  const absent = await screen.findByRole('button', { name: '批量标记缺席' });
  await waitFor(() => expect(absent).toBeEnabled());
  fireEvent.click(absent);
  const batch = within(screen.getByRole('dialog'));
  expect(batch.queryByRole('checkbox', { name: /全选/ })).toBeNull();
  expect(batch.getByRole('checkbox', { name: /合成甲/ })).toBeDisabled();
  for (const name of ['合成乙', '合成丙']) {
    expect(batch.getByRole('checkbox', { name: new RegExp(name) })).not.toBeChecked();
  }
  fireEvent.click(batch.getByRole('button', { name: '取消' }));
  fireEvent.click(await prepare(false));
  await waitFor(() => expect(f.success).toHaveBeenCalledTimes(1));
  const second = await screen.findByRole('button', { name: /合成乙/ });
  await waitFor(() => expect(second).toBeEnabled());
  fireEvent.click(second);
  const form = within(screen.getByRole('dialog'));
  const save = form.getByRole('button', { name: '保存认定' });
  fireEvent.change(form.getByLabelText(/认定依据/), { target: { value: reason } });
  expect(save).toBeDisabled();
  expect(form.getByRole('link', { name: '查看打卡记录' })).toHaveAttribute('href', '/manage/activities/paper/onsite?tab=records');
  fireEvent.change(form.getByLabelText(/结算结果/), { target: { value: 'leave' } });
  expect(save).toBeEnabled();
  const reads = f.state.reads;
  fireEvent.click(save);
  await waitFor(() => expect(f.success).toHaveBeenCalledTimes(2));
  expect(f.state.reads).toBeGreaterThan(reads);
  expect(f.writes).toStrictEqual([singleWire, {
    path: root + '/items/id1',
    body: { expectedDraftVersion: 3, resultCode: 'leave', recognizedServiceHours: 0, reason },
  }]);
  expect(f.rows[2]).toMatchObject({ decisionCode: 'pending', resultCode: null, recognizedServiceHours: null });
  expect(await screen.findByRole('button', { name: /合成丙.*需核对到离记录/ })).toBeEnabled();
  expect(f.unexpected).toEqual([]);
});
