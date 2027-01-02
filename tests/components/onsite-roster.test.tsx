import * as onsiteApi from '@/features/manage-people/onsite-api';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, getConfig, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { MessageChannel } from 'node:worker_threads';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import type { AppManagedSessionRosterItemDto } from '@/api/generated/app/types';
import { toDateTimeLocal } from '@/lib/format';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import * as hooks from '@/lib/hooks';
import { toNullable } from '@/lib/nullable';
import { useOnsiteSessions, usePostEndCheckouts, useRecordManualAttendance } from '@/features/manage-people/onsite-api';
import { useSealEvidence } from '@/features/settlement/api';
import OnsitePage from '@/features/manage-people/OnsitePage';
import { onsiteWriteScope, reserveOnsiteWrite } from '@/features/manage-people/onsite-write-guard';

const at = '2026-12-06T08:00:00Z';
const sessions = ['session-one', 'session-two'].map((sessionId) => ({
  sessionId,
  code: sessionId,
  name: sessionId,
  startAt: at,
  endAt: at,
  checkInOpenAt: at,
  checkInCloseAt: at,
  checkOutOpenAt: at,
  checkOutCloseAt: at,
  locationRequired: false,
}));
const eligible: AppManagedSessionRosterItemDto = {
  participationIdentityId: 'eligible',
  memberLabel: '测试成员甲',
  positionName: null,
  state: 'not_checked_in',
  allowedAction: 'check_in',
  locationRequired: false,
};
const ineligible: AppManagedSessionRosterItemDto = {
  ...eligible,
  participationIdentityId: 'ineligible',
  memberLabel: '测试成员乙',
  state: 'present',
  allowedAction: null,
};

function response<T>(data: T) {
  return { code: 0, message: 'ok', data };
}

async function mount(tab = '代签与批量', staleTime = 0) {
  useSettings.setState({ source: 'real' });
  useSession.setState({ status: 'authenticated', me: { userId: 'operator-one' } as never });
  vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail').mockResolvedValue(
    response({ activity: { title: '合成活动' } }) as never,
  );
  vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListOnsiteSessions').mockResolvedValue(
    response({ items: sessions, page: 1, pageSize: 100, total: sessions.length }) as never,
  );
  vi.spyOn(api.app, 'AppManagedActivityAttendanceQrControllerList').mockResolvedValue(response([]));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/manage/activity-one/onsite']}>
        <Routes>
          <Route path="/manage/:activityId/onsite" element={<OnsitePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText(tab, { exact: true }));
  return client;
}

it('活动结算里补签退和纸质表也要等待同场尚未核实的打卡更正', async () => {
  useSettings.setState({ source: 'real' });
  useSession.setState({ status: 'authenticated', me: { userId: 'operator-one' } as never });
  const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
  const target = { targetEventId: 'original', actionCode: 'void' as const };
  await reserveOnsiteWrite(scope, 'correction', 'to-verify', target, target);
  const checkout = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerPostEndCheckouts').mockResolvedValue(response({ items: [] }));
  const manual = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerRecordManualAttendance').mockResolvedValue(response({ items: [] }));
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const page = renderHook(() => ({
    close: usePostEndCheckouts('activity-one', 'session-one'),
    record: useRecordManualAttendance('activity-one', 'session-one'),
  }), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  const item = { participationIdentityId: 'participant-one', checkOutAt: at };
  const body = { operationKey: 'postend-key', reason: '已核对名单', items: [item] };
  await act(async () => {
    await expect(page.result.current.close.mutateAsync(body)).rejects.toThrow(/先到.*现场签到/);
    await expect(page.result.current.record.mutateAsync({
      ...body, mode: 'paper', confirmed: true, items: [{ ...item, checkInAt: '2026-12-06T07:00:00Z' }],
    })).rejects.toThrow(/先到.*现场签到/);
  });
  expect(checkout).not.toHaveBeenCalled();
  expect(manual).not.toHaveBeenCalled();
  expect(localStorage.getItem(`srvf.onsite.pending.v1.${scope}`)).toContain('to-verify');
});

it('等待本场写入时，另一标签不能先封场；换账号没有发请求，解除原占用', async () => {
  useSettings.setState({ source: 'real' });
  useSession.setState({ status: 'authenticated', me: { userId: 'operator-one' } as never });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const lock = vi.fn(async (_name: string, _options: unknown, callback: () => unknown) => {
    await gate;
    return callback();
  });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: lock } });
  const save = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerRecordManualAttendance');
  const seal = vi.spyOn(api.app, 'AppManagedActivitiesControllerEvidenceSeal')
    .mockResolvedValue(response({}) as never);
  const a = new QueryClient();
  const b = new QueryClient();
  const writer = renderHook(() => useRecordManualAttendance('activity-one', 'session-one'), {
    wrapper: ({ children }) => <QueryClientProvider client={a}>{children}</QueryClientProvider>,
  });
  const peer = renderHook(() => useSealEvidence('activity-one'), {
    wrapper: ({ children }) => <QueryClientProvider client={b}>{children}</QueryClientProvider>,
  });
  act(() => writer.result.current.mutate({
    operationKey: 'wait-for-lock', reason: '核对到场表', mode: 'paper', confirmed: true,
    items: [{ participationIdentityId: 'one', checkInAt: '2026-12-06T07:00:00Z', checkOutAt: at }],
  }));
  try {
    await waitFor(() => expect(lock).toHaveBeenCalledTimes(1));
    await act(async () => { await expect(peer.result.current.mutateAsync()).rejects.toThrow(/还不确定/); });
    expect(seal).not.toHaveBeenCalled();
    act(() => useSession.setState({ me: { userId: 'other-user' } as never }));
    release();
    await waitFor(() => expect(writer.result.current.isError).toBe(true));
    expect(save).not.toHaveBeenCalled();
    expect(Object.keys(localStorage).filter((k) => k.startsWith('srvf.preparation.'))).toHaveLength(0);
  } finally {
    release();
    writer.unmount();
    peer.unmount();
    a.clear();
    b.clear();
  }
});

it('手机时钟偏快时，名单重新读回仍可代签退，以实际可操作名单为准', async () => {
  const now = Date.now();
  const person = { ...ineligible, allowedAction: 'check_out' as const, openCheckInAt: new Date(now - 3600_000).toISOString() };
  const read = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockResolvedValue(response({
      items:[person],page:1,pageSize:50,total:1,
      checkOutDeadline: new Date(now - 60_000).toISOString(),canPostEndCheckout:false,
    }));
  await mount();
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  const member = await screen.findByRole('combobox', { name: /^队员/ });
  await waitFor(() => expect(member).toBeEnabled());
  expect(within(member).getByText(/测试成员乙/)).toBeInTheDocument();
  fireEvent.change(member, {target:{value:'ineligible'}});
  fireEvent.change(screen.getByLabelText(/^代签原因/), {target:{value:'现场核对'}});
  expect(screen.getByRole('button',{name:'提交代签'})).toBeEnabled();
});

it('现场页断网跨过截止时不能使用旧名单代签，整场次也不能排队', async () => {
  const deadline = new Date(Date.now() + 700).toISOString();
  const first = {items:[eligible], page:1, pageSize:50, total:1, checkOutDeadline:deadline,canPostEndCheckout:false};
  const read = vi.spyOn(api.app,'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockResolvedValueOnce(response(first))
    .mockResolvedValue(response({...first, items:[{...eligible,allowedAction:null}],canPostEndCheckout:true}));
  const submit = vi.spyOn(api.app,'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob');
  await mount();
  const all = await screen.findByRole('radio',{name:'整场次'});
  await waitFor(()=>expect(all).toBeEnabled());
  fireEvent.click(all);
  fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '现场核实全员已到场' } });
  const whole = screen.getByRole('button',{name:'为整场次批量签到'});
  expect(whole).toBeEnabled();
  try {
    await act(async () => {
      onlineManager.setOnline(false);
      window.dispatchEvent(new Event('offline'));
      await new Promise(resolve=>setTimeout(resolve,760));
    });
    expect(read).toHaveBeenCalledOnce();
    expect(whole.isConnected && !whole.hasAttribute('disabled')).toBe(false);
    expect(screen.queryByText('按提前离场闭合')).toBeNull();
  } finally {
    await act(async () => { onlineManager.setOnline(true); window.dispatchEvent(new Event('online')); });
  }
  expect(await screen.findByText('考勤整理')).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
});

function pagedRoster(lastAllowed: boolean) {
  const rows = Array.from({length:51}, (_,index) => ({
    ...ineligible,
    participationIdentityId: 'demo-' + index,
    memberLabel: '名单队员' + (index+1),
    openCheckInAt:'2026-12-06T07:00:00Z',
    allowedAction:index===50 && lastAllowed ? 'check_out' as const : null,
  }));
  let canPost = false;
  const read=vi.spyOn(api.app,'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockImplementation(async (_a,_s,query)=>{
      const page=query?.page ?? 1;
      const pageSize=query?.pageSize ?? 50;
      return response({items:rows.slice((page-1)*pageSize,page*pageSize), page, pageSize, total:51,
        checkOutDeadline:at, canPostEndCheckout:canPost});
    });
  return {read, release:()=>{canPost=true;}};
}

it('手机时钟偏快，只在最后一页有可代签队员时仍能选到', async () => {
  const {read} = pagedRoster(true);
  await mount();
  await waitFor(()=>expect(read.mock.calls.some(c=>c[2]?.page===2 || c[2]?.pageSize===100)).toBe(true));
  fireEvent.click(await screen.findByText(/^单人代签/));
  const member = await screen.findByRole('combobox',{name:/^队员/});
  await waitFor(()=>expect(member).toBeEnabled());
  expect(within(member).getByText(/名单队员51/)).toBeVisible();
  expect(screen.queryByText('按提前离场闭合')).toBeNull();
});

it('多页名单刷新获准整理后，不受首屏旧只读状态影响', async () => {
  const {release} = pagedRoster(false);
  await mount();
  expect(await screen.findByText('名单队员51')).toBeVisible();
  release();
  fireEvent.click(screen.getByRole('button',{name:'刷新名单'}));
  expect(await screen.findByRole('checkbox',{name:/名单队员51/})).toBeEnabled();
});

