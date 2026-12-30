import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, type EffectiveComparisonDto, type EffectiveTargetDto } from '@/api/client';
import { authBridge } from '@/api/auth-bridge';
import { ApiError } from '@/api/errors';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import { EffectiveConfirmation } from '@/features/manage/EffectiveConfirmation';
import { EffectiveAction } from '@/features/manage/EffectiveAction';
import { resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';
import { toast } from '@/ui';

const id = 'act-training';
const title = '周末绳索训练（整场）';
const overview = {
  startAt: '2027-01-03T01:00:00.000Z', endAt: '2027-01-03T09:00:00.000Z',
  capacity: 10, location: '演练基地训练场', locationSupplement: '北门集合',
  locationLongitude: '114.123', locationLatitude: '22.567',
};
const session = {
  sessionId: 'am', name: title, startAt: overview.startAt, endAt: overview.endAt, capacity: 10,
  locationText: overview.location, locationSupplement: overview.locationSupplement,
  longitude: overview.locationLongitude, latitude: overview.locationLatitude,
};
const target: EffectiveTargetDto = {
  activityId: id, title, statusCode: 'published', overview, sessions: [session],
  organizationId: 'training', organizationName: '培训部', visibilityCode: 'department',
  registrationModeCode: 'open_apply', isOnline: false, isPublicRegistration: true, requiresInsurance: false,
};
const latest = (capacity: number | null): EffectiveTargetDto => ({
  ...target, overview: { ...overview, capacity }, sessions: [{ ...session, capacity }],
});
const preview: EffectiveComparisonDto = {
  ...latest(12), before: target.sessions, previousOverview: overview, recipientCount: 0, snapshotHash: 'snapshot',
};
const ok = <T,>(data: T) => ({ code: 0, message: '', data });
const receipt = ok({ activityId: id, receiptId: 'receipt' });
const lost = new ApiError({ status: 0, code: -1, method: 'POST', message: 'network' });
const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));
const pressEsc = () => fireEvent.keyDown(document.activeElement ?? window, { key: 'Escape' });
const capacity = () => screen.getByLabelText(/名额（留空不限）/);
const edit = (value = '12') => fireEvent.change(capacity(), { target: { value } });
const check = () => click('核对变更');
const submit = () => click('确认立即生效');
const review = async () => {
  edit();
  check();
  return screen.findByRole('dialog', { name: '核对变更' });
};

