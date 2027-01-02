import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import ActivityDetailPage from '@/features/activities/ActivityDetailPage';
import { fmtDateTime } from '@/lib/format';
import { DEMO_PASSWORD } from '@/mock/demo';
import { resetDb } from '@/mock/engine';

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  client.clear();
});

async function show(user: string, record?: string, closed = false) {
  const db = resetDb();
  const activity = db.activities.find((item) => item.id === 'act-02')!;
  activity.title = '2026 深圳马拉松赛事保障｜起点集结区与终点补给区志愿服务及分场轮值安排';
  activity.registrationNotes = '请核对岗位和保险单。\n\n' + '起点和终点集合地点不同。'.repeat(30);
  if (closed) activity.registrationDeadline = new Date(Date.now() - 60_000).toISOString();
  if (record) db.registrations.find((row) => row.id === record)!.memberId = 'm-02';
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword(user, DEMO_PASSWORD);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[{
        pathname: '/activities/act-02',
        state: { activityListReturnTo: '/notifications/test-42' },
      }]}>
        <Routes>
          <Route path="/activities/:activityId" element={<ActivityDetailPage />} />
          <Route path="/notifications/test-42" element={<p>原通知</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText(activity.title);
}

function beforeNotes(element: HTMLElement) {
  expect(element.compareDocumentPosition(screen.getByText(/请核对岗位和保险单/)) &
    Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}

function afterNotes(element: HTMLElement) {
  expect(screen.getByText(/请核对岗位和保险单/).compareDocumentPosition(element) &
    Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}

it('资格不符先说明原因，保留两场同名岗位与通知返回', async () => {
  await show('zhoumo');
  beforeNotes(await screen.findByText('仅限正式队员参加'));
  expect(screen.queryByRole('link', { name: '报名' })).toBeNull();
  expect(screen.getAllByText('保障队员')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  expect(await screen.findByText('原通知')).toBeVisible();
});

it.each([['r-02-101', '待审核'], ['r-02-201', '候补中']])('%s 先看本人记录，截止仍可查', async (id, status) => {
  await show('linhai', id, true);
  const link = await screen.findByRole('link', { name: '查看报名' });
  expect(link).toHaveAttribute('href', '/my/registrations/' + id);
  beforeNotes(screen.getByText(status));
  beforeNotes(link);
  beforeNotes(screen.getByText('报名已截止。'));
  expect(screen.queryByRole('link', { name: '修改报名' })).toBeNull();
});

it('已通过的负责人保留管理和本人考勤两条路径', async () => {
  await show('chenlan');
  beforeNotes(await screen.findByRole('link', { name: '扫码考勤' }));
  beforeNotes(screen.getByText('已通过'));
  expect(await screen.findByRole('link', { name: /管理本活动/ })).toHaveAttribute(
    'href', '/manage/activities/act-02?from=detail',
  );
});

it('开放申请时报名操作固定吸底，保险条件仍在长文前', async () => {
  await show('linhai');
  expect(screen.getByText('福田区救援保障队')).toBeVisible();
  const link = await screen.findByRole('link', { name: '报名' });
  const action = screen.getByRole('region', { name: '报名操作' });
  expect(link).toHaveAttribute('href', '/activities/act-02/register');
  expect(action).toContainElement(link);
  expect(action).toHaveTextContent('剩余名额 34 人');
  expect(action).toHaveTextContent('距截止');
  afterNotes(link);
  beforeNotes(await screen.findByText(/保险已覆盖活动日期|需要覆盖活动日期的有效保险/));
  expect(screen.queryByText('尚未报名，提交后可查看结果')).toBeNull();
  expect(screen.queryByText(/先到先得|提交后需审核/)).toBeNull();
});

it('报名中可改候补意向，提前看到场次、岗位和必传材料', async () => {
  await show('linhai', 'r-02-201');
  const link = await screen.findByRole('link', { name: '修改报名' });
  const action = screen.getByRole('region', { name: '报名操作' });
  expect(action).toContainElement(link);
  expect(action).toHaveTextContent('本人报名 候补中');
  afterNotes(link);
  beforeNotes(screen.getByText('2 场 · 7 个岗位'));
  beforeNotes(screen.getByText('报名需上传保险单照片'));
});

it.each([
  ['internal', 'zhoumo'],
  ['department', 'chenlan'],
  ['department', 'zhoumo'],
  ['invitation', 'linhai'],
] as const)('%s %s 详情只设置通用标题，切换活动和离开后不留独立分享入口', async (scope, user) => {
  const db = resetDb();
  const activity = db.activities.find((item) => item.id === (scope === 'invitation' ? 'act-03' : 'act-02'))!;
  activity.visibilityCode = scope;
  if (scope === 'department' && user === 'zhoumo') activity.organizationId = 'org-volunteer';
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword(user, DEMO_PASSWORD);
  const original = document.title;
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/activities/' + activity.id]}>
        <Routes>
          <Route path="/activities/:activityId" element={<ActivityDetailPage />} />
          <Route path="/activities" element={<p>活动列表</p>} />
        </Routes>
        {scope === 'department' && <Link to="/activities/act-03">切换至无权活动</Link>}
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText(activity.title);
  await waitFor(() => expect(document.title).toBe('活动详情 · SRVF 队员端'));
  expect(screen.queryByRole('button', { name: /分享|复制|海报/ })).toBeNull();
  expect(screen.queryByRole('link', { name: /分享|复制|海报/ })).toBeNull();
  expect(screen.queryByLabelText('活动链接')).toBeNull();
  expect(screen.queryByText(/长按下方链接|活动分享码/)).toBeNull();
  if (scope === 'invitation') {
    expect(screen.getByRole('button', { name: '接受邀请' })).toBeVisible();
    expect(screen.getByText('接受后还需填写报名信息并提交。')).toBeVisible();
    expect(screen.queryByRole('link', { name: '报名' })).toBeNull();
    view.unmount();
  } else if (scope === 'department') {
    fireEvent.click(screen.getByRole('link', { name: '切换至无权活动' }));
    if (user === 'chenlan') {
      // 陈岚有本人记录 r-03-002，公开详情不可读仍可查自己的报名。
      await screen.findByText('活动已结束或已下线，详情不再展示。');
      expect(screen.getByRole('link', { name: '查看报名' })).toHaveAttribute('href', '/my/registrations/r-03-002');
    } else {
      await screen.findByText('活动不存在或已下线');
      expect(screen.queryByRole('link', { name: '查看报名' })).toBeNull();
      expect(screen.queryByText('山地救援技术交流（邀请制）')).toBeNull();
    }
    expect(screen.queryByRole('button', { name: '接受邀请' })).toBeNull();
    expect(screen.queryByText(activity.title)).toBeNull();
  } else {
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByText('活动列表');
  }
  expect(document.title).toBe(original);
});

it.each([true, false])('指定岗位接邀按必填表单 %s 区分继续填写和直接提交', async (needsForm) => {
  const db = resetDb();
  const activity = db.activities.find((item) => item.id === 'act-03')!;
  // 原活动有两项必填。无表单的独立合成场景才可直接接邀。
  if (!needsForm) delete db.registrationForms[activity.id];
  activity.registrationNotes = '请携带学习材料。'.repeat(40) + '最后请核对集合地点。';
  const invitation = db.invitations.find((item) => item.invitationId === 'inv-03-01')!;
  invitation.scope = 'position';
  invitation.sessionId = 's-03a';
  invitation.positionId = 'pos-03a-member';
  db.positions.find((item) => item.id === invitation.positionId)!.equipmentNotes = '个人防护手套';
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('linhai', DEMO_PASSWORD);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/activities/act-03']}>
        <Routes>
          <Route path="/activities/:activityId" element={<ActivityDetailPage />} />
          <Route path="/activities/:activityId/register" element={<p>填写受邀报名表</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const accept = await screen.findByRole('button', { name: '接受邀请' });
  expect(accept).toBeEnabled();
  if (needsForm) {
    expect(screen.getByText('接受后还需填写报名信息并提交。')).toBeVisible();
    fireEvent.click(accept);
    expect(await screen.findByText('填写受邀报名表')).toBeVisible();
    expect(client.getMutationCache().getAll()).toHaveLength(0);
    return;
  }
  const notes = screen.getByText(activity.registrationNotes);
  for (const summary of ['技术研讨 · 参会队员', '邀请有效期到 ' + fmtDateTime(invitation.expiresAt) + '。', '接受后立即提交，请查看报名结果。']) {
    expect(screen.getByText(summary).compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  expect(accept.compareDocumentPosition(screen.getByText('主讲')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  for (const text of [activity.registrationNotes, '装备：个人防护手套', '技术研讨 · 参会队员', '接受后立即提交，请查看报名结果。']) {
    const condition = screen.getByText(text);
    expect(condition).toBeVisible();
    expect(condition.compareDocumentPosition(accept) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  expect(client.getMutationCache().getAll()).toHaveLength(0);
});

it('多份邀请分别说明对象，未指定岗位不预选，谢绝确认可退出', async () => {
  const db = resetDb();
  const original = db.invitations.find((item) => item.invitationId === 'inv-03-01')!;
  db.invitations.push({
    ...original, invitationId: 'second', scope: 'position', sessionId: 's-03a', positionId: 'pos-03a-member',
    expiresAt: new Date(Date.parse(original.expiresAt) - 3600000).toISOString(),
  });
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('linhai', DEMO_PASSWORD);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/activities/act-03']}>
        <Routes>
          <Route path="/activities/:activityId" element={<ActivityDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText('你有 2 份待处理的邀请');
  expect(screen.getByText('你被邀请参加这个活动。')).toBeVisible();
  expect(screen.getAllByText('技术研讨 · 参会队员')).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: '接受邀请' })).toHaveLength(2);
  fireEvent.click(screen.getAllByRole('button', { name: '谢绝' })[1]);
  fireEvent.click(await screen.findByRole('button', { name: '保留邀请' }));
  expect(client.getMutationCache().getAll()).toHaveLength(0);
});

async function directFixture(multiple = false, expiresAt?: string, deadline?: string) {
  const db = resetDb();
  delete db.registrationForms['act-03'];
  const invitation = db.invitations.find((row) => row.invitationId === 'inv-03-01')!;
  Object.assign(invitation, { scope: 'position', sessionId: 's-03a', positionId: 'pos-03a-member' });
  if (expiresAt) invitation.expiresAt = expiresAt;
  if (deadline) db.activities.find((row) => row.id === 'act-03')!.registrationDeadline = deadline;
  if (multiple) db.invitations.push({ ...invitation, invitationId: 'second' });
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('linhai', DEMO_PASSWORD);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/activities/act-03']}>
        <Link to="/activities/act-02">换到另一活动</Link>
        <Link to="/activities/act-03">重新打开原链接</Link>
        <Routes>
          <Route path="/activities/:activityId" element={<ActivityDetailPage />} />
          <Route path="/my/registrations/:id" element={<p>接邀回执</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const buttons = (name: string) => screen.queryAllByRole('button', { name });
  await waitFor(() => expect(buttons('接受邀请')).toHaveLength(multiple ? 2 : 1));
  return { invitation, buttons, db };
}

function holdResponse() {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  return { waiting, release };
}

it.each([false, true])('直邀未返回时不能谢绝或切换邀请，多份 %s', async (multiple) => {
  const { invitation, buttons } = await directFixture(multiple);
  const gate = holdResponse();
  const send = api.app.AppMyActivityInvitationsControllerAccept;
  const accept = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerAccept')
    .mockImplementationOnce(async (...args) => { await gate.waiting; return send(...args); });
  const decline = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerDecline');
  fireEvent.click(buttons('接受邀请')[0]);
  await waitFor(() => expect(accept).toHaveBeenCalledOnce());
  const opposite = buttons('谢绝')[multiple ? 1 : 0];
  const enabled = !opposite.hasAttribute('disabled');
  fireEvent.click(opposite);
  const confirm = buttons('谢绝邀请')[0];
  if (confirm) fireEvent.click(confirm);
  await act(async () => { await Promise.resolve(); });
  gate.release();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect({ enabled, confirm: !!confirm, sent: decline.mock.calls.length, first: invitation.status })
    .toEqual({ enabled: false, confirm: false, sent: 0, first: 'accepted' });
  expect(await screen.findByText('接邀回执')).toBeVisible();
});

it('谢绝确认前后都不能从背后接受，取消确认才可继续', async () => {
  const { buttons, invitation } = await directFixture();
  const gate = holdResponse();
  const send = api.app.AppMyActivityInvitationsControllerDecline;
  const decline = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerDecline')
    .mockImplementationOnce(async (...args) => { await gate.waiting; return send(...args); });
  const accept = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerAccept');
  const behind = buttons('接受邀请')[0];
  fireEvent.click(buttons('谢绝')[0]);
  fireEvent.click(buttons('保留邀请')[0]);
  expect(behind).toBeEnabled();
  fireEvent.click(buttons('谢绝')[0]);
  fireEvent.click(behind);
  fireEvent.click(buttons('谢绝邀请')[0]);
  await waitFor(() => expect(decline).toHaveBeenCalledOnce());
  fireEvent.click(behind);
  gate.release();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(accept).not.toHaveBeenCalled();
  expect(invitation.status).toBe('declined');
});

it.each(['接受', '谢绝'])('%s断网结果未知时不能改办相反动作', async (decision) => {
  const { buttons } = await directFixture(true);
  const lost = new ApiError({ status: 0, code: -1, method: 'POST', message: '网络中断' });
  const accept = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerAccept').mockRejectedValueOnce(lost);
  const decline = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerDecline').mockRejectedValueOnce(lost);
  if (decision === '接受') fireEvent.click(buttons('接受邀请')[0]);
  else {
    fireEvent.click(buttons('谢绝')[0]);
    fireEvent.click(buttons('谢绝邀请')[0]);
  }
  await waitFor(() => expect(client.getMutationCache().getAll()[0]?.state.status).toBe('error'));
  expect(await screen.findByText(/结果尚未确认/)).toBeVisible();
  expect(screen.queryByText(/已谢绝邀请|邀请已过期/)).toBeNull();
  for (const button of [...buttons('接受邀请'), ...buttons('谢绝')]) expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '核对最新状态' }));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(buttons('接受邀请')).toHaveLength(2);
  expect(buttons('谢绝')).toHaveLength(2);
  expect(accept.mock.calls.length + decline.mock.calls.length).toBe(1);
});

it('同一决定重试沿用原键，换邀请或改为谢绝换键', async () => {
  const { buttons } = await directFixture(true);
  const rejected = new ApiError({ status: 409, code: 21003, method: 'POST', message: '未能办理' });
  const accept = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerAccept').mockRejectedValue(rejected);
  const decline = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerDecline').mockRejectedValue(rejected);
  for (const index of [0, 0, 1]) {
    fireEvent.click(buttons('接受邀请')[index]);
    await waitFor(() => expect(buttons('接受邀请')[index]).toBeEnabled());
  }
  fireEvent.click(buttons('谢绝')[1]);
  fireEvent.click(buttons('谢绝邀请')[0]);
  await waitFor(() => expect(decline).toHaveBeenCalledOnce());
  const keys = accept.mock.calls.map(([, body]) => body.operationKey);
  expect(keys).toHaveLength(3);
  expect(keys[0]).toBe(keys[1]);
  expect(keys[2]).not.toBe(keys[1]);
  expect(decline.mock.calls[0][1].operationKey).not.toBe(keys[2]);
});

it.each(['换活动', '换身份'])('接受已生效后%s，迟回不能把当前页面带回旧报名', async (change) => {
  const { buttons, invitation } = await directFixture();
  const gate = holdResponse();
  const send = api.app.AppMyActivityInvitationsControllerAccept;
  vi.spyOn(api.app, 'AppMyActivityInvitationsControllerAccept').mockImplementationOnce(async (...args) => {
    const receipt = await send(...args);
    await gate.waiting;
    return receipt;
  });
  fireEvent.click(buttons('接受邀请')[0]);
  await waitFor(() => expect(invitation.status).toBe('accepted'));
  if (change === '换活动') {
    fireEvent.click(screen.getByText('换到另一活动'));
    await screen.findByText('2026 深圳马拉松赛事保障');
  } else {
    const before = useSession.getState().me?.memberId;
    await act(async () => { await useSession.getState().loginWithPassword('zhoumo', DEMO_PASSWORD); });
    expect(useSession.getState().me?.memberId).not.toBe(before);
  }
  gate.release();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(screen.queryByText('接邀回执')).toBeNull();
  if (change === '换活动') expect(screen.getByText('2026 深圳马拉松赛事保障')).toBeVisible();
});

const expiryClock = new Date('2026-12-29T10:30:00+08:00');
const expiryTime = expiryClock.getTime() + 60_000;

it.each(['接受', '谢绝'])('%s在点击时恰好过期，立即收起私有内容，刷新只读且焦点可继续', async (action) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(expiryClock);
    const { invitation, buttons } = await directFixture(false, new Date(expiryTime).toISOString());
    const identity = useSession.getState().me?.memberId;
    const read = vi.spyOn(api.app, 'AppActivitiesControllerFindOne');
    const accept = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerAccept');
    const decline = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerDecline');
    vi.setSystemTime(expiryTime - 1);
    if (action === '谢绝') fireEvent.click(buttons('谢绝')[0]);
    const button = buttons(action === '接受' ? '接受邀请' : '谢绝邀请')[0];
    expect(button).toBeEnabled();
    vi.setSystemTime(expiryTime);
    fireEvent.click(button);
    const notice = screen.getByText('邀请已过期，本次操作未提交。');
    expect(notice).toHaveFocus();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('山地救援技术交流（邀请制）')).toBeNull();
    expect(screen.queryByText(/队部三楼训练室/)).toBeNull();
    await screen.findByRole('link', { name: '回到活动列表' });
    expect(screen.queryByText('活动不存在或已下线')).toBeNull();
    expect(screen.queryByText('已谢绝邀请')).toBeNull();
    expect(notice).toHaveFocus();
    expect(screen.getByRole('link', { name: '回到活动列表' })).toHaveAttribute('href', '/activities');
    expect(buttons('接受邀请')).toHaveLength(0);
    expect(buttons('谢绝')).toHaveLength(0);
    expect(read).toHaveBeenCalledWith('act-03');
    expect(useSession.getState().me?.memberId).toBe(identity);
    expect(invitation.status).toBe('pending');
    expect(accept).not.toHaveBeenCalled();
    expect(decline).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('重新打开原链接'));
    await screen.findByText('活动不存在或已下线');
    expect(screen.queryByText('邀请已过期，本次操作未提交。')).toBeNull();
    expect(screen.queryByText(/山地救援技术交流|队部三楼训练室/)).toBeNull();
    expect(client.getMutationCache().getAll()).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['接受', '谢绝'])('到期前一毫秒%s仍有效，仅办理原邀请一次', async (action) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(expiryClock);
    const { invitation, buttons } = await directFixture(false, new Date(expiryTime).toISOString());
    if (action === '谢绝') fireEvent.click(buttons('谢绝')[0]);
    vi.setSystemTime(expiryTime - 1);
    fireEvent.click(buttons(action === '接受' ? '接受邀请' : '谢绝邀请')[0]);
    if (action === '接受') await screen.findByText('接邀回执');
    else {
      const receipt = await screen.findByText('已谢绝邀请');
      await screen.findByRole('link', { name: '回到活动列表' });
      expect(receipt).toHaveFocus();
      expect(screen.queryByText(/活动不存在或已下线|活动可能已取消|队部三楼训练室/)).toBeNull();
      fireEvent.click(screen.getByText('重新打开原链接'));
      await screen.findByText('活动不存在或已下线');
      expect(screen.queryByText('已谢绝邀请')).toBeNull();
    }
    expect(invitation.status).toBe(action === '接受' ? 'accepted' : 'declined');
    expect(client.getMutationCache().getAll()).toHaveLength(1);
    expect(screen.queryByText('邀请已过期，本次操作未提交。')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('邀请过期重读仍保留当前账号已有的本人报名', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(expiryClock);
    const db = resetDb();
    const original = db.invitations.find((row) => row.invitationId === 'inv-03-01')!;
    db.invitations.push({
      ...original, invitationId: 'test-extra', memberId: 'm-01', expiresAt: new Date(expiryTime).toISOString(),
    });
    useSettings.setState({ source: 'mock', mockLatency: 0 });
    await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/activities/act-03']}>
          <Routes>
            <Route path="/activities/:activityId" element={<ActivityDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByRole('link', { name: '查看报名' });
    fireEvent.click(screen.getByRole('button', { name: '谢绝' }));
    vi.setSystemTime(expiryTime);
    fireEvent.click(screen.getByRole('button', { name: '谢绝邀请' }));
    expect(await screen.findByRole('link', { name: '查看报名' })).toHaveAttribute('href', '/my/registrations/r-03-002');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: '接受邀请' })).toBeNull();
    expect(client.getMutationCache().getAll()).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it('到期只读刷新迟回，不覆盖下一活动或把焦点拉回', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const gate = holdResponse();
  try {
    vi.setSystemTime(expiryClock);
    const { buttons } = await directFixture(false, new Date(expiryTime).toISOString());
    const read = api.app.AppActivitiesControllerFindOne;
    const detail = vi.spyOn(api.app, 'AppActivitiesControllerFindOne').mockImplementationOnce(async (id) => {
      await gate.waiting;
      return read(id);
    });
    vi.setSystemTime(expiryTime);
    fireEvent.click(buttons('接受邀请')[0]);
    await waitFor(() => expect(detail).toHaveBeenCalledWith('act-03'));
    expect(screen.queryByText('山地救援技术交流（邀请制）')).toBeNull();
    fireEvent.click(screen.getByText('换到另一活动'));
    const title = await screen.findByText('2026 深圳马拉松赛事保障');
    const focus = document.activeElement;
    await act(async () => {
      gate.release();
      await Promise.allSettled([detail.mock.results[0].value]);
    });
    expect(title).toBeVisible();
    expect(document.activeElement).toBe(focus);
    expect(screen.queryByText('邀请已过期，本次操作未提交。')).toBeNull();
    expect(client.getMutationCache().getAll()).toHaveLength(0);
  } finally {
    gate.release();
    vi.useRealTimers();
  }
});

it('谢绝只清除原邀请活动的列表卡片，保留筛选中的其他行和本人记录', async () => {
  const { buttons } = await directFixture();
  const directory = ['activities', 'directory', { q: '山地救援' }];
  const mine = ['activities', 'mine', 'all'];
  const pages = { pages: [{ items: [{ id: 'act-03' }, { id: 'act-14' }] }], pageParams: [1] };
  client.setQueryData(directory, pages);
  client.setQueryData(mine, pages);
  fireEvent.click(buttons('谢绝')[0]);
  fireEvent.click(buttons('谢绝邀请')[0]);
  await screen.findByRole('link', { name: '回到活动列表' });
  expect(screen.getAllByText('已谢绝邀请')).toHaveLength(1);
  expect(client.getQueryData(directory)).toEqual({ pages: [{ items: [{ id: 'act-14' }] }], pageParams: [1] });
  expect(client.getQueryData(mine)).toEqual(pages);
  await act(async () => { await useSession.getState().loginWithPassword('zhoumo', DEMO_PASSWORD); });
  expect(screen.queryByText(/已谢绝邀请|邀请已过期/)).toBeNull();
});

it.each(['invitationId', 'memberId', 'activityId', 'status'] as const)('谢绝回执 %s 不符时不得显示成功或到期', async (field) => {
  const { buttons } = await directFixture();
  const decline = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerDecline').mockResolvedValueOnce({
    code: 0, message: 'ok',
    data: {
      invitationId: 'inv-03-01', activityId: 'act-03', memberId: 'm-02', status: 'declined',
      scope: 'position', expiresAt: new Date(expiryTime).toISOString(), createdAt: expiryClock.toISOString(),
      [field]: field === 'status' ? 'pending' : 'other',
    },
  });
  fireEvent.click(buttons('谢绝')[0]);
  fireEvent.click(buttons('谢绝邀请')[0]);
  await screen.findByText(/邀请处理结果尚未确认/);
  expect(decline).toHaveBeenCalledOnce();
  expect(screen.queryByText(/已谢绝邀请|邀请已过期/)).toBeNull();
  expect(buttons('接受邀请')[0]).toBeDisabled();
  expect(buttons('谢绝')[0]).toBeDisabled();
});

it('邀请仍有效，点接受刚过报名截止，立即说明原因并保留谢绝', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(expiryClock);
    const { buttons } = await directFixture(false, new Date(expiryTime + 60_000).toISOString(), new Date(expiryTime).toISOString());
    vi.setSystemTime(expiryTime + 1);
    fireEvent.click(buttons('接受邀请')[0]);
    expect(screen.getByText('报名已截止。')).toHaveFocus();
    expect(screen.queryByText(/邀请已过期/)).toBeNull();
    expect(buttons('接受邀请')[0]).toBeDisabled();
    expect(buttons('谢绝')[0]).toBeEnabled();
    fireEvent.click(buttons('谢绝')[0]);
    fireEvent.click(buttons('保留邀请')[0]);
    expect(client.getMutationCache().getAll()).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it('接受未知后核对才可谢绝另一份，后一次拒绝或断网均保留首笔', async () => {
  const { buttons } = await directFixture(true);
  const lost = new ApiError({ status: 0, code: -1, method: 'POST', message: '网络中断' });
  const accept = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerAccept').mockRejectedValueOnce(lost);
  const decline = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerDecline')
    .mockRejectedValueOnce(new ApiError({ status: 409, code: 21003, method: 'POST', message: '未能办理' }))
    .mockRejectedValueOnce(lost);
  fireEvent.click(buttons('接受邀请')[0]);
  await screen.findByText(/邀请处理结果尚未确认/);
  fireEvent.click(buttons('核对最新状态')[0]);
  await waitFor(() => expect(buttons('谢绝')[1]).toBeEnabled());
  for (const count of [1, 2]) {
    expect(buttons('谢绝')[0]).toBeDisabled();
    expect(buttons('接受邀请')[1]).toBeDisabled();
    fireEvent.click(buttons('谢绝')[1]);
    fireEvent.click(buttons('谢绝邀请')[0]);
    await waitFor(() => expect(decline).toHaveBeenCalledTimes(count));
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(screen.getByText(/邀请处理结果尚未确认/)).toBeVisible();
    expect(decline.mock.calls[count - 1][0]).toBe('second');
  }
  fireEvent.click(screen.getByText('换到另一活动'));
  await waitFor(() => expect(screen.queryByText(/邀请处理结果尚未确认/)).toBeNull());
  fireEvent.click(screen.getByText('重新打开原链接'));
  await screen.findByText(/邀请处理结果尚未确认/);
  fireEvent.click(buttons('核对最新状态')[0]);
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(buttons('谢绝')).toHaveLength(2);
  for (const button of [...buttons('接受邀请'), ...buttons('谢绝')]) expect(button).toBeDisabled();
  expect(accept).toHaveBeenCalledOnce();
  expect(decline).toHaveBeenCalledTimes(2);
});

async function openFormInvitation() {
  const db = resetDb();
  const activity = db.activities.find((item) => item.id === 'act-03')!;
  activity.registrationDeadline = new Date(expiryTime).toISOString();
  const invitation = db.invitations.find((row) => row.invitationId === 'inv-03-01')!;
  invitation.expiresAt = new Date(expiryTime + 60_000).toISOString();
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('linhai', DEMO_PASSWORD);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/activities/act-03']}>
        <Routes>
          <Route path="/activities/:activityId" element={<ActivityDetailPage />} />
          <Route path="/activities/:activityId/register" element={<p>填写受邀报名表</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText('接受后还需填写报名信息并提交。');
  return screen.getByRole('button', { name: '接受邀请' });
}

it.each([0, 1])('有表单的邀请在报名截止后 %i 毫秒点击，区分进表与截止并可谢绝', async (delta) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(expiryClock);
    const accept = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerAccept');
    const decline = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerDecline');
    const button = await openFormInvitation();
    expect(button).toBeEnabled();
    vi.setSystemTime(expiryTime + delta);
    fireEvent.click(button);
    if (!delta) {
      expect(await screen.findByText('填写受邀报名表')).toBeVisible();
      expect(decline).not.toHaveBeenCalled();
    } else {
      expect(screen.getByText('报名已截止。')).toHaveFocus();
      expect(button).toBeDisabled();
      expect(screen.queryByText(/填写受邀报名表|邀请已过期/)).toBeNull();
      expect(decline).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '谢绝' }));
      fireEvent.click(screen.getByRole('button', { name: '谢绝邀请' }));
      expect(await screen.findByText('已谢绝邀请')).toBeVisible();
      expect(decline).toHaveBeenCalledOnce();
      expect(decline.mock.calls[0][0]).toBe('inv-03-01');
    }
    expect(accept).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('管理权限慢回时不插入空灰条，保留邀请后仍能进表', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const gate = holdResponse();
  try {
    vi.setSystemTime(expiryClock);
    const read = api.app.AppManagedActivitiesControllerDetail;
    const management = vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail')
      .mockImplementationOnce(async (...args) => { await gate.waiting; return read(...args); });
    const accept = await openFormInvitation();
    await waitFor(() => expect(management).toHaveBeenCalled());
    expect(document.querySelector('[aria-hidden="true"].h-10.animate-pulse')).toBeNull();
    expect(screen.queryByRole('link', { name: /管理本活动/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '谢绝' }));
    fireEvent.click(screen.getByRole('button', { name: '保留邀请' }));
    gate.release();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(document.querySelector('[aria-hidden="true"].h-10.animate-pulse')).toBeNull();
    expect(screen.queryByRole('link', { name: /管理本活动/ })).toBeNull();
    expect(screen.getByRole('button', { name: '接受邀请' })).toBe(accept);
    fireEvent.click(accept);
    expect(await screen.findByText('填写受邀报名表')).toBeVisible();
    expect(client.getMutationCache().getAll()).toHaveLength(0);
  } finally {
    gate.release();
    vi.useRealTimers();
  }
});

it.each(['主讲', '参会队员'])('两邀中谢绝第二份%s，首份结果待核，回执不串对象', async (secondRole) => {
  const { invitation, buttons, db } = await directFixture(true);
  const second = db.invitations.find((item) => item.invitationId === 'second')!;
  if (secondRole === '主讲') second.positionId = 'pos-03a-instructor';
  const activity = db.activities.find((item) => item.id === 'act-03')!;
  activity.registrationNotes = '请逐项核对个人防护要求。'.repeat(20);
  const refresh = () => client.invalidateQueries({ queryKey: ['activities', 'detail', activity.id] });
  await act(refresh);
  await screen.findByText(activity.registrationNotes);
  const decline = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerDecline')
    .mockRejectedValueOnce(new ApiError({ status: 0, code: -1, method: 'POST', message: '网络中断' }));
  const accept = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerAccept');
  fireEvent.click(buttons('谢绝')[0]);
  fireEvent.click(buttons('谢绝邀请')[0]);
  await screen.findByText(/邀请处理结果尚未确认/);
  fireEvent.click(buttons('核对最新状态')[0]);
  await waitFor(() => expect(buttons('谢绝')[1]).toBeEnabled());
  fireEvent.click(buttons('谢绝')[1]);
  fireEvent.click(buttons('谢绝邀请')[0]);
  await screen.findByText('已谢绝邀请');
  await waitFor(() => expect(buttons('谢绝')).toHaveLength(1));
  expect(invitation.status).toBe('pending');
  expect(second.status).toBe('declined');
  const receipt = screen.getByText('已谢绝邀请').closest('[role="status"]');
  expect(receipt).toHaveTextContent(`第 2 份邀请 · 技术研讨 · ${secondRole}`);
  expect(receipt).not.toHaveTextContent('第 1 份邀请');
  expect(screen.getByText(/邀请处理结果尚未确认/)).toBeVisible();
  expect(screen.getByText('技术研讨 · 参会队员').closest('p')).toHaveTextContent('第 1 份邀请 · 技术研讨 · 参会队员');
  expect(screen.queryByText(/接受后立即提交|接受后还需填写/)).toBeNull();
  const verify = screen.getByRole('button', { name: '核对最新状态' });
  expect(verify.compareDocumentPosition(screen.getByText(activity.registrationNotes)) &
    Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(buttons('接受邀请')[0]).toBeDisabled();
  expect(buttons('谢绝')[0]).toBeDisabled();
  expect(document.body).not.toHaveTextContent(/inv-03-01|second|pos-03a-/);
  // 同一身份重读只剩第一份，不能从谢绝时的快照复述已不可见的目标。
  db.invitations = db.invitations.filter((item) => item !== second);
  fireEvent.click(verify);
  await waitFor(() => expect(screen.getByText('已谢绝邀请').closest('[role="status"]'))
    .toHaveTextContent(/^已谢绝邀请第 2 份邀请$/));
  expect(await screen.findByRole('button', { name: '谢绝' })).toBeDisabled();
  expect(accept).not.toHaveBeenCalled();
  expect(decline.mock.calls.map(([id]) => id)).toEqual([invitation.invitationId, second.invitationId]);
  await act(async () => { await useSession.getState().loginWithPassword('zhoumo', DEMO_PASSWORD); });
  expect(screen.queryByText(/已谢绝邀请|第 [12] 份邀请|邀请处理结果尚未确认/)).toBeNull();
});

it('两份同名邀请核对前点明待核对象，不在长说明后才告知', async () => {
  const { buttons, db } = await directFixture(true);
  const activity = db.activities.find((item) => item.id === 'act-03')!;
  activity.registrationNotes = '请先核对集合地点。'.repeat(30);
  vi.spyOn(api.app, 'AppMyActivityInvitationsControllerAccept')
    .mockRejectedValueOnce(new ApiError({ status: 0, code: -1, method: 'POST', message: '网络中断' }));
  fireEvent.click(buttons('接受邀请')[1]);
  await screen.findByText(/邀请处理结果尚未确认/);
  const notes = await screen.findByText(activity.registrationNotes);
  const verify = screen.getByRole('button', { name: '核对最新状态' });
  expect(verify.compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(verify.parentElement).toHaveFocus();
  expect(verify.parentElement).toHaveTextContent('第 2 份邀请 · 技术研讨 · 参会队员');
  expect(verify.parentElement).not.toHaveTextContent('第 1 份邀请');
  expect(screen.queryByText(/接受后立即提交|接受后还需填写/)).toBeNull();
  for (const button of [...buttons('接受邀请'), ...buttons('谢绝')]) expect(button).toBeDisabled();
  expect(client.getMutationCache().getAll()).toHaveLength(1);
});

async function unknownFirstInvitation(reverse: boolean) {
  const { buttons, db, invitation } = await directFixture(true);
  const other = db.invitations.find((item) => item.invitationId === 'second')!;
  const declineFor = (id: string) => {
    const label = id === invitation.invitationId ? '第 1 份邀请' : '第 2 份邀请';
    return buttons('谢绝').find((button) => button.parentElement?.parentElement?.textContent?.includes(label))!;
  };
  const read = api.app.AppActivitiesControllerFindOne;
  const orders: string[][] = [];
  vi.spyOn(api.app, 'AppActivitiesControllerFindOne').mockImplementation(async (id) => {
    const reply = await read(id);
    const myInvitations = [...reply.data.myInvitations];
    if (reverse && orders.length % 2 === 0) myInvitations.reverse();
    orders.push(myInvitations.map((item) => item.invitationId));
    return { ...reply, data: { ...reply.data, myInvitations } };
  });
  const accept = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerAccept');
  const decline = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerDecline').mockResolvedValueOnce({
    code: 0, message: 'ok',
    data: {
      invitationId: 'wrong', activityId: invitation.activityId, memberId: invitation.memberId, status: 'declined',
      scope: invitation.scope, expiresAt: invitation.expiresAt, createdAt: invitation.createdAt,
    },
  });
  fireEvent.click(declineFor(invitation.invitationId));
  fireEvent.click(screen.getByRole('button', { name: '谢绝邀请' }));
  await screen.findByText(/邀请处理结果尚未确认/);
  await waitFor(() => {
    expect(orders).toHaveLength(1);
    expect(client.isFetching()).toBe(0);
  });
  const verify = () => screen.getByRole('button', { name: '核对最新状态' });
  expect(verify().parentElement).toHaveTextContent('第 1 份邀请');
  expect(declineFor(other.invitationId)).toBeDisabled();
  return { invitation, other, db, buttons, accept, decline, declineFor, verify, orders };
}

it.each([false, true])('同名同期限邀请连续反序 %s，核对只允许谢绝另一份', async (reverse) => {
  const { invitation, other, buttons, accept, decline, declineFor, verify, orders } = await unknownFirstInvitation(reverse);
  const first = invitation.invitationId;
  const second = other.invitationId;
  const initialFocus = document.activeElement === verify().parentElement;
  const verifyButton = verify();
  for (const count of [2, 3]) {
    fireEvent.click(verify());
    await waitFor(() => {
      expect(orders).toHaveLength(count);
      expect(client.isFetching()).toBe(0);
      expect(declineFor(second)).toBeEnabled();
    });
    expect(verify()).toBe(verifyButton);
    expect(verify().parentElement).toHaveTextContent('第 1 份邀请');
    expect(declineFor(first)).toBeDisabled();
    for (const button of buttons('接受邀请')) expect(button).toBeDisabled();
    expect(decline.mock.calls.map(([id]) => id)).toEqual([first]);
  }
  expect(initialFocus).toBe(true);
  const flipped = reverse ? [second, first] : [first, second];
  expect(orders).toEqual([flipped, [first, second], flipped]);
  fireEvent.click(declineFor(second));
  expect(screen.getByRole('dialog')).toHaveTextContent('第 2 份邀请');
  fireEvent.click(screen.getByRole('button', { name: '谢绝邀请' }));
  await waitFor(() => expect(screen.getByText('已谢绝邀请').closest('[role="status"]')).toHaveTextContent('第 2 份邀请'));
  expect(decline.mock.calls.map(([id]) => id)).toEqual([first, second]);
  expect(accept).not.toHaveBeenCalled();
  expect(invitation.status).toBe('pending');
  expect(other.status).toBe('declined');
  expect(screen.getByRole('button', { name: '谢绝' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '接受邀请' })).toBeDisabled();
});

it('待办增减、有效期或报名截止变化后，另一份邀请须重新核对', async () => {
  const { invitation, other, buttons, db, decline, declineFor, verify } = await unknownFirstInvitation(false);
  const activity = db.activities.find((item) => item.id === 'act-03')!;
  const extra = { ...other, invitationId: 'third' };
  const changeAfterCheck = async (change: () => void) => {
    fireEvent.click(verify());
    await waitFor(() => expect(declineFor(other.invitationId)).toBeEnabled());
    change();
    await act(() => client.invalidateQueries({ queryKey: ['activities', 'detail', activity.id] }));
    await screen.findByText('核对后可以谢绝其他邀请。');
    for (const button of [...buttons('接受邀请'), ...buttons('谢绝')]) expect(button).toBeDisabled();
  };
  await changeAfterCheck(() => { db.invitations.push(extra); });
  await changeAfterCheck(() => { extra.status = 'revoked'; });
  await changeAfterCheck(() => { other.positionId = 'pos-03a-instructor'; });
  await changeAfterCheck(() => { other.expiresAt = new Date(Date.parse(other.expiresAt) - 60_000).toISOString(); });
  await changeAfterCheck(() => { activity.registrationDeadline = new Date(Date.now() + 60_000).toISOString(); });
  expect(decline.mock.calls.map(([id]) => id)).toEqual([invitation.invitationId]);
});