it('演示快照有队员但名单已禁止代签，不能重新开放已封场的操作', async () => {
  const historical = { name:'演示队员', state:'checked_out' as const, nextAction:'check_in' as const,
    memberId:'demo',organization:'演示',positionName:null,participationIdentityId:'demo' };
  vi.spyOn(onsiteApi,'useDemoSnapshot').mockReturnValue({
    available:true, loading:false, snapshot:{participants:[historical],segments:{},packages:[],previews:[],memberNames:{}},
  });
  vi.spyOn(api.app,'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(response({
    items:[{...ineligible,memberLabel:'演示队员',state:'checked_out' as const}], page:1,pageSize:50,total:1,
    checkOutDeadline:at,canPostEndCheckout:false,
  }));
  await mount();
  expect(await screen.findByText('考勤整理')).toBeVisible();
  expect(screen.getByText('演示队员')).toBeVisible();
  expect(screen.queryByText('提交代签')).toBeNull();
  expect(screen.queryByLabelText(/^批量原因/)).toBeNull();
});

it('截止重读第二页时，不能用加载更多打断整份名单的核对', async () => {
  const deadline = new Date(Date.now() + 650).toISOString();
  const rows = Array.from({length:51}, (_,i) => ({...ineligible,
    participationIdentityId:'id-'+i, memberLabel:'场次队员'+(i+1), openCheckInAt:at}));
  let release!: () => void;
  const slow=new Promise<void>(resolve=>{release=resolve;});
  let firstPageReads=0;
  const read=vi.spyOn(api.app,'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockImplementation(async (_a,_s,params)=>{
      const page=params?.page ?? 1;
      if(page===1) firstPageReads++;
      else await slow;
      return response({items:rows.slice((page-1)*50,page*50),page,pageSize:50,total:51,
        checkOutDeadline:deadline,canPostEndCheckout:firstPageReads>1});
    });
  await mount();
  expect(await screen.findByRole('button',{name:'加载更多'})).toBeEnabled();
  await waitFor(()=>expect(read).toHaveBeenCalledTimes(3), {timeout:2500});
  const button=screen.queryByRole('button',{name:'加载更多'});
  try {
    expect(!button || button.hasAttribute('disabled')).toBe(true);
  } finally {
    await act(async()=>release());
  }
  expect(await screen.findByRole('checkbox',{name:/场次队员51/})).toBeEnabled();
  expect(read.mock.calls.map(c=>c[2]?.page)).toEqual([1,1,2]);
});

it('短暂断网后即使缓存未过期也重读，不能继续用断网前的代签权限', async () => {
  let finished=false;
  let release!: () => void;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  const read=vi.spyOn(api.app,'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockImplementation(async ()=>{
      if(finished) await pending;
      return response({items:[{...ineligible, openCheckInAt:'2026-12-06T06:00:00Z',
        allowedAction:finished?null:'check_out' as const}], page:1, pageSize:50,total:1,
        checkOutDeadline:at,canPostEndCheckout:finished});
    });
  await mount('代签与批量', 30_000);
  await waitFor(()=>expect(read).toHaveBeenCalledTimes(2));
  const member=await screen.findByRole('combobox',{name:/^队员/});
  await waitFor(()=>expect(member).toBeEnabled());
  fireEvent.change(member,{target:{value:'ineligible'}});
  fireEvent.change(screen.getByLabelText(/^代签原因/),{target:{value:'经本人确认'}});
  const send=screen.getByRole('button',{name:'提交代签'});
  expect(send).toBeEnabled();
  fireEvent.click(send);
  expect(await screen.findByRole('button',{name:'确认代签'})).toBeVisible();
  await act(async()=>{onlineManager.setOnline(false);window.dispatchEvent(new Event('offline'));});
  finished=true;
  try {
    await act(async()=>{onlineManager.setOnline(true);window.dispatchEvent(new Event('online'));});
    await waitFor(()=>expect(read).toHaveBeenCalledTimes(3));
    expect(send).toBeDisabled();
    expect(screen.queryByRole('button',{name:'确认代签'})).toBeNull();
  } finally {
    await act(async()=>release());
  }
  expect(await screen.findByText('考勤整理')).toBeVisible();
  expect(screen.queryByText('提交代签')).toBeNull();
});

it('现场操作没收到回执，截止后依然能查看已封场的名单，不开放修改', async () => {
  useSettings.setState({ source: 'real' });
  useSession.setState({ status: 'authenticated', me: { userId: 'operator-one' } as never });
  const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
  await reserveOnsiteWrite(scope, 'proxy', 'still-unknown', {participationIdentityId: 'one'});
  vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockResolvedValue(response({
      items: [{...ineligible,state:'checked_out' as const}], page:1,total:1,pageSize:50,
      checkOutDeadline: new Date(Date.now() - 60_000).toISOString(), canPostEndCheckout:false,
    }));
  await mount();
  expect(await screen.findByRole('button', { name: '核查操作结果' })).toBeVisible();
  expect(await screen.findByText(/目前只能核对名单/)).toBeVisible();
  const summary = screen.getByText(/查看本场全部名单/);
  expect(screen.getByText('测试成员乙')).toBeVisible();
  fireEvent.click(summary);
  expect(screen.getByText('测试成员乙')).not.toBeVisible();
  fireEvent.click(summary);
  expect(screen.getByText('测试成员乙')).toBeVisible();
  expect(screen.queryByText(/补录到场和离开（需纸质表）/)).toBeNull();
});

it('考勤整理保存期间锁定当前场次，失败后留在原表单', async () => {
  const open = { ...ineligible, openCheckInAt: '2026-12-06T07:00:00Z' };
  vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(response({
    items: [open], page: 1, total: 1, pageSize: 50, checkOutDeadline: at, canPostEndCheckout: true,
  }));
  let reject!: (error: Error) => void;
  const save = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerPostEndCheckouts')
    .mockImplementation(() => new Promise((_, fail) => { reject = fail; }));
  await mount();
  fireEvent.click(await screen.findByRole('checkbox', { name: /测试成员乙/ }));
  for (const field of screen.getAllByLabelText(/的离开时间/)) fireEvent.change(field, { target: { value: toDateTimeLocal(at) } });
  fireEvent.change(screen.getByLabelText(/补签退原因/), { target: { value: '纸质表核对' } });
  fireEvent.click(screen.getByRole('button', { name: '为 1 人补签退' }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  const picker = document.querySelector('#onsite-session');
  await waitFor(() => expect(picker).toBeDisabled());
  await act(async () => reject(new Error('离开时间已变更')));
  expect(await screen.findByText('离开时间已变更')).toBeVisible();
  await waitFor(() => expect(picker).toBeEnabled());
  expect(screen.getByLabelText(/补签退原因/)).toHaveValue('纸质表核对');
});

it('仅负责考勤的协办在签退截止后可直接整理，不能误用零时长闭合', async () => {
  const open = { ...ineligible, openCheckInAt: '2026-12-06T07:00:00Z' };
  const saved = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerPostEndCheckouts')
    .mockResolvedValue(response({ items: [{ eventId: 'event-one', occurredAt: at, receivedAt: at, participationIdentityId: open.participationIdentityId }] }));
  const roster = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockImplementation(async () => response({
      items: saved.mock.calls.length ? [{ ...open, state: 'checked_out' as const, openCheckInAt: null }] : [open],
      page: 1, total: 1, pageSize: 50, checkOutDeadline: at, canPostEndCheckout: true,
    }));
  await mount();
  expect(await screen.findByText('考勤整理')).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('checkbox', { name: /测试成员乙/ }));
  for (const field of screen.getAllByLabelText(/的离开时间/)) fireEvent.change(field, { target: { value: toDateTimeLocal(at) } });
  fireEvent.change(screen.getByLabelText(/补签退原因/), { target: { value: '已核实签退时间' } });
  expect(screen.queryByText('按提前离场闭合')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '为 1 人补签退' }));
  expect(await screen.findByText('本场没有需要补签退的人。')).toBeInTheDocument();
  expect(saved).toHaveBeenCalledExactlyOnceWith('activity-one', 'session-one', {
    operationKey: expect.any(String), reason: '已核实签退时间',
    items: [{ participationIdentityId: 'ineligible', checkOutAt: new Date(at).toISOString() }],
  });
  expect(roster).toHaveBeenCalledTimes(2);
});