beforeEach(async () => {
  resetDb();
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function open() {
  const get = vi.spyOn(api.app, 'AppManagedActivitiesControllerGetEffectiveTarget')
    .mockResolvedValueOnce(ok({ items: [target] })).mockResolvedValue(ok({ items: [latest(12)] }));
  const read = vi.spyOn(api.app, 'AppManagedActivitiesControllerPreviewEffective').mockResolvedValue(ok(preview));
  const write = vi.spyOn(api.app, 'AppManagedActivitiesControllerConfirmEffective').mockResolvedValue(receipt);
  const request = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreateChangeReview');
  const success = vi.spyOn(toast, 'success');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const view = render(<QueryClientProvider client={client}><EffectiveAction id={id} /></QueryClientProvider>);
  const trigger = await screen.findByRole('button', { name: '调整时间、地点或名额' });
  trigger.focus();
  fireEvent.click(trigger);
  return { get, read, write, request, success, trigger, ...view };
}

it('核对整场与唯一场次只显示一次名额，焦点读到对象和变化，Esc 先返回修改', async () => {
  const { read, write, request, trigger } = await open();
  const panel = await review();
  expect(within(panel).getByText('整场和唯一场次')).toBeVisible();
  expect(panel.textContent?.match(/12 人/g)).toHaveLength(1);
  expect(panel).toHaveTextContent('只调整名额，不发送时间或地点变更通知');
  expect(panel).not.toHaveTextContent('通知 0 名');
  const heading = within(panel).getByRole('heading', { name: title });
  expect(heading).toHaveFocus();
  expect(heading).toHaveAccessibleDescription(/名额.*10 人.*12 人/);
  expect(read).toHaveBeenCalledWith(id, {
    intent: 'change_now', activityChange: { capacity: 12 }, change: { sessionId: 'am', capacity: 12 },
  });
  pressEsc();
  expect(capacity()).toHaveValue('12');
  expect(within(screen.getByRole('dialog')).getByRole('heading', { name: title })).toHaveFocus();
  check();
  await screen.findByRole('button', { name: '确认立即生效' });
  click('返回修改');
  expect(capacity()).toHaveValue('12');
  pressEsc();
  expect(screen.getByRole('button', { name: '放弃修改' })).not.toHaveFocus();
  pressEsc();
  expect(capacity()).toHaveValue('12');
  pressEsc();
  click('放弃修改');
  expect(trigger).toHaveFocus();
  expect(write).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it('零变更不发预览，不预设名额，不写入', async () => {
  const { write, read } = await open();
  check();
  expect(await screen.findByText('安排没有变化')).toBeVisible();
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it('确认一次后重读最新安排，直接展示核准的名额，无跨页浮条', async () => {
  const { get, read, write, success, request } = await open();
  await review();
  const confirm = button('确认立即生效');
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  const result = await screen.findByRole('status');
  await waitFor(() => expect(result).toHaveTextContent(/安排已生效.*整场和唯一场次.*12 人/));
  expect(result).toHaveFocus();
  expect(get).toHaveBeenCalledTimes(2);
  expect(write).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledWith(id, {
    ...read.mock.calls[0][1], expectedSnapshotHash: preview.snapshotHash, confirmation: true, operationKey: expect.any(String),
  });
  expect(success).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it('已收到回执，重读却已由别人再次调整，明确展示最新安排', async () => {
  const { get, write } = await open();
  get.mockResolvedValue(ok({ items: [latest(null)] }));
  await review();
  submit();
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/安排已有变化.*名额.*不限/));
  expect(document.body).not.toHaveTextContent('12 人');
  expect(document.body).not.toHaveTextContent('安排已生效');
  expect(write).toHaveBeenCalledTimes(1);
});

it('丢回执后先只读核对，安排相符时不补发，不把当前安排归功于上次操作', async () => {
  const { get, write } = await open();
  write.mockRejectedValueOnce(lost);
  await review();
  submit();
  fireEvent.click(await screen.findByRole('button', { name: '核对最新安排' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/当前安排.*12 人/));
  expect(document.body).not.toHaveTextContent('安排已生效');
  expect(get).toHaveBeenCalledTimes(2);
  expect(write).toHaveBeenCalledTimes(1);
});

it('丢回执后读到原安排，只有本人明确重试才提交原请求和原操作号', async () => {
  const { get, write } = await open();
  get.mockResolvedValueOnce(ok({ items: [target] }));
  write.mockRejectedValueOnce(lost);
  await review();
  submit();
  fireEvent.click(await screen.findByRole('button', { name: '核对最新安排' }));
  const retry = await screen.findByRole('button', { name: '用原操作重试' });
  expect(write).toHaveBeenCalledTimes(1);
  expect(retry).not.toHaveFocus();
  fireEvent.click(retry);
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('安排已生效'));
  expect(write).toHaveBeenCalledTimes(2);
  expect(write.mock.calls[1]).toEqual(write.mock.calls[0]);
});

it.each([
  { recipientCount: 2 }, { recipientCount: undefined }, { activityId: 'another' },
  { organizationId: 'other' }, { snapshotHash: '' }, { before: [] },
  { overview: { ...overview, capacity: 15 } }, { sessions: [{ ...session, sessionId: 'other' }] },
])('缺项、异场或核对内容与本次调整矛盾时不出现确认键 %o', async (patch) => {
  const { read, write } = await open();
  read.mockResolvedValue(ok({ ...preview, ...patch } as EffectiveComparisonDto));
  edit();
  check();
  await screen.findByRole('alert');
  expect(screen.queryByRole('button', { name: '确认立即生效' })).toBeNull();
  expect(write).not.toHaveBeenCalled();
});

it('预览中按 Esc 取消读取，保留本人输入，迟到响应不切换成确认页', async () => {
  const { read, write } = await open();
  let finish!: () => void;
  read.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(ok(preview)); }));
  edit();
  check();
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  pressEsc();
  expect(capacity()).toHaveValue('12');
  await act(async () => finish());
  expect(screen.queryByRole('button', { name: '确认立即生效' })).toBeNull();
  expect(write).not.toHaveBeenCalled();
});

it('读回期间保持等待，不能在查询缓存更新前短暂把旧名额读作新结果', async () => {
  const { get } = await open();
  let finish!: () => void;
  get.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(ok({ items: [latest(12)] })); }));
  const spoken: string[] = [];
  const observer = new MutationObserver(() => {
    const feedback = document.querySelector('[role=status]');
    if (feedback?.textContent) spoken.push(feedback.textContent);
  });
  await review();
  submit();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(screen.queryByText('安排已生效')).toBeNull();
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  try {
    await act(async () => finish());
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('12 人'));
    expect(spoken.length).toBeGreaterThan(0);
    expect(spoken.every((value) => value.includes('12 人') && !value.includes('10 人'))).toBe(true);
  } finally {
    observer.disconnect();
  }
});