it('纸质表回执和名单都未读回时，隐藏旧名单，恢复后同一意图可原键重试', async () => {
  const start = '2026-12-06T07:00:00Z';
  const row = { ...eligible, allowedAction: null };
  const roster = response({
    items: [row], page: 1, total: 1, pageSize: 50, attendanceStartAt: start,
    checkOutDeadline: at, canPostEndCheckout: true,
  });
  const save = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerRecordManualAttendance')
    .mockRejectedValueOnce(new ApiError({ code: -1, status: 0, message: '断网', method: 'POST' }))
    .mockResolvedValue(response({ items: [] }));
  vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockResolvedValueOnce(roster)
    .mockRejectedValueOnce(new ApiError({ code: -1, status: 0, message: '断网', method: 'GET' }))
    .mockResolvedValueOnce(roster)
    .mockResolvedValue(response({ ...roster.data, items: [{ ...row, state: 'checked_out', manualAttendance: 'paper' }] }));
  await mount();
  fireEvent.click(await screen.findByRole('button', { name: '补录到场和离开（需纸质表）' }));
  const panel = within(screen.getByRole('dialog'));
  fireEvent.click(panel.getByRole('checkbox', { name: /测试成员甲/ }));
  fireEvent.change(panel.getByLabelText(/统一到场时间/), { target: { value: toDateTimeLocal(start) } });
  fireEvent.change(panel.getByLabelText(/统一离开时间/), { target: { value: toDateTimeLocal(at) } });
  fireEvent.change(panel.getByLabelText(/录入依据/), { target: { value: '纸质表第5行' } });
  fireEvent.click(panel.getByLabelText(/我已按纸质表核对/));
  fireEvent.click(panel.getByRole('button', { name: '确认录入 1 人' }));
  expect(await screen.findByText('名单读取失败')).toBeInTheDocument();
  expect(screen.getByText(/操作结果暂时无法确认/)).toBeInTheDocument();
  expect(screen.queryByText(/测试成员甲/)).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: /重试|重新加载/ }));
  expect(await screen.findByLabelText(/录入依据/)).toHaveValue('纸质表第5行');
  fireEvent.click(screen.getByRole('button', { name: '确认录入 1 人' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('其他负责人更正了同一人的签到，刷新名单要求重选，不能沿用旧离开时间', async () => {
  const row = { ...ineligible, openCheckInAt: '2026-12-06T06:00:00Z', openCheckInEventId: 'e-1' };
  const roster = {items: [row], page: 1, total: 1, pageSize: 50, checkOutDeadline: at, canPostEndCheckout: true};
  const save = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerPostEndCheckouts')
    .mockResolvedValue(response({ items: [] }));
  vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockResolvedValueOnce(response(roster))
    .mockResolvedValue(response({ ...roster, items: [{...row, openCheckInAt: '2026-12-06T06:45:00Z', openCheckInEventId: 'e-2'}] }));
  await mount();
  fireEvent.click(await screen.findByRole('checkbox', { name: /测试成员乙/ }));
  fireEvent.change(screen.getByLabelText(/测试成员乙的离开时间/), { target: { value: toDateTimeLocal('2026-12-06T07:30:00Z') } });
  fireEvent.change(screen.getByLabelText(/补签退原因/), { target: { value: '现场核实' } });
  fireEvent.click(screen.getByRole('button', { name: '刷新名单' }));
  expect(await screen.findByText(/名单已变化/)).toBeVisible();
  expect(screen.getByRole('button', { name: '为 1 人补签退' })).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '清除选择' }));
  fireEvent.click(screen.getByRole('checkbox', { name: /测试成员乙/ }));
  expect(screen.getByLabelText(/测试成员乙的离开时间/)).toHaveValue('');
  expect(screen.getByRole('button', { name: '为 1 人补签退' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/测试成员乙的离开时间/), { target: { value: toDateTimeLocal(at) } });
  fireEvent.click(screen.getByRole('button', { name: '为 1 人补签退' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][2].items).toEqual([{participationIdentityId: 'ineligible', sourceCheckInEventId: 'e-2', checkOutAt: new Date(at).toISOString()}]);
});

it('补签退回执丢失且名单读回失败时不展示旧名单，恢复后保留提交内容及原键', async () => {
  const open = { ...ineligible, openCheckInAt: '2026-12-06T07:00:00Z' };
  const receipt = { eventId: 'event-one', occurredAt: at, receivedAt: at, participationIdentityId: open.participationIdentityId };
  const save = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerPostEndCheckouts')
    .mockRejectedValueOnce(new ApiError({ code: -1, status: 0, message: '断网', method: 'POST' }))
    .mockResolvedValue(response({ items: [receipt] }));
  const roster = response({items: [open], page: 1, total: 1, pageSize: 50, checkOutDeadline: at, canPostEndCheckout: true });
  vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockResolvedValueOnce(roster)
    .mockRejectedValueOnce(new ApiError({ code: -1, status: 0, message: '断网', method: 'GET' }))
    .mockResolvedValueOnce(roster)
    .mockResolvedValue(response({ ...roster.data, items: [{ ...open, state: 'checked_out', openCheckInAt: null }] }));
  await mount();
  fireEvent.click(await screen.findByRole('checkbox', { name: /测试成员乙/ }));
  for (const field of screen.getAllByLabelText(/的离开时间/)) fireEvent.change(field, { target: { value: toDateTimeLocal(at) } });
  fireEvent.change(screen.getByLabelText(/补签退原因/), { target: { value: '纸质表复核' } });
  fireEvent.click(screen.getByRole('button', { name: '为 1 人补签退' }));
  expect(await screen.findByText('名单读取失败')).toBeInTheDocument();
  expect(screen.getByText(/操作结果暂时无法确认/)).toBeInTheDocument();
  expect(screen.queryByText(/测试成员乙/)).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: /重试|重新加载/ }));
  expect(await screen.findByLabelText(/补签退原因/)).toHaveValue('纸质表复核');
  fireEvent.change(screen.getByLabelText(/补签退原因/), { target: { value: '修改了原因' } });
  fireEvent.click(screen.getByRole('button', { name: '为 1 人补签退' }));
  expect(await screen.findByText(/请先核对最新名单/)).toBeVisible();
  expect(save).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText(/补签退原因/), { target: { value: '纸质表复核' } });
  expect(screen.getByRole('checkbox', { name: /测试成员乙/ })).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: '为 1 人补签退' }));
  expect(await screen.findByText('本场没有需要补签退的人。')).toBeInTheDocument();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
});

it('补签退已保存但手机没收到结果，最新名单已全部签退时不再要求重选', async () => {
  const row = { ...ineligible, openCheckInEventId: 'event-1', openCheckInAt: '2026-12-06T07:00:00Z' };
  const roster = { items: [row], page: 1, total: 1, pageSize: 50, checkOutDeadline: at, canPostEndCheckout: true };
  const save = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerPostEndCheckouts')
    .mockRejectedValue(new ApiError({ code: -1, status: 0, message: '断网', method: 'POST' }));
  vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockResolvedValueOnce(response(roster))
    .mockResolvedValue(response({ ...roster, items: [{ ...row, state: 'checked_out', openCheckInAt: null }] }));
  await mount();
  fireEvent.click(await screen.findByRole('checkbox', { name: /测试成员乙/ }));
  for (const field of screen.getAllByLabelText(/的离开时间/)) fireEvent.change(field, { target: { value: toDateTimeLocal(at) } });
  fireEvent.change(screen.getByLabelText(/补签退原因/), { target: { value: '逐人核对离场时间' } });
  fireEvent.click(screen.getByRole('button', { name: '为 1 人补签退' }));
  expect(await screen.findByText('本场没有需要补签退的人。')).toBeVisible();
  expect(screen.queryByText(/请重新勾选/)).toBeNull();
  expect(screen.queryByRole('button', { name: '清除选择' })).toBeNull();
  const verify = screen.getByRole('button', { name: '已核对这场的考勤' });
  if (verify.hasAttribute('disabled')) fireEvent.click(screen.getByRole('button', { name: '刷新名单' }));
  await waitFor(() => expect(verify).toBeEnabled());
  fireEvent.click(verify);
  await waitFor(() => expect(screen.queryByText(/没收到确认结果|操作结果暂时无法确认/)).toBeNull());
  expect(save).toHaveBeenCalledTimes(1);
});

it('两人补签退丢失回执，刷新名单顺序变化也按原顺序、原操作键重试', async () => {
  const open = ['甲', '乙'].map((name, i) => ({
    ...ineligible,
    participationIdentityId: 'person-' + i,
    memberLabel: '成员' + name,
    openCheckInEventId: 'event-' + i,
    openCheckInAt: '2026-12-06T07:00:00Z',
  }));
  const save = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerPostEndCheckouts')
    .mockRejectedValueOnce(new ApiError({ code: -1, status: 0, message: '断网', method: 'POST' }))
    .mockResolvedValue(response({ items: open.map(({ participationIdentityId }) => ({
      eventId: 'out-' + participationIdentityId, participationIdentityId, occurredAt: at, receivedAt: at,
    })) }));
  const roster = { items: open, page: 1, total: 2, pageSize: 50, checkOutDeadline: at, canPostEndCheckout: true };
  const read = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockResolvedValueOnce(response(roster))
    .mockResolvedValueOnce(response({ ...roster, items: [...open].reverse() }))
    .mockResolvedValue(response({ ...roster, items: open.map((row) => ({ ...row, state: 'checked_out', openCheckInAt: null })) }));
  await mount();
  fireEvent.click(await screen.findByRole('checkbox', { name: '全选未签退人员' }));
  for (const field of screen.getAllByLabelText(/的离开时间/)) fireEvent.change(field, { target: { value: toDateTimeLocal(at) } });
  fireEvent.change(screen.getByLabelText(/补签退原因/), { target: { value: '已核实离场时间' } });
  const submit = () => screen.getByRole('button', { name: '为 2 人补签退' });
  fireEvent.click(submit());
  expect(await screen.findByText(/操作结果暂时无法确认/)).toBeVisible();
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(submit()).toBeEnabled());
  fireEvent.click(submit());
  expect(await screen.findByText('本场没有需要补签退的人。')).toBeInTheDocument();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
});

it('停留在现场页跨过签退截止，刷新权限后不再提供提前离场记零', async () => {
  const deadline = new Date(Date.now()+500).toISOString();
  const open = {...ineligible, openCheckInAt: new Date(Date.now()-900_000).toISOString()};
  const data={items:[open],page:1,total:1,pageSize:50,checkOutDeadline:deadline};
  const read=vi.spyOn(api.app,'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockResolvedValueOnce(response({...data,canPostEndCheckout:false}))
    .mockResolvedValue(response({...data,canPostEndCheckout:true}));
  await mount();
  fireEvent.click(await screen.findByText(/^单人代签/));
  expect(screen.queryByRole('button',{name:'按提前离场闭合'})).toBeNull();
  expect(await screen.findByText('考勤整理',undefined,{timeout:2500})).toBeVisible();
  await waitFor(()=>expect(read).toHaveBeenCalledTimes(2));
  expect(screen.queryByText('按提前离场闭合')).toBeNull();
  expect(await screen.findByRole('checkbox', { name: /测试成员乙/ })).toBeEnabled();
});

it('甲丢回执后乙单独转手工，重试甲仍用同一个键', async () => {
  const people = ['甲','乙'].map((label,i)=>({...ineligible,memberLabel:'成员'+label,
    participationIdentityId:'identity-'+i,openCheckInEventId:'before-'+i,
    openCheckInAt: i===0 ? '2026-12-06T07:00:00Z' : '2026-12-06T07:45:00Z'}));
  const receipt=(i:number)=>({eventId:'close-'+i,occurredAt:at,receivedAt:at,participationIdentityId:people[i].participationIdentityId});
  const save=vi.spyOn(api.app,'AppManagedActivityAttendancesControllerPostEndCheckouts')
    .mockRejectedValueOnce(new ApiError({code:-1,status:504,message:'没收到确认结果',method:'POST'}))
    .mockResolvedValue(response({items:[receipt(0)]}));
  const transfer=vi.spyOn(api.app,'AppManagedActivityAttendancesControllerRecordManualAttendance')
    .mockResolvedValue(response({items:[receipt(1)]}));
  const read=vi.spyOn(api.app,'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockImplementation(async()=>response({
      items:people.map((p,i)=>(i ? transfer.mock.calls.length : save.mock.calls.length>1)
        ? {...p,state:'checked_out' as const,openCheckInAt:null}:p),
      checkOutDeadline:at,attendanceStartAt:people[0].openCheckInAt,canPostEndCheckout:true,total:2,page:1,pageSize:50,
    }));
  await mount();
  fireEvent.click(await screen.findByRole('checkbox',{name:/成员甲/}));
  for (const field of screen.getAllByLabelText(/的离开时间/)) fireEvent.change(field, { target: { value: toDateTimeLocal(at) } });
  fireEvent.change(screen.getByLabelText(/补签退原因/),{target:{value:'甲按纸质表签退'}});
  const submit=()=>screen.getByRole('button',{name:'为 1 人补签退'});
  fireEvent.click(submit());
  await waitFor(()=>expect(read).toHaveBeenCalledTimes(2));
  await waitFor(()=>expect(submit()).toBeEnabled());
  fireEvent.click(screen.getByRole('checkbox',{name:/成员乙/}));
  fireEvent.change(screen.getByLabelText(/成员乙的离开时间/), { target: { value: toDateTimeLocal(at) } });
  fireEvent.click(screen.getByRole('button',{name:'转手工认定'}));
  fireEvent.change(screen.getByLabelText(/转手工认定原因/),{target:{value:'乙本人确认到场15分钟'}});
  fireEvent.click(screen.getByLabelText(/我已核实离开时间/));
  fireEvent.click(screen.getByRole('button',{name:'确认转手工认定'}));
  await waitFor(()=>expect(transfer).toHaveBeenCalledTimes(1));
  await waitFor(()=>expect(submit()).toBeEnabled());
  fireEvent.click(submit());
  expect(await screen.findByText('本场没有需要补签退的人。')).toBeVisible();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
  expect(screen.queryByText('已核对这场的考勤')).toBeNull();
});

it('名单第二页拒绝立即清除旧名单和草稿，恢复权限从第一页加载', async () => {
  let restored = false;
  const roster = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockImplementation(async (_activity, _session, query) => {
      if (query?.page === 2) throw new ApiError({ code: 30100, status: 403, message: '无权操作' });
      const items = restored ? [{ ...eligible, memberLabel: '测试成员丙' }] : [eligible];
      return response({ items, page: 1, pageSize: 50, total: 51 });
    });
  const client = await mount();
  fireEvent.change(await screen.findByLabelText(/^代签原因/), { target: { value: '旧草稿' } });
  const rosterKey = ['manage', 'onsite', 'activity-one', 'roster'];
  const currentKey = [...rosterKey, 'session-one', 'operator-one'];
  const previousKey = [...rosterKey, 'session-two', 'operator-one'];
  client.setQueryData(previousKey, client.getQueryData(currentKey));
  fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
  await screen.findByText('当前账号暂无此操作权限，请联系管理员开通');
  expect(screen.queryAllByText('测试成员甲', { exact: false })).toHaveLength(0);
  expect(screen.queryByLabelText(/^批量原因/)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/^代签原因/)).not.toBeInTheDocument();
  expect(client.getQueryData(currentKey)).toBeUndefined();
  expect(client.getQueryData(previousKey)).toBeUndefined();
  restored = true;
  fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
  expect(await screen.findByLabelText(/^代签原因/)).toHaveValue('');
  expect(screen.getAllByText('测试成员丙', { exact: false }).length).toBeGreaterThan(0);
  expect(roster.mock.calls.map((call) => call[2]?.page)).toEqual([1, 2, 1]);
});

it.each(['离页', '切换账号'])('%s 后场次分页取消且忽略迟到响应', async (action) => {
  useSettings.setState({ source: 'real' });
  useSession.setState({ status: 'authenticated', me: { userId: 'operator-one' } as never });
  let finish!: () => void;
  const signals: Array<AbortSignal | null | undefined> = [];
  const fetchPage = vi.fn(async (url: string, init: RequestInit) => {
    const page = Number(new URL(url).searchParams.get('page'));
    signals.push(init.signal);
    if (page === 2) await new Promise<void>((resolve) => { finish = resolve; });
    const total = useSession.getState().me?.userId === 'operator-two' && page === 1 ? 1 : 300;
    return Response.json(response({ items: [sessions[0]], page, pageSize: 100, total }));
  });
  vi.stubGlobal('fetch', fetchPage);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = renderHook(() => useOnsiteSessions('activity-one'), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(2));
  if (action === '离页') view.unmount();
  else {
    act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
    await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
  }
  await act(async () => finish());
  expect(signals[0]).toBeDefined();
  expect(signals[1]).toBe(signals[0]);
  expect(signals[0]?.aborted).toBe(true);
  expect(fetchPage.mock.calls.map(([url]) => new URL(url).searchParams.get('page')))
    .toEqual(action === '离页' ? ['1', '2'] : ['1', '2', '1']);
});

it('切换账号后隔离名单，旧账号的迟到分页不更新缓存', async () => {
  let finish!: () => void;
  const roster = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockImplementation(async (_activity, _session, query) => {
      const page = query?.page ?? 1;
      const items = useSession.getState().me?.userId === 'operator-two' ? [ineligible] : [eligible];
      if (page === 2) await new Promise<void>((resolve) => { finish = resolve; });
      return response({ items, page, pageSize: 50, total: 51 });
    });
  const client = await mount();
  fireEvent.click(await screen.findByRole('button', { name: '加载更多' }));
  await waitFor(() => expect(roster).toHaveBeenCalledTimes(2));
  act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
  await screen.findAllByText('测试成员乙');
  await act(async () => finish());
  expect(screen.queryAllByText('测试成员甲', { exact: false })).toHaveLength(0);
  expect(client.getQueryData(['manage', 'onsite', 'activity-one', 'roster', 'session-one', 'operator-one']))
    .toMatchObject({ pageParams: [1] });
});

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: async (_name: string, _options: unknown, callback: () => unknown) => callback(),
  } });
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  Reflect.deleteProperty(navigator, 'locks');
  vi.unstubAllGlobals();
  useSettings.setState({ source: 'mock' });
  vi.restoreAllMocks();
});

it('跨刷新核对同一批导入，查不到时继续锁定，只认冻结预览的真实关联', async () => {
  const previewId = 'previous-preview';
  const preview = { jobId: previewId, statusCode: 'succeeded', total: 1, succeeded: 1, failed: 0, skipped: 0, replayed: false } as const;
  const form = vi.spyOn(api, 'form').mockResolvedValue(response(preview) as never);
  vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerGetImportPreview').mockResolvedValue(response({
    ...preview,
    fileDigest: 'synthetic-file',
    parserVersion: 'attendance-import-csv/v1',
    previewHash: 'synthetic-preview',
    items: { items: [{ line: 2, statusCode: 'succeeded' }], total: 1, page: 1, pageSize: 50 },
  }));
  const execute = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerExecuteImportPreview')
    .mockRejectedValue(new ApiError({ code: 0, status: 0, message: 'offline', method: 'POST' }));
  const job = {
    jobId: 'exact-job', jobTypeCode: 'import_execute', activity: { id: 'activity-one', title: '活动', statusCode: 'published' },
    createdBy: null, statusCode: 'succeeded', total: 1, succeeded: 1, failed: 0, skipped: 0, leaseStateText: '',
    retryStateText: '', createdAt: at, startedAt: null, completedAt: null,
  } as const;
  const wrong = {...job, jobId: 'other-job'};
  const list = vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerList')
    .mockResolvedValueOnce(response({ items: [wrong], page: 1, pageSize: 50, total: 1 }) as never)
    .mockResolvedValue(response({ items: [wrong, job], page: 1, pageSize: 50, total: 2 }) as never);
  vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerListItems').mockImplementation(async (id) => response({
    items: [{ itemId: 'read-only-row', itemKey: `preview:${id === job.jobId ? previewId : 'other-preview'}:line:2`,
      statusCode: 'succeeded', attempts: 1, lastErrorCode: null, safeMessage: null }],
    page: 1, pageSize: 1, total: 1,
  }) as never);
  const stats = () => {
    const card = screen.queryByText('导入结果', { exact: true })?.closest('.rounded-card');
    return Array.from(card?.querySelectorAll('dl > div') ?? [], row =>
      [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent]);
  };
  const pending: Array<{ locked: boolean; rows: ReturnType<typeof stats>; writes: number }> = [];
  const detail = vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerDetail')
    .mockImplementation(async () => {
      // 独立消息送达即返回，先记录此时的界面，不等测试断言放行。
      await new Promise<void>((resolve) => {
        const { port1, port2 } = new MessageChannel();
        port1.once('message', () => {
          port1.close();
          port2.close();
          resolve();
        });
        port2.postMessage(null);
      });
      pending.push({
        locked: !screen.queryByRole('button', { name: '执行导入' }),
        rows: stats(),
        writes: execute.mock.calls.length,
      });
      return response({ ...job, retryFailedAllowed: false, cancelAllowed: false });
    });

  const expectReceipt = async (nth: 1 | 2) => {
    const deadline = performance.now() + getConfig().asyncUtilTimeout;
    await screen.findByText('导入结果', { exact: true });
    if (nth === 1) {
      expect(screen.queryByRole('button', {name: '执行导入'})).not.toBeInTheDocument();
      expect(execute).toHaveBeenCalledOnce();
      expect(list).toHaveBeenCalledTimes(2);
      expect(form).toHaveBeenCalledOnce();
    }
    const check = () => {
      expect(detail).toHaveBeenNthCalledWith(nth, job.jobId);
      expect(stats(), 'receipt statistics').toEqual([['成功', '1'], ['失败', '0'], ['跳过', '0']]);
    };
    const timeout = deadline - performance.now();
    if (timeout <= 0) throw new Error('等待导入结果超时');
    await waitFor(check, { timeout });
    expect(pending[nth - 1]).toEqual({ locked: true, rows: [], writes: 1 });
    expect(detail).toHaveBeenCalledTimes(nth);
    expect(execute).toHaveBeenCalledOnce();
    expect(list).toHaveBeenCalledTimes(2);
    expect(form).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: '执行导入' })).not.toBeInTheDocument();
  };

  await mount('导入');
  fireEvent.change(document.querySelector('input[accept=".csv,text/csv"]')!, {
    target: { files: [new File(['synthetic member'], 'do-not-store.csv', { type: 'text/csv' })] },
  });
  fireEvent.change(screen.getByLabelText(/^导入原因/), { target: { value: 'sensitive example reason' } });
  const generate = screen.getByRole('button', {name: '生成预览'});
  await waitFor(() => expect(generate).toBeEnabled());
  fireEvent.click(generate);
  await screen.findByRole('button', { name: '执行导入' });

  cleanup();
  await mount('导入');
  await screen.findByText('导入预览', { exact: true });
  const submit = await screen.findByRole('button', { name: '执行导入' });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  await screen.findByText('上次导入待核对', { exact: true });
  cleanup();
  await mount('导入');
  await screen.findByText('上次导入待核对', { exact: true });
  fireEvent.click(screen.getByRole('button', {name: '核对上次导入'}));
  await screen.findByText(/暂时查不到与本次预览对应/);
  expect(screen.getByRole('button', { name: '执行导入' })).toBeDisabled();
  expect(detail).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', {name: '核对上次导入'}));
  await expectReceipt(1);
  expect(detail).toHaveBeenCalledWith(job.jobId);
  expect(JSON.stringify(localStorage)).not.toMatch(/sensitive example reason|synthetic member|do-not-store/);

  cleanup();
  await mount('导入');
  await expectReceipt(2);
  expect(screen.queryByText('上次导入待核对')).not.toBeInTheDocument();
  act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
  await waitFor(() => expect(screen.queryByText('导入结果', { exact: true })).not.toBeInTheDocument());
  expect(screen.queryByText('导入预览', { exact: true })).not.toBeInTheDocument();
  expect(detail).toHaveBeenCalledTimes(2);
  expect(execute).toHaveBeenCalledOnce();
});