it.each(['异单', '超时', '异常'] as const)('%s 没有本场回执，读当前安排时不代为重试，不暗示投递结果', async (kind) => {
  const { get, write } = await open();
  if (kind === '异单') write.mockResolvedValueOnce(ok({ activityId: 'other', receiptId: 'wrong' }));
  else if (kind === '超时') write.mockRejectedValueOnce(lost);
  else write.mockRejectedValueOnce(new ApiError({ status: 503, code: 50000, message: '服务暂不可用', method: 'POST' }));
  await review();
  submit();
  await screen.findByRole('button', { name: '核对最新安排' });
  pressEsc();
  expect(screen.queryByRole('dialog')).toBeNull();
  click('查看变更进度');
  expect(screen.queryByRole('button', { name: '用原操作重试' })).toBeNull();
  click('核对最新安排');
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/当前安排.*12 人/));
  expect(write).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledTimes(2);
});

it('已收到回执但第一次读取中断，单独重查，不展示核实前的结果或再次提交', async () => {
  const { get, write } = await open();
  get.mockRejectedValueOnce(new ApiError({ status: 0, code: -1, message: '读取中断', method: 'GET' }));
  await review();
  submit();
  fireEvent.click(await screen.findByRole('button', { name: '核对最新安排' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/安排已生效.*12 人/));
  expect(get).toHaveBeenCalledTimes(3);
  expect(write).toHaveBeenCalledTimes(1);
});

it('只读后仍为原安排，再次退出时下一次必须重读才可重试', async () => {
  const { get, write } = await open();
  get.mockResolvedValueOnce(ok({ items: [target] }));
  write.mockRejectedValueOnce(lost);
  await review();
  submit();
  fireEvent.click(await screen.findByRole('button', { name: '核对最新安排' }));
  await screen.findByRole('button', { name: '用原操作重试' });
  pressEsc();
  click('查看变更进度');
  expect(screen.queryByRole('button', { name: '用原操作重试' })).toBeNull();
  click('核对最新安排');
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/当前安排.*12 人/));
  expect(get).toHaveBeenCalledTimes(3);
  expect(write).toHaveBeenCalledTimes(1);
});