it('生成预览回执丢失后，刷新用同一键核对，未知和处理中均不重新提交', async () => {
  const previewId = 'recovered-original-preview';
  const form = vi.spyOn(api, 'form')
    .mockRejectedValue(new ApiError({ code: 0, status: 0, message: 'offline', method: 'POST' }));
  const lookup = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupImportPreview')
    .mockResolvedValueOnce(response({ status: 'unknown' }))
    .mockResolvedValueOnce(response({ status: 'recorded', previewId, jobStatus: 'pending' }))
    .mockResolvedValueOnce(response({ status: 'recorded', previewId, jobStatus: 'succeeded' }));
  const detail = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerGetImportPreview')
    .mockResolvedValue(response({
      jobId: previewId, statusCode: 'succeeded', total: 1, succeeded: 1, failed: 0, skipped: 0,
      fileDigest: 'synthetic-file', parserVersion: 'attendance-import-csv/v1', previewHash: 'synthetic-preview',
      items: { items: [], total: 1, page: 1, pageSize: 50 },
    }));
  const execute = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerExecuteImportPreview');
  await mount('导入');
  fireEvent.change(document.querySelector('input[accept=".csv,text/csv"]')!, {
    target: { files: [new File(['do-not-persist-csv'], 'do-not-persist-name.csv', { type: 'text/csv' })] },
  });
  fireEvent.change(screen.getByLabelText(/^导入原因/), { target: { value: 'do-not-persist-reason' } });
  const generate = screen.getByRole('button', { name: '生成预览' });
  await waitFor(() => expect(generate).toBeEnabled());
  fireEvent.click(generate);
  await waitFor(() => expect(form).toHaveBeenCalledOnce());
  const operationKey = (form.mock.calls[0][1] as FormData).get('operationKey');
  expect(typeof operationKey).toBe('string');
  expect(JSON.stringify(localStorage)).not.toMatch(/do-not-persist/);
  cleanup();

  await mount('导入');
  await screen.findByText('上次生成预览待核对', { exact: true });
  const query = screen.getByRole('button', { name: '核对上次预览' });
  fireEvent.click(query);
  await screen.findByText(/暂时无法确认服务器是否收到这次预览/);
  expect(screen.getByRole('button', { name: '生成预览' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: '执行导入' })).not.toBeInTheDocument();
  fireEvent.click(query);
  await screen.findByText(/服务器尚未返回处理结果/);
  expect(detail).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '生成预览' })).toBeDisabled();
  fireEvent.click(query);
  await screen.findByText(/已找到这次预览/);
  await waitFor(() => expect(screen.getByRole('button', { name: '执行导入' })).toBeEnabled());
  expect(lookup.mock.calls.map((call) => call[2])).toEqual(Array(3).fill({ operationKey }));
  expect(detail.mock.calls[0]?.[1]).toBe(previewId);
  expect(form).toHaveBeenCalledOnce();
  expect(execute).not.toHaveBeenCalled();
});

it.each([
  {
    statusCode: 'failed',
    rows: [],
    expected: '这次预览没有完成。请重新选择 CSV 文件，再生成预览。',
  },
  {
    statusCode: 'partial_failed',
    rows: [{ line: 2, statusCode: 'failed', lastErrorCode: toNullable('BAD_REQUEST'), safeMessage: toNullable('原 CSV 行不符合导入条件') }],
    expected: '有不合格的行，预览不能执行。请修正文件后重新生成预览。',
  },
])('CSV 预览 $statusCode 提示对应的处理办法并保留失败行', async ({ statusCode, rows, expected }) => {
  const previewId = 'synthetic-failed-preview';
  const receipt = { jobId: previewId, statusCode, total: rows.length, succeeded: 0, failed: rows.length, skipped: 0, replayed: false };
  const form = vi.spyOn(api, 'form').mockResolvedValue(response(receipt) as never);
  vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerGetImportPreview')
    .mockResolvedValue(response({
      ...receipt,
      fileDigest: 'synthetic-file', parserVersion: 'attendance-import-csv/v1', previewHash: 'synthetic-preview',
      items: { items: rows, total: rows.length, page: 1, pageSize: 50 },
    }));
  await mount('导入');
  fireEvent.change(document.querySelector('input[accept=".csv,text/csv"]')!, {
    target: { files: [new File(['synthetic-csv'], 'synthetic.csv', { type: 'text/csv' })] },
  });
  fireEvent.change(screen.getByLabelText(/^导入原因/), { target: { value: '合成处理结果验证' } });
  const generate = screen.getByRole('button', { name: '生成预览' });
  await waitFor(() => expect(generate).toBeEnabled());
  fireEvent.click(generate);
  await screen.findByText(expected);
  expect(screen.queryByRole('button', { name: '执行导入' })).not.toBeInTheDocument();
  if (rows.length > 0) expect(screen.getByText('原 CSV 行不符合导入条件')).toBeInTheDocument();
  expect(form).toHaveBeenCalledOnce();
});

it('换同名同尺寸 CSV 或改原因均要求新预览，只执行最后一份核对结果', async () => {
  const result = (jobId: string) => ({
    jobId, statusCode: 'succeeded', total: 1, succeeded: 1, failed: 0, skipped: 0, replayed: false,
  } as const);
  let releasePreview!: () => void;
  const pendingPreview = new Promise<void>((resolve) => { releasePreview = resolve; });
  const create = vi.spyOn(api, 'form')
    .mockImplementationOnce(async () => {
      await pendingPreview;
      return response(result('preview-a')) as never;
    })
    .mockResolvedValueOnce(response(result('preview-b')) as never)
    .mockResolvedValueOnce(response(result('preview-c')) as never);
  vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerGetImportPreview')
    .mockImplementation(async (_activityId, previewId) => response({
      ...result(previewId),
      fileDigest: `file-${previewId}`,
      parserVersion: 'attendance-import-csv/v1',
      previewHash: `hash-${previewId}`,
      items: { items: [{ line: 2, statusCode: 'succeeded' }], total: 1, page: 1, pageSize: 50 },
    }));
  const execute = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerExecuteImportPreview')
    .mockResolvedValue(response(result('execution')));
  await mount('导入');
  const input = document.querySelector<HTMLInputElement>('input[accept=".csv,text/csv"]')!;
  const reason = screen.getByLabelText(/^导入原因/);
  const generate = screen.getByRole('button', { name: '生成预览' });
  const first = new File(['甲'], 'same.csv', { type: 'text/csv' });
  const second = new File(['乙'], 'same.csv', { type: 'text/csv' });
  expect(first.size).toBe(second.size);
  fireEvent.change(input, { target: { files: [first] } });
  fireEvent.change(reason, { target: { value: '补录甲' } });
  await waitFor(() => expect(generate).toBeEnabled());
  fireEvent.click(generate);
  await waitFor(() => {
    expect(input).toBeDisabled();
    expect(reason).toBeDisabled();
  });
  await act(async () => releasePreview());
  await screen.findByRole('button', { name: '执行导入' });

  fireEvent.change(input, { target: { files: [second] } });
  expect(screen.queryByRole('button', { name: '执行导入' })).not.toBeInTheDocument();
  expect(screen.getByText(/请重新生成预览/)).toBeInTheDocument();
  fireEvent.click(generate);
  await screen.findByRole('button', { name: '执行导入' });
  const [original, replaced] = create.mock.calls.map(([, form]) => form as FormData);
  expect(original?.get('operationKey')).not.toBe(replaced?.get('operationKey'));
  expect(replaced?.get('file')).toBe(second);

  fireEvent.change(reason, { target: { value: '补录乙' } });
  expect(screen.queryByRole('button', { name: '执行导入' })).not.toBeInTheDocument();
  expect(execute).not.toHaveBeenCalled();
  fireEvent.click(generate);
  fireEvent.click(await screen.findByRole('button', { name: '执行导入' }));
  await screen.findByText('导入结果', { exact: true });
  expect(create.mock.calls[2]?.[1]?.get('reason')).toBe('补录乙');
  expect(execute).toHaveBeenCalledExactlyOnceWith('activity-one', 'preview-c', {
    fileDigest: 'file-preview-c',
    parserVersion: 'attendance-import-csv/v1',
    previewHash: 'hash-preview-c',
    operationKey: expect.any(String),
  });
  expect(screen.queryByRole('button', { name: '执行导入' })).not.toBeInTheDocument();
});