it('切换后台收回确认，回到本场重新核对，切换范围按是否确有输入询问', async () => {
  const { read, write } = await open();
  const select = () => screen.getByLabelText('调整范围');
  fireEvent.change(select(), { target: { value: 'am' } });
  expect(select()).toHaveValue('am');
  fireEvent.change(select(), { target: { value: '' } });
  await review();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  hidden.mockRestore();
  expect(capacity()).toHaveValue('12');
  expect(screen.queryByRole('button', { name: '确认立即生效' })).toBeNull();
  fireEvent.change(select(), { target: { value: 'am' } });
  click('继续编辑');
  expect(select()).toHaveValue('');
  expect(capacity()).toHaveValue('12');
  check();
  await screen.findByRole('button', { name: '确认立即生效' });
  expect(read).toHaveBeenCalledTimes(2);
  expect(write).not.toHaveBeenCalled();
});

it('权限被收回时关闭核对并丢弃确认，不能按旧的回执继续办理', async () => {
  const { write, get } = await open();
  write.mockRejectedValueOnce(new ApiError({ status: 403, code: 40300, message: '无权', method: 'POST' }));
  get.mockResolvedValue(ok({ items: [] }));
  await review();
  submit();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(document.body).not.toHaveTextContent(title);
  expect(document.body).not.toHaveTextContent('12 人');
  expect(document.body).not.toHaveTextContent('安排已生效');
  expect(write).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(screen.getByRole('status')).toHaveTextContent('当前无法调整，请刷新活动核对权限。');
  expect(screen.getByRole('status')).toHaveFocus();
});

it.each(['preview', 'confirm', 'recheck'] as const)('换号时丢弃上个身份迟到的 %s，页面不留标题和结果', async (stage) => {
  const { get, read, write } = await open();
  let finish!: () => void;
  if (stage === 'preview') {
    read.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(ok(preview)); }));
    edit();
    check();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  } else {
    if (stage === 'confirm') write.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(receipt); }));
    else get.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(ok({ items: [latest(12)] })); }));
    await review();
    submit();
    await waitFor(() => expect(stage === 'confirm' ? write : get).toHaveBeenCalledTimes(stage === 'confirm' ? 1 : 2));
  }
  get.mockResolvedValue(ok({ items: [] }));
  const me = useSession.getState().me!;
  act(() => useSession.setState({ me: { ...me, userId: 'account-2', memberId: 'other' } }));
  await act(async () => finish());
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.body).not.toHaveTextContent(title);
  expect(document.body).not.toHaveTextContent('12 人');
  expect(document.body).not.toHaveTextContent('安排已生效');
  expect(write).toHaveBeenCalledTimes(stage === 'preview' ? 0 : 1);
});

it('浏览器将键外的触点吸附到确认键时丢弃该点击，下一次正常键内触摸仍可确认', async () => {
  const { write } = await open();
  await review();
  const confirm = button('确认立即生效');
  vi.spyOn(confirm, 'getBoundingClientRect').mockReturnValue(new DOMRect(118, 536, 226, 44));
  const touch = (clientY: number) => ({ clientX: 184, clientY, identifier: 1 });
  const tap = (from: number, to: number) => {
    fireEvent.touchStart(confirm, { touches: [touch(from)], changedTouches: [touch(from)] });
    fireEvent.touchEnd(confirm, { touches: [], changedTouches: [touch(to)] });
    fireEvent.click(confirm, { detail: 1, clientX: 184, clientY: 579 });
  };
  tap(585, 585);
  tap(531, 537);
  tap(579, 581);
  await act(async () => undefined);
  expect(write).not.toHaveBeenCalled();
  expect(confirm).toBeEnabled();
  tap(537, 537);
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
});

it.each([
  [239, 579], [239, 633], [83, 600], [349, 600],
])('确认键外 (%i, %i) 的吸附事件不能留下可被回车或空格激活的焦点', async (clientX, clientY) => {
  const { write } = await open();
  const dialog = await review();
  const confirm = button('确认立即生效');
  vi.spyOn(confirm, 'getBoundingClientRect').mockReturnValue(new DOMRect(88, 584, 256, 44));
  const point = { clientX, clientY, identifier: 1 };
  // 浏览器会将随后的鼠标事件挪到键内，甚至让原已获焦的确认键保持焦点。
  confirm.focus();
  fireEvent.pointerDown(confirm, { ...point, pointerType: 'touch' });
  fireEvent.touchStart(confirm, { touches: [point], changedTouches: [point] });
  fireEvent.touchEnd(confirm, { touches: [], changedTouches: [point] });
  const snapped = { detail: 1, clientX: 239, clientY: 586 };
  expect(fireEvent.mouseDown(confirm, snapped)).toBe(false);
  fireEvent.click(confirm, snapped);
  expect(dialog).toHaveFocus();
  expect(write).not.toHaveBeenCalled();

  // 新的一次明确键盘选择不受上一手势影响。
  confirm.focus();
  expect(fireEvent.keyDown(confirm, { key: ' ', repeat: true })).toBe(false);
  expect(fireEvent.keyDown(confirm, { key: 'Enter' })).toBe(true);
  fireEvent.click(confirm, { detail: 0 });
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
});

it('输入法确认和按住回车不触发写入，键盘正常单次可确认', async () => {
  const { write } = await open();
  await review();
  const confirm = button('确认立即生效');
  confirm.focus();
  expect(fireEvent.keyDown(confirm, { key: 'Enter', isComposing: true })).toBe(false);
  expect(fireEvent.keyDown(confirm, { key: 'Enter', repeat: true })).toBe(false);
  expect(fireEvent.keyDown(confirm, { key: 'Enter', keyCode: 229 })).toBe(false);
  expect(write).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(confirm, { key: 'Enter' })).toBe(true);
  fireEvent.click(confirm, { detail: 0 });
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
});

it('读回很快时原触点的双击第二下不穿透到详情，新的一次点击照常使用', async () => {
  const { trigger, write } = await open();
  await review();
  const confirm = button('确认立即生效');
  vi.spyOn(confirm, 'getBoundingClientRect').mockReturnValue(new DOMRect(118, 516, 226, 44));
  const spot = { clientX: 231, clientY: 538 };
  fireEvent.click(confirm, { detail: 1, ...spot });
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('安排已生效'));
  fireEvent.mouseDown(trigger, { detail: 2, ...spot });
  fireEvent.click(trigger, { detail: 2, ...spot });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('status')).toHaveFocus();
  expect(write).toHaveBeenCalledTimes(1);
  fireEvent.mouseDown(trigger, { detail: 1, ...spot });
  fireEvent.click(trigger, { detail: 1, ...spot });
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.mouseDown(trigger, { detail: 1, clientX: 91, clientY: 242 });
  fireEvent.click(trigger, { detail: 1, clientX: 91, clientY: 242 });
  expect(capacity()).toHaveValue('12');
});

it('浏览器仅失去窗口焦点而未报告隐藏时，也要收回旧预览并保留输入', async () => {
  const { read, write } = await open();
  edit();
  const press = () => fireEvent.click(button('核对变更'), { detail: 1, clientX: 180, clientY: 606 });
  vi.spyOn(button('核对变更'), 'getBoundingClientRect').mockReturnValue(new DOMRect(16, 584, 328, 44));
  press();
  expect(await screen.findByRole('button', { name: '确认立即生效' })).toBeEnabled();
  fireEvent(window, new Event('blur'));
  expect(capacity()).toHaveValue('12');
  expect(screen.queryByRole('button', { name: '确认立即生效' })).toBeNull();
  press();
  expect(await screen.findByRole('button', { name: '确认立即生效' })).toBeEnabled();
  expect(read).toHaveBeenCalledTimes(2);
  expect(write).not.toHaveBeenCalled();
});