describe('真实模式提前离场', () => {
  it('在场队员只能正常签退，不提供整段记零或自动代签', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(response({ items: [{ ...ineligible, allowedAction: 'check_out' }], total: 1, page: 1, pageSize: 50 }));
    const close = vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyClose');
    const proxy = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch');
    await mount();
    fireEvent.click(await screen.findByText(/^单人代签/));
    expect(await screen.findByText('测试成员乙（签退）')).toBeInTheDocument();
    expect(screen.queryByText(/提前离场闭合|确认提前离场|本段时长和贡献分都记为 0/)).toBeNull();
    expect(close).not.toHaveBeenCalled();
    expect(proxy).not.toHaveBeenCalled();
  });
  it('原单未知时保留本人保护，刷新后只给同名另一人代签退', async () => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'early', 'old-event', { participationIdentityId: 'ineligible' });
    const before = localStorage.getItem(`srvf.onsite.pending.v1.${scope}`);
    const original = { ...ineligible, positionName: '北门', allowedAction: 'check_out' as const };
    const peer = { ...original, participationIdentityId: 'another-member', positionName: '南门' };
    const list = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
      .mockResolvedValue(response({ items: [original, peer, eligible], total: 3, page: 1, pageSize: 50 }));
    vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyCloseReceipt').mockResolvedValue(response({ status: 'unknown' }));
    const proxy = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch').mockRejectedValue(new Error('offline'));
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    await screen.findByText(/暂时查不到结果/);
    fireEvent.click(screen.getByRole('button', { name: '刷新名单' }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    fireEvent.click(await screen.findByText('单人代签'));
    const select = await screen.findByRole('combobox', { name: /^队员/ });
    expect([...select.querySelectorAll('option')].map(option => option.value)).toEqual(['', 'another-member']);
    fireEvent.change(select, { target: { value: 'another-member' } });
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '现场核实' } });
    fireEvent.click(screen.getByRole('button', { name: '提交代签' }));
    fireEvent.click(screen.getByRole('button', { name: '确认代签' }));
    await waitFor(() => expect(proxy).toHaveBeenCalledExactlyOnceWith('activity-one', 'session-one',
      expect.objectContaining({ participationIdentityId: 'another-member', actionCode: 'check_out' })));
    expect(localStorage.getItem(`srvf.onsite.pending.v1.${scope}`)).toBe(before);
  });
  it('名单权限被拒绝时不提供提前离场提交', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockRejectedValue(new ApiError({ code: 30100, status: 403, message: '无权操作' }));
    const close = vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyClose');
    await mount();
    expect(await screen.findByText('当前账号暂无此操作权限，请联系管理员开通')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '按提前离场闭合' })).not.toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
  });
  it('核查旧操作等待浏览器锁时切换账号，保留旧记录且不显示原回执', async () => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'early', 'saved-early-key', { participationIdentityId: 'ineligible' });
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(response({ items: [ineligible], total: 1, page: 1, pageSize: 50 }));
    vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyCloseReceipt').mockResolvedValue(response({ status: 'committed', eventId: 'evt', occurredAt: at, actionCode: 'early_departure_close', participationIdentityId: 'ineligible' }) as never);
    await mount();
    let release!: () => void;
    let locked = false;
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_name: string, _options: unknown, callback: () => unknown) => new Promise((resolve) => { locked = true; release = () => resolve(callback()); }) } });
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    await waitFor(() => expect(locked).toBe(true));
    act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
    await act(async () => release());
    expect(screen.queryByText(/已确认提前离场/)).toBeNull();
    expect(localStorage.getItem(`srvf.onsite.pending.v1.${scope}`)).not.toBeNull();
  });
  it.each([true, false])('只在提前离场处理结果与原目标匹配=%s 时解除待确认', async (matches) => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'early', 'saved-early-key', { participationIdentityId: 'ineligible', reason: 'private reason' });
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(response({ items: [ineligible], total: 1, page: 1, pageSize: 50 }));
    vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyCloseReceipt').mockResolvedValue(response({ status: 'committed', eventId: 'synthetic-event', occurredAt: at, participationIdentityId: matches ? 'ineligible' : 'wrong-target', actionCode: 'early_departure_close' }));
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    if (matches) {
      expect(await screen.findByText(/已确认提前离场操作于.*提交，当前状态请以名单为准/)).toBeInTheDocument();
      expect(screen.queryByText(/已确认提前离场：.*该出勤时段工时和贡献均记为 0/)).not.toBeInTheDocument();
      expect(localStorage.getItem(`srvf.onsite.pending.v1.${scope}`)).toBeNull();
    } else {
      expect(await screen.findByText(/暂时无法核对结果/)).toBeInTheDocument();
      expect(localStorage.getItem(`srvf.onsite.pending.v1.${scope}`)).not.toBeNull();
    }
  });
  it.each(['operator-two', 'operator-one'])('查询途中换为 %s 的另一成员，不释放原身份待确认记录', async (userId) => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'early', 'saved-early-key', { participationIdentityId: 'ineligible', reason: 'private reason' });
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(response({ items: [ineligible], total: 1, page: 1, pageSize: 50 }));
    let resolveReceipt!: (value: ReturnType<typeof response>) => void;
    vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyCloseReceipt').mockReturnValue(new Promise((resolve) => { resolveReceipt = resolve as typeof resolveReceipt; }));
    await mount();
    act(() => useSession.setState({ me: { userId: 'operator-one', memberId: 'member-A' } as never }));
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    await waitFor(() => expect(resolveReceipt).toBeDefined());
    act(() => useSession.setState({ me: { userId, memberId: 'member-B' } as never }));
    await act(async () => resolveReceipt(response({ status: 'committed', eventId: 'evt', occurredAt: at, participationIdentityId: 'ineligible', actionCode: 'early_departure_close' })));
    expect(localStorage.getItem(`srvf.onsite.pending.v1.${scope}`)).not.toBeNull();
    expect(screen.queryByText(/已确认提前离场/)).not.toBeInTheDocument();
  });
  it.each(['unknown', 'incomplete', 'offline', 'forbidden'])('刷新恢复旧请求仅查原单，%s 不释放、不改签退', async (result) => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'early', 'saved-early-key', { participationIdentityId: 'ineligible' });
    const before = localStorage.getItem(`srvf.onsite.pending.v1.${scope}`);
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(response({ items: [ineligible], total: 1, page: 1, pageSize: 50 }));
    const close = vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyClose');
    const lookup = vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyCloseReceipt');
    if (result === 'offline') lookup.mockRejectedValue(new Error('offline'));
    else if (result === 'forbidden') lookup.mockRejectedValue(new ApiError({ code: 30100, status: 403, message: '无权操作' }));
    else lookup.mockResolvedValue(response({ status: result === 'unknown' ? 'unknown' : 'committed' }) as never);
    await mount();
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    expect(lookup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '核查操作结果' }));
    expect(await screen.findByText(result === 'unknown' ? /暂时查不到结果/ : /暂时无法核对结果/)).toBeInTheDocument();
    expect(lookup).toHaveBeenCalledWith('activity-one', 'session-one', { eventKey: 'saved-early-key' });
    expect(close).not.toHaveBeenCalled();
    expect(localStorage.getItem(`srvf.onsite.pending.v1.${scope}`)).toBe(before);
  });
});

describe('真实数据源现场作业', () => {
  it.each(['proxy', 'bulk'] as const)('核查 %s 处理结果等待锁时切场次，返回后仍可核查原操作', async (kind) => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, kind, 'saved-pending-key', {});
    let resume!: () => void;
    let locked = false;
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
      request: (_name: string, _options: unknown, callback: () => unknown) => {
        locked = true;
        return new Promise((resolve) => { resume = () => resolve(callback()); });
      },
    } });
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    if (kind === 'proxy') {
      vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupProxyPunch').mockResolvedValue(
        response({ status: 'committed', eventId: 'event-one', occurredAt: at, participationIdentityId: 'eligible', actionCode: 'check_in' }),
      );
    } else {
      vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupBulkPunch').mockResolvedValue(
        response({ status: 'committed', jobId: 'job-one', jobStatus: 'pending', actionCode: 'check_in' }),
      );
    }
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    await waitFor(() => expect(locked).toBe(true));
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-two' } });
    await act(async () => resume());
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-one' } });
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    expect(localStorage.getItem(`srvf.onsite.pending.v1.${scope}`)).not.toBeNull();
  });

  it('批量回执等待锁时换账号，不释放原账号的操作记录', async () => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'bulk', 'saved-account-key', {});
    let resume!: () => void;
    let locked = false;
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
      request: (_name: string, _options: unknown, callback: () => unknown) => {
        locked = true;
        return new Promise((resolve) => { resume = () => resolve(callback()); });
      },
    } });
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupBulkPunch').mockResolvedValue(
      response({ status: 'committed', jobId: 'job-one', jobStatus: 'pending', actionCode: 'check_in' }),
    );
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    await waitFor(() => expect(locked).toBe(true));
    act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
    await act(async () => resume());
    expect(screen.queryByText('批量任务')).not.toBeInTheDocument();
    act(() => useSession.setState({ me: { userId: 'operator-one' } as never }));
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    expect(localStorage.getItem(`srvf.onsite.pending.v1.${scope}`)).not.toBeNull();
  });

  it('单人代签回执不明，在原操作处核查原号，未确认时不重发', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    const write = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch')
      .mockRejectedValue(new ApiError({ code: 50000, status: 502, message: '未收到回执' }));
    const lookup = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupProxyPunch')
      .mockResolvedValueOnce(response({ status: 'unknown' }))
      .mockResolvedValueOnce(response({ status: 'committed', eventId: 'confirmed', occurredAt: at, participationIdentityId: 'eligible', actionCode: 'check_in' }));
    await mount();
    const member = await screen.findByRole('combobox', { name: /^队员/ });
    await waitFor(() => expect(member).toBeEnabled());
    fireEvent.change(member, { target: { value: 'eligible' } });
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '核对本人' } });
    const submit = screen.getByRole('button', { name: '提交代签' });
    fireEvent.click(submit);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认代签' }));
    const region = await screen.findByRole('region', { name: '单人代签核查' });
    await waitFor(() => expect(region).toHaveFocus());
    expect(region).toHaveTextContent('可能已经生效');
    expect(screen.getAllByRole('button', { name: '核查操作结果' })).toHaveLength(1);
    const check = within(region).getByRole('button', { name: '核查操作结果' });
    fireEvent.click(check);
    expect(await within(region).findByText(/暂时查不到结果/)).toBeVisible();
    expect(submit).toBeDisabled();
    fireEvent.click(check);
    expect(await screen.findByText(/已确认代签到/)).toBeVisible();
    expect(write).toHaveBeenCalledOnce();
    expect(lookup).toHaveBeenCalledTimes(2);
    for (const args of lookup.mock.calls) expect(args[2]).toEqual({ eventKey: write.mock.calls[0][2].eventKey });
  });

  it('刷新后仅用保存的 key 查单次回执，unknown 不解锁，committed 才显示事件', async () => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'proxy', 'saved-event-key', { secret: 'not sent again' });
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    const write = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch');
    const lookup = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupProxyPunch')
      .mockResolvedValueOnce(response({ status: 'unknown' }))
      .mockResolvedValueOnce(response({ status: 'committed', eventId: 'event-one', occurredAt: at, participationIdentityId: 'eligible', actionCode: 'check_in' }));
    await mount();
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '核查操作结果' }));
    expect(await screen.findByText(/暂时查不到结果/)).toBeInTheDocument();
    expect(lookup).toHaveBeenCalledWith('activity-one', 'session-one', { eventKey: 'saved-event-key' });
    expect(screen.getByRole('button', { name: '提交代签' })).toBeDisabled();
    expect(localStorage.length).toBeGreaterThan(0);
    cleanup();
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    expect(await screen.findByText(/已确认代签到/)).toBeInTheDocument();
    expect(screen.queryByText(/没有收到操作结果/)).not.toBeInTheDocument();
    expect(write).not.toHaveBeenCalled();
    act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
    expect(screen.queryByText(/已确认代签到/)).not.toBeInTheDocument();
  });

  it('批量回执仅确认任务已创建，并读取任务进度', async () => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'bulk', 'saved-bulk-key', {});
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    const lookup = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupBulkPunch')
      .mockResolvedValue(response({ status: 'committed', jobId: 'job-one', jobStatus: 'pending', actionCode: 'check_in' }));
    const job = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerGetBulkPunchJob')
      .mockResolvedValue(response({ jobId: 'job-one', statusCode: 'pending', total: 1, succeeded: 0, failed: 0, skipped: 0 }) as never);
    const write = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob');
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    expect(await screen.findByText(/已确认批量任务创建/)).toBeInTheDocument();
    expect(lookup).toHaveBeenCalledWith('activity-one', 'session-one', { operationKey: 'saved-bulk-key' });
    await waitFor(() => expect(job).toHaveBeenCalledWith('activity-one', 'job-one'));
    expect(write).not.toHaveBeenCalled();
    act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
    expect(screen.queryByText('批量任务')).not.toBeInTheDocument();
  });

  it('回执缺少必要字段时保持锁定', async () => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'proxy', 'saved-broken-key', {});
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupProxyPunch')
      .mockResolvedValue(response({ status: 'committed' }));
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    expect(await screen.findByText(/暂时无法核对结果/)).toBeInTheDocument();
    expect(screen.getByText(/没有收到操作结果/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '提交代签' })).toBeDisabled();
  });

  it('核查途中换账号，旧回执不能解除原账号锁或显示给新账号', async () => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'proxy', 'saved-switch-key', {});
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    let finish!: (value: unknown) => void;
    const lookup = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupProxyPunch')
      .mockImplementation(() => new Promise((resolve) => { finish = resolve; }) as never);
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    await waitFor(() => expect(lookup).toHaveBeenCalledOnce());
    act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
    await act(async () => finish(response({ status: 'committed', eventId: 'event-one', occurredAt: at, participationIdentityId: 'eligible', actionCode: 'check_in' })));
    expect(screen.queryByText(/已确认代签到/)).not.toBeInTheDocument();
    act(() => useSession.setState({ me: { userId: 'operator-one' } as never }));
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
  });
  it.each(['check_in', 'check_out'] as const)('定位失败时可单人代签 %s，确认后请求里不带定位', async (allowedAction) => {
    vi.spyOn(hooks, 'useGeolocation').mockReturnValue({
      state: 'unavailable', position: null, error: '定位超时，请重试', request: vi.fn(),
    });
    const row = { ...eligible, allowedAction, locationRequired: true };
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [row], total: 1, page: 1, pageSize: 50 }),
    );
    const proxy = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch')
      .mockResolvedValue(response({ eventTypeCode: allowedAction, occurredAt: at, geoVerified: false }) as never);
    await mount();
    const member = await screen.findByRole('combobox', { name: /^队员/ });
    await waitFor(() => expect(member).toBeEnabled());
    fireEvent.change(member, { target: { value: 'eligible' } });
    const submit = screen.getByRole('button', { name: '提交代签' });
    expect(submit).toBeDisabled();
    const notice = '当前未获取到定位，将以工作人员代签方式记录';
  fireEvent.click(await screen.findByText(/^单人代签/));
    expect(screen.getByText(notice)).toBeVisible();
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '  已现场核对本人  ' } });
    fireEvent.click(submit);
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(new RegExp(notice))).toBeVisible();
    expect(proxy).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: '确认代签' }));
    await waitFor(() => expect(proxy).toHaveBeenCalledOnce());
    expect(proxy.mock.calls[0]).toStrictEqual(['activity-one', 'session-one', {
      actionCode: allowedAction, participationIdentityId: 'eligible', reason: '已现场核对本人',
      eventKey: expect.any(String),
    }]);
  });

  it('能取得定位时，单人代签仍带上实际坐标', async () => {
    const position = { longitude: 114.1, latitude: 22.5, accuracy: 12 };
    vi.spyOn(hooks, 'useGeolocation').mockReturnValue({
      state: 'ready', position, error: null, request: vi.fn(),
    });
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [{ ...eligible, locationRequired: true }], total: 1, page: 1, pageSize: 50 }),
    );
    const proxy = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch')
      .mockResolvedValue(response({ eventTypeCode: 'check_in', occurredAt: at, geoVerified: true }) as never);
    await mount();
    const member = await screen.findByRole('combobox', { name: /^队员/ });
    await waitFor(() => expect(member).toBeEnabled());
    fireEvent.change(member, { target: { value: 'eligible' } });
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '现场确认' } });
    expect(screen.queryByText(/当前未获取到定位/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '提交代签' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认代签' }));
    await waitFor(() => expect(proxy).toHaveBeenCalledWith('activity-one', 'session-one',
      expect.objectContaining({ location: position })));
  });

  it('整场次名单中已知岗位要求定位时，获取定位前不能提交', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [{ ...eligible, locationRequired: true }], total: 1, page: 1, pageSize: 50 }),
    );
    const bulk = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob');
    await mount();
    const all = await screen.findByRole('radio', { name: '整场次' });
    await waitFor(() => expect(all).toBeEnabled());
    fireEvent.click(all);
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '批量核对' } });
    expect(screen.getByRole('button', { name: '为整场次批量签到' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '获取定位' })).toBeInTheDocument();
    expect(bulk).not.toHaveBeenCalled();
  });

  it('整场次未加载完整名单时可主动提供定位，并随批量请求发送', async () => {
    let position: { longitude: number; latitude: number; accuracy: number } | null = null;
    vi.spyOn(hooks, 'useGeolocation').mockImplementation(() => ({
      state: position ? 'ready' : 'idle', position, error: null,
      request: () => { position = { longitude: 114.1, latitude: 22.5, accuracy: 20 }; },
    }));
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 51, page: 1, pageSize: 50 }),
    );
    const bulk = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob')
      .mockRejectedValue(new ApiError({ code: -1, status: 0, message: '网络中断', method: 'POST' }));
    await mount();
    const all = await screen.findByRole('radio', { name: '整场次' });
    await waitFor(() => expect(all).toBeEnabled());
    fireEvent.click(all);
    expect(screen.getByText(/部分岗位可能要求定位/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '获取定位' }));
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '批量核对' } });
    fireEvent.click(screen.getByRole('button', { name: '为整场次批量签到' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认发起' }));
    await waitFor(() => expect(bulk).toHaveBeenCalledWith('activity-one', 'session-one', expect.objectContaining({
      location: { longitude: 114.1, latitude: 22.5, accuracy: 20 },
    })));
  });

  it('可确认未提交的代签业务拒绝解除锁定并允许修正', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    const path = '/api/app/v1/my/managed-activities/activity-one/onsite/sessions/session-one/proxy-punch';
    const proxy = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch')
      .mockRejectedValue(new ApiError({ code: 22090, status: 400, message: '需要定位', method: 'POST', path, data: { code: 22090 } }));
    await mount();
    const member = await screen.findByRole('combobox', { name: /^队员/ });
    await waitFor(() => expect(member).toBeEnabled());
    fireEvent.change(member, { target: { value: 'eligible' } });
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '核对身份' } });
    fireEvent.click(screen.getByRole('button', { name: '提交代签' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认代签' }));
    await waitFor(() => expect(proxy).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByRole('button', { name: '提交代签' })).toBeEnabled());
    expect(Object.keys(localStorage).filter((key) => key.startsWith('srvf.onsite.pending.v1.'))).toHaveLength(0);
  });

  it('批量提交后切换场次，成功回执仍可释放旧场次锁', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    let finish!: (value: unknown) => void;
    const bulk = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob')
      .mockImplementation(() => new Promise((resolve) => { finish = resolve; }) as never);
    await mount();
    const checkbox = await screen.findByRole('checkbox');
    await waitFor(() => expect(checkbox).toBeEnabled());
    fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '批量核对' } });
    fireEvent.click(screen.getByRole('button', { name: '为所选 1 人批量签到' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认发起' }));
    await waitFor(() => expect(bulk).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-two' } });
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-one' } });
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    await act(async () => finish(response({ jobId: 'test-job' })));
    await waitFor(() => expect(screen.queryByText(/没有收到操作结果/)).not.toBeInTheDocument());
    expect(bulk).toHaveBeenCalledOnce();
  });
  it.each(['success', 'unknown'] as const)('切换场次后原请求 %s 仍正确处理，回切无需重复发送', async (outcome) => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    let finish!: (value: unknown) => void;
    let fail!: (error: unknown) => void;
    const proxy = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch')
      .mockImplementation(() => new Promise((resolve, reject) => { finish = resolve; fail = reject; }) as never);
    await mount();
    const member = await screen.findByRole('combobox', { name: /^队员/ });
    await waitFor(() => expect(member).toBeEnabled());
    fireEvent.change(member, { target: { value: 'eligible' } });
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '核对身份' } });
    fireEvent.click(screen.getByRole('button', { name: '提交代签' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认代签' }));
    await waitFor(() => expect(proxy).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-two' } });
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-one' } });
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    await act(async () => {
      if (outcome === 'success') finish(response({ occurredAt: at, eventTypeCode: 'check_in' }));
      else fail(new ApiError({ code: -1, status: 0, message: '网络中断', method: 'POST' }));
    });
    if (outcome === 'success') {
      await waitFor(() => expect(screen.queryByText(/没有收到操作结果/)).not.toBeInTheDocument());
      expect(Object.keys(localStorage).filter((key) => key.startsWith('srvf.onsite.pending.v1.'))).toHaveLength(0);
    } else {
      expect(screen.getByText(/没有收到操作结果/)).toBeInTheDocument();
      expect(Object.keys(localStorage).filter((key) => key.startsWith('srvf.onsite.pending.v1.'))).toHaveLength(1);
    }
    expect(proxy).toHaveBeenCalledOnce();
  });

  it('预留操作期间切场次，旧页面不再发送请求并释放预留', async () => {
    let resume!: () => void;
    let calls = 0;
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
      request: (_name: string, _options: unknown, callback: () => unknown) => {
        calls += 1;
        if (calls > 1) return Promise.resolve(callback());
        return new Promise((resolve) => { resume = () => resolve(callback()); });
      },
    } });
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    const proxy = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch');
    await mount();
    const member = await screen.findByRole('combobox', { name: /^队员/ });
    await waitFor(() => expect(member).toBeEnabled());
    fireEvent.change(member, { target: { value: 'eligible' } });
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '核对身份' } });
    fireEvent.click(screen.getByRole('button', { name: '提交代签' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认代签' }));
    await waitFor(() => expect(calls).toBe(1));
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-two' } });
    await act(async () => resume());
    await waitFor(() => expect(calls).toBe(2));
    await waitFor(() => expect(Object.keys(localStorage).filter((key) => key.startsWith('srvf.onsite.pending.v1.'))).toHaveLength(0));
    expect(proxy).not.toHaveBeenCalled();
  });
  it('只允许服务端指定目标，确认前不发写请求，写后刷新并隔离场次空态', async () => {
    let punched = false;
    const roster = vi
      .spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
      .mockImplementation(async (_activityId, sessionId) => {
        const items =
          sessionId === 'session-two'
            ? []
            : [
                punched ? { ...eligible, state: 'present' as const, allowedAction: null } : eligible,
                ineligible,
              ];
        return response({ items, total: items.length, page: 1, pageSize: 50 });
      });
    const proxy = vi
      .spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch')
      .mockImplementation(async () => {
        punched = true;
        return response({ occurredAt: at, eventTypeCode: 'check_in' }) as never;
      });
    await mount();
    const member = await screen.findByRole('combobox', { name: /^队员/ });
    await waitFor(() => expect(member).toBeEnabled());
    expect(within(member).queryByText('测试成员乙', { exact: false })).not.toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.change(member, { target: { value: 'eligible' } });
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '合成身份核对' } });
    fireEvent.click(screen.getByRole('button', { name: '提交代签' }));
    expect(proxy).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认代签' }));
    await waitFor(() =>
      expect(proxy).toHaveBeenCalledWith(
        'activity-one',
        'session-one',
        expect.objectContaining({
          participationIdentityId: 'eligible',
          actionCode: 'check_in',
          eventKey: expect.any(String),
        }),
      ),
    );
    await waitFor(() => expect(screen.queryByRole('checkbox')).not.toBeInTheDocument());
    await waitFor(() => expect(Object.keys(localStorage).filter((key) => key.startsWith('srvf.onsite.pending.v1.'))).toHaveLength(0));
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-two' } });
    expect(await screen.findByText('本场次没有考勤名单')).toBeInTheDocument();
    expect(roster).toHaveBeenLastCalledWith('activity-one', 'session-two', { page: 1, pageSize: 50 });
  });

  it('后续页故障不回退到整场次写入，并可重试', async () => {
    let failed = true;
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockImplementation(
      async (_activityId, _sessionId, query) => {
        const page = query?.page ?? 1;
        if (page === 2 && failed) throw new ApiError({ code: -1, status: 0, message: "网络中断" });
        return response({ items: [page === 1 ? eligible : ineligible], total: 51, page, pageSize: 50 });
      },
    );
    const bulk = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob');
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '加载更多' }));
    await screen.findByText("更多队员加载失败");
    expect(screen.getAllByText("测试成员甲", { exact: false }).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /为所选.*批量签到/ })).toBeDisabled();
    expect(bulk).not.toHaveBeenCalled();
    failed = false;
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect((await screen.findAllByText('测试成员乙')).length).toBeGreaterThan(0);
  });

  it('批量确认只提交已选且服务端允许的身份，HTTP 错误后保持锁定', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible, ineligible], total: 2, page: 1, pageSize: 50 }),
    );
    const bulk = vi
      .spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob')
      .mockRejectedValue(new ApiError({ code: 40000, status: 400, message: '合成业务失败', method: 'POST' }));
    await mount();
    const checkbox = await screen.findByRole('checkbox');
    await waitFor(() => expect(checkbox).toBeEnabled());
    fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '合成批量核对' } });
    const submit = screen.getByRole('button', { name: '为所选 1 人批量签到' });
    const confirm = () => {
      fireEvent.click(submit);
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认发起' }));
    };
    expect(bulk).not.toHaveBeenCalled();
    confirm();
    await waitFor(() => expect(bulk).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(submit).toBeDisabled());
    expect(bulk.mock.calls[0]).toEqual([
      'activity-one',
      'session-one',
      {
        actionCode: 'check_in',
        reason: '合成批量核对',
        participationIdentityIds: ['eligible'],
        operationKey: expect.any(String),
      },
    ]);
    expect(bulk).toHaveBeenCalledTimes(1);
    expect(Object.keys(localStorage).filter((key) => key.startsWith('srvf.onsite.pending.v1.'))).toHaveLength(1);
  });

  it('保留真实环境整场次批量，明确确认并使用原有 selection 契约', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    const bulk = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob')
      .mockRejectedValue(new ApiError({ code: 40000, status: 400, message: '合成业务失败', method: 'POST' }));
    await mount();
    const all = await screen.findByRole('radio', { name: '整场次' });
    await waitFor(() => expect(all).toBeEnabled());
    fireEvent.click(all);
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '合成整场次核对' } });
    fireEvent.click(screen.getByRole('button', { name: '为整场次批量签到' }));
    expect(bulk).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认发起' }));
    await waitFor(() => expect(bulk).toHaveBeenCalledWith('activity-one', 'session-one', expect.objectContaining({
      actionCode: 'check_in', reason: '合成整场次核对', selection: { mode: 'session-all' }, operationKey: expect.any(String),
    })));
    expect(bulk.mock.calls[0][2]).not.toHaveProperty('participationIdentityIds');
  });

  it('写入结果未知后，即使表单改变也不能再次发起或生成新操作键', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    const bulk = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob')
      .mockRejectedValue(new ApiError({ code: -1, status: 0, message: '网络中断', method: 'POST' }));
    await mount();
    const checkbox = await screen.findByRole('checkbox');
    await waitFor(() => expect(checkbox).toBeEnabled());
    fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '合成批量核对' } });
    fireEvent.click(screen.getByRole('button', { name: '为所选 1 人批量签到' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认发起' }));
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '变更后的原因' } });
    expect(screen.getByRole('button', { name: '为所选 1 人批量签到' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-two' } });
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-one' } });
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    expect(bulk).toHaveBeenCalledOnce();
  });

  it('代签结果未知后，定位更新也不能发起另一笔代签', async () => {
    let position = { longitude: 114.1, latitude: 22.5, accuracy: 20 };
    vi.spyOn(hooks, 'useGeolocation').mockImplementation(() => ({
      state: 'ready', position, error: null, request: vi.fn(),
    }));
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [{ ...eligible, locationRequired: true }], total: 1, page: 1, pageSize: 50 }),
    );
    const proxy = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch')
      .mockRejectedValue(new ApiError({ code: -1, status: 0, message: '网络中断', method: 'POST' }));
    await mount();
    const member = await screen.findByRole('combobox', { name: /^队员/ });
    await waitFor(() => expect(member).toBeEnabled());
    fireEvent.change(member, { target: { value: 'eligible' } });
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '合成身份核对' } });
    fireEvent.click(screen.getByRole('button', { name: '提交代签' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认代签' }));
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    position = { longitude: 114.2, latitude: 22.6, accuracy: 15 };
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '核对后位置更新' } });
    expect(screen.getByRole('button', { name: '提交代签' })).toBeDisabled();
    expect(proxy).toHaveBeenCalledOnce();
  });

  it('未知结果在刷新后仍被锁定，换账号隔离且不保存表单、成员或坐标明文', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    const bulk = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob')
      .mockRejectedValue(new ApiError({ code: -1, status: 0, message: '网络中断', method: 'POST' }));
    await mount();
    const checkbox = await screen.findByRole('checkbox');
    await waitFor(() => expect(checkbox).toBeEnabled());
    fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '隐私测试原因' } });
    fireEvent.click(screen.getByRole('button', { name: '为所选 1 人批量签到' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认发起' }));
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    const guardKey = Object.keys(localStorage).find((key) => key.startsWith('srvf.onsite.pending.v1.'));
    expect(guardKey).toBeDefined();
    const stored = localStorage.getItem(guardKey!)!;
    expect(guardKey + stored).not.toMatch(/operator-one|session-one|activity-one|eligible|隐私测试原因/);
    expect(JSON.parse(stored)).toEqual(expect.objectContaining({ operationKey: expect.any(String), payloadDigest: expect.stringMatching(/^[0-9a-f]{64}$/) }));
    cleanup();
    await mount();
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
    await waitFor(() => expect(screen.queryByText(/没有收到操作结果/)).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('checkbox')).toBeEnabled());
    act(() => useSession.setState({ me: { userId: 'operator-one' } as never }));
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    expect(bulk).toHaveBeenCalledOnce();
  });
});