it('离线核对不发送，联网后在原处立即重试只读，仍需明确确认', async () => {
  const { read, write } = await open();
  const network = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  edit();
  const checkButton = button('核对变更');
  const press = () => fireEvent.click(button('核对变更'), { detail: 1, clientX: 180, clientY: 606 });
  vi.spyOn(checkButton, 'getBoundingClientRect').mockReturnValue(new DOMRect(16, 584, 328, 44));
  press();
  expect(screen.getByRole('alert')).toHaveTextContent('网络已断开');
  expect(read).not.toHaveBeenCalled();
  network.mockReturnValue(true);
  fireEvent(window, new Event('online'));
  expect(read).not.toHaveBeenCalled();
  press();
  expect(await screen.findByRole('button', { name: '确认立即生效' })).toBeEnabled();
  expect(read).toHaveBeenCalledTimes(1);
  expect(write).not.toHaveBeenCalled();
});

it('初发成功卸载核对面板后，原确认键的下一击不穿透至添加协办，键盘单击不受影响', () => {
  const confirm = vi.fn();
  const openAssistant = vi.fn();
  const view = render(<EffectiveConfirmation onConfirm={confirm}>确认直接发布</EffectiveConfirmation>);
  const publish = button('确认直接发布');
  vi.spyOn(publish, 'getBoundingClientRect').mockReturnValue(new DOMRect(88, 788, 286, 44));
  const spot = { detail: 1, clientX: 260, clientY: 810 };
  fireEvent.click(publish, spot);
  expect(confirm).toHaveBeenCalledTimes(1);
  view.rerender(<button onClick={openAssistant}>添加协办</button>);
  const follow = button('添加协办');
  expect(fireEvent.mouseDown(follow, spot)).toBe(false);
  fireEvent.click(follow, spot);
  expect(openAssistant).not.toHaveBeenCalled();
  fireEvent.click(follow, { detail: 0 });
  expect(openAssistant).toHaveBeenCalledTimes(1);
});

it.each(['换人', '换页', '滚动', '点击结束'] as const)('%s之后同一坐标的新操作不受上一个面板影响', (cause) => {
  vi.useFakeTimers();
  try {
    const action = vi.fn();
    const next = vi.fn();
    const view = render(<EffectiveConfirmation onConfirm={action}>确认立即生效</EffectiveConfirmation>);
    const confirm = button('确认立即生效');
    vi.spyOn(confirm, 'getBoundingClientRect').mockReturnValue(new DOMRect(118, 516, 226, 44));
    const spot = { detail: 1, clientX: 231, clientY: 538 };
    fireEvent.click(confirm, spot);
    expect(action).toHaveBeenCalledTimes(1);
    view.rerender(<button onClick={next}>后续操作</button>);
    if (cause === '换人') {
      const version = authBridge.getIdentityVersion();
      vi.spyOn(authBridge, 'getIdentityVersion').mockReturnValue(version + 1);
    } else if (cause === '换页') fireEvent(window, new Event('hashchange'));
    else if (cause === '滚动') fireEvent.wheel(document);
    else vi.advanceTimersByTime(500);
    fireEvent.click(button('后续操作'), spot);
    expect(next).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('刷新只为未提交的修改提示离开，未改动、已放弃或已有待查回执时不误称放弃', async () => {
  const { trigger, write } = await open();
  const mayLeave = () => fireEvent(window, new Event('beforeunload', { cancelable: true }));
  expect(mayLeave()).toBe(true);
  edit();
  expect(mayLeave()).toBe(false);
  check();
  await screen.findByRole('button', { name: '确认立即生效' });
  expect(mayLeave()).toBe(false);
  pressEsc();
  expect(capacity()).toHaveValue('12');
  pressEsc();
  click('放弃修改');
  expect(mayLeave()).toBe(true);
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  await review();
  write.mockRejectedValueOnce(lost);
  submit();
  await screen.findByRole('button', { name: '核对最新安排' });
  expect(mayLeave()).toBe(true);
  expect(write).toHaveBeenCalledTimes(1);
});