it('单人代签按本场身份带出岗位，刷新后岗位改变不能沿用旧确认', async () => {
  const north = { ...ineligible, positionName: '北门', allowedAction: 'check_out' as const };
  const south = { ...north, participationIdentityId: 'south', positionName: '南门' };
  const read = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockResolvedValue(response({ items: [north, south], total: 2, page: 1, pageSize: 50 }));
  const proxy = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch').mockRejectedValue(new Error('offline'));
  const client = await mount();
  fireEvent.click(await screen.findByText('单人代签'));
  const select = await screen.findByRole('combobox', { name: /^队员/ });
  expect(select.querySelector('option[value="south"]')).toHaveTextContent('测试成员乙 · 南门');
  fireEvent.change(select, { target: { value: 'south' } });
  fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '现场核实' } });
  fireEvent.click(screen.getByRole('button', { name: '提交代签' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('测试成员乙 · 南门');
  read.mockResolvedValue(response({ items: [{ ...south, positionName: '西门' }, north], total: 2, page: 1, pageSize: 50 }));
  await act(async () => { await client.refetchQueries({ type: 'active' }); });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(select).toHaveValue('');
  expect(proxy).not.toHaveBeenCalled();
});

it.each(['北门', null])('同名岗位 %s 不足以区分时阻止代签，其他队员可选', async (positionName) => {
  const north = { ...ineligible, positionName: '北门', allowedAction: 'check_out' as const };
  const other = { ...north, participationIdentityId: 'other', positionName };
  vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockResolvedValue(response({ items: [north, other, eligible], total: 3, page: 1, pageSize: 50 }));
  await mount();
  fireEvent.click(await screen.findByText('单人代签'));
  const select = await screen.findByRole('combobox', { name: /^队员/ });
  expect(select.querySelector('option[value="other"]')).toBeDisabled();
  expect(select.querySelector('option[value="ineligible"]')).toBeDisabled();
  expect(select.querySelector('option[value="eligible"]')).toBeEnabled();
  fireEvent.change(select, { target: { value: 'other' } });
  fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '现场核实' } });
  expect(screen.getByRole('button', { name: '提交代签' })).toBeDisabled();
});
