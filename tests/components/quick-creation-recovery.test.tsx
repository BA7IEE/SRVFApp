import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { toast } from '@/ui/Toast';
import { api } from '@/api/client';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import CreateActivityPage from '@/features/manage/CreateActivityPage';
import { useManagementReturn } from '@/features/manage/useManagementReturn';
import { getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';

vi.mock('@/features/manage/MapLocationPicker', () => ({
  MapLocationPicker: ({
    onSelect,
  }: {
    onSelect: (point: { address: string; longitude: number; latitude: number }) => void;
  }) => (
    <button
      type="button"
      onClick={() => onSelect({ address: '合成演练场', longitude: 114.21345, latitude: 22.60321 })}
    >
      地图选点
    </button>
  ),
}));

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function login() {
  resetDb();
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
}

function CreatedDraft() {
  const { activityId } = useParams();
  const back = useManagementReturn(activityId ?? '');
  return (
    <>
      <p>进入活动草稿</p>
      {back && <button onClick={back}>返回原列表</button>}
    </>
  );
}

function OriginList() {
  return <p>返回管理活动{useLocation().search}</p>;
}

function mount(fromList = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter
        initialEntries={
          fromList
            ? ['/manage?listStatus=draft', { pathname: '/manage/activities/new', state: { managementListId: 'new' } }]
            : ['/manage/activities/new']
        }
      >
        <Routes>
          <Route path="/manage/activities/new" element={<CreateActivityPage />} />
          <Route path="/manage/activities/:activityId" element={<CreatedDraft />} />
          <Route path="/manage" element={<OriginList />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const title = '周末绳索训练';
const button = (name: string) => screen.getByRole('button', { name });
const field = (name: string) => screen.getByLabelText(name, { exact: false });
const fill = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
async function begin() {
  const view = mount();
  await screen.findByLabelText(/活动标题/);
  await waitFor(() => expect(field('活动类型')).toBeEnabled());
  return view;
}
function partial() {
  fill('活动标题', title);
  fill('承办部门', 'org-training');
  fireEvent.click(button('地图选点'));
  fill('具体集合点', '北门集合');
}
function complete() {
  partial();
  fill('活动类型', 'team_training');
  fill('开始时间', '2030-01-03T09:00');
  fill('结束时间', '2030-01-03T17:00');
}
function network(online: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  act(() => {
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
  });
}
it('未满必填只存当前标签页，重进保留原部门与集合点，另起需确认且可取消', async () => {
  await login();
  const create = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreate');
  const page = await begin();
  partial();
  expect(screen.getByText(/仅本机/)).toBeVisible();
  expect(JSON.stringify(localStorage)).not.toContain(title);
  page.unmount();
  await begin();
  expect(field('活动标题')).toHaveValue(title);
  expect(field('承办部门')).toHaveValue('org-training');
  expect(field('具体集合点')).toHaveValue('北门集合');
  fireEvent.click(button('另起一份'));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '继续填写' }));
  expect(field('活动标题')).toHaveValue(title);
  fireEvent.click(button('另起一份'));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '放弃并新建' }));
  expect(field('活动标题')).toHaveValue('');
  expect(JSON.stringify(sessionStorage)).not.toContain(title);
  expect(create).not.toHaveBeenCalled();
});

it('从管理列表新建时由草稿回到原筛选，保留列表的焦点恢复入口', async () => {
  await login();
  mount(true);
  await screen.findByLabelText(/活动标题/);
  await waitFor(() => expect(field('活动类型')).toBeEnabled());
  complete();
  fireEvent.click(button('创建草稿'));
  await screen.findByText('进入活动草稿');
  fireEvent.click(button('返回原列表'));
  expect(await screen.findByText('返回管理活动?listStatus=draft')).toBeVisible();
});

it('本地预览复述本场、报名与通知，退出不保存、不发布，双击只创建一份本人草稿', async () => {
  await login();
  const create = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreate');
  await begin();
  complete();
  fill('名额', '10');
  fireEvent.click(button('更多设置（选填）'));
  for (const group of ['图文详情', '报名与录取', '可见范围与通知']) fireEvent.click(screen.getByText(group));
  fill('详情正文', '# 演练步骤');
  fill('活动可见范围', 'department');
  fill('报名方式', 'invitation_only');
  fireEvent.click(button('预览活动'));
  const preview = screen.getByRole('dialog', { name: '活动预览' });
  for (const value of [
    title,
    '培训部',
    '队伍训练',
    '北门集合',
    '10 人',
    '仅本部门可见',
    '仅邀请',
    '招募通知',
    '演练步骤',
  ]) {
    expect(preview).toHaveTextContent(value);
  }
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(within(preview).getByRole('button', { name: '返回填写' }));
  expect(field('详情正文')).toHaveValue('# 演练步骤');
  const success = vi.spyOn(toast, 'success');
  const save = button('创建草稿');
  fireEvent.click(save);
  fireEvent.click(save);
  expect(await screen.findByText('进入活动草稿')).toBeVisible();
  expect(success).not.toHaveBeenCalledWith('草稿已创建');
  expect(screen.queryByRole('button', { name: '返回原列表' })).toBeNull();
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0][0]).toMatchObject({
    title,
    capacity: 10,
    organizationId: 'org-training',
    visibilityCode: 'department',
    registrationModeCode: 'invitation_only',
  });
  expect(JSON.stringify(sessionStorage)).not.toContain(title);
});

it('断网不带入暂存，恢复后按本人读取，填写中断网仍保留但不会排队写入', async () => {
  await login();
  const create = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreate');
  const view = await begin();
  complete();
  view.unmount();
  network(false);
  mount();
  expect(screen.queryByDisplayValue(title)).toBeNull();
  expect(screen.getByText(/联网后/)).toBeVisible();
  network(true);
  expect(await screen.findByDisplayValue(title)).toBeVisible();
  network(false);
  expect(field('活动标题')).toHaveValue(title);
  expect(button('创建草稿')).toBeDisabled();
  network(true);
  await waitFor(() => expect(button('创建草稿')).toBeEnabled());
  expect(create).not.toHaveBeenCalled();
});

it('失去承办部门的权限后不回显，恢复权限也不能复活旧输入', async () => {
  await login();
  const view = await begin();
  partial();
  view.unmount();
  const organization = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerOrganizationOptions')
    .mockResolvedValueOnce({
      code: 0,
      message: 'ok',
      data: [{ organizationId: 'org-city', source: 'membership', name: '部门', pathLabel: '部门' }],
    });
  const second = await begin();
  expect(field('活动标题')).toHaveValue('');
  expect(JSON.stringify(sessionStorage)).not.toContain(title);
  organization.mockRestore();
  second.unmount();
  await begin();
  expect(field('活动标题')).toHaveValue('');
});

it('未能写入暂存时明说并保护离开，不谎称保存成功', async () => {
  await login();
  await begin();
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
  fill('活动标题', title);
  expect(screen.getByText(/无法暂存/)).toBeVisible();
  expect(field('活动标题')).toHaveValue(title);
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
});

it('创建回包发起人不符，既不提示成功也不打开异单，只查回执', async () => {
  await login();
  const success = vi.spyOn(toast, 'success');
  const save = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreate').mockResolvedValueOnce({
    data: { activity: { id: 'other', statusCode: 'draft' }, initiator: { id: 'm-02' } },
  } as never);
  const receipt = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerGetDraftCreationReceipt')
    .mockRejectedValue(new ApiError({ code: 20001, status: 404, message: '未找到' }));
  await begin();
  complete();
  fireEvent.click(button('创建草稿'));
  await waitFor(() => expect(receipt).toHaveBeenCalledOnce());
  expect(save).toHaveBeenCalledOnce();
  expect(success).not.toHaveBeenCalled();
  expect(screen.queryByText('进入活动草稿')).toBeNull();
  expect(JSON.stringify(sessionStorage)).not.toContain(title);
});

it('创建已写入但回执中断，核对活动时发现转手，不保留打开或附件入口', async () => {
  await login();
  const real = api.app.AppManagedActivitiesControllerCreate.bind(api.app);
  let id = '';
  const save = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerCreate')
    .mockImplementationOnce(async (body) => {
      const result = await real(body);
      id = result.data.activity.id;
      const item = getDb().activities.find((a) => a.id === id)!;
      item.initiatorMemberId = 'm-02';
      throw new ApiError({ code: -1, status: 0, method: 'POST', message: '中断' });
    });
  const receipt = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerGetDraftCreationReceipt')
    .mockImplementation(async () => ({ code: 0, message: 'ok', data: { activityId: id } }));
  const detail = vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail');
  await begin();
  complete();
  fireEvent.click(button('创建草稿'));
  await waitFor(() => expect(detail).toHaveBeenCalledWith(id));
  await screen.findByText('无法继续这份草稿');
  expect(screen.queryByRole('button', { name: '重新核对' })).toBeNull();
  expect(JSON.stringify(localStorage)).not.toContain('srvfapp:quick-draft-receipt:');
  expect(screen.queryByRole('button', { name: '打开草稿' })).toBeNull();
  expect(screen.queryByText(title)).toBeNull();
  expect(save).toHaveBeenCalledOnce();
  expect(receipt).toHaveBeenCalledOnce();
});

it('跨年时默认结束时间跟随开始平移，手改后刷新仍保留原值，预览与创建都拦倒序', async () => {
  await login();
  const post = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreate');
  const first = await begin();
  partial();
  fill('活动类型', 'team_training');
  fill('开始时间', '2029-12-31T09:00');
  fill('开始时间', '2030-01-03T09:00');
  expect(field('结束时间')).toHaveValue('2030-01-03T17:00');
  fill('结束时间', '2030-01-03T16:00');
  first.unmount();
  await begin();
  fill('开始时间', '2030-01-04T09:00');
  expect(field('结束时间')).toHaveValue('2030-01-03T16:00');
  expect(screen.getByText('结束时间必须晚于开始时间')).toBeVisible();
  fireEvent.click(button('预览活动'));
  await waitFor(() => expect(field('结束时间')).toHaveFocus());
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(button('创建草稿'));
  expect(post).not.toHaveBeenCalled();
  fill('结束时间', '2030-01-04T09:00');
  expect(screen.getByText('结束时间必须晚于开始时间')).toBeVisible();
  fill('开始时间', '2030-01-04T08:30');
  expect(screen.queryByText('结束时间必须晚于开始时间')).toBeNull();
  fireEvent.click(button('预览活动'));
  expect(screen.getByRole('dialog', { name: '活动预览' })).toHaveTextContent('08:30 – 09:00');
  expect(post).not.toHaveBeenCalled();
});

it.each(['转给别人', '已经送审', '上传中转走'] as const)(
  '草稿%s时，不能再绑定新封面，也不能把图片带到下一份',
  async (phase) => {
    await login();
    const media = await import('@/features/manage/activity-media');
    const upload = vi.spyOn(media, 'uploadActivityImage').mockImplementation(async (id) => {
      if (phase === '上传中转走') getDb().activities.find((row) => row.id === id)!.initiatorMemberId = 'm-02';
      return 'sample-attachment';
    });
    const bind = vi.spyOn(api.app, 'AppManagedActivitiesControllerSetCover').mockRejectedValue(deniedCover());
    const original = URL.createObjectURL;
    const revoke = URL.revokeObjectURL;
    URL.createObjectURL = () => 'blob:sample';
    URL.revokeObjectURL = vi.fn();
    try {
      await begin();
      complete();
      fireEvent.change(screen.getByLabelText('选择活动封面'), {
        target: { files: [new File(['pic'], 'synthetic.png', { type: 'image/png' })] },
      });
      expect(JSON.stringify(sessionStorage)).not.toContain('synthetic.png');
      fireEvent.click(button('创建草稿'));
      const save = await screen.findByRole('button', { name: '保存封面' });
      const db = getDb();
      const row = db.activities.find((a) => a.title === title)!;
      if (phase === '转给别人') row.initiatorMemberId = 'm-02';
      if (phase === '已经送审') {
        row.publishReview = structuredClone(db.activities.find((a) => a.id === 'act-08-uav')!.publishReview);
        row.closureStatus = 'publish-review-pending';
      }
      fireEvent.click(save);
      expect(await screen.findByText('无法继续这份草稿')).toBeVisible();
      expect(upload).toHaveBeenCalledTimes(phase === '上传中转走' ? 1 : 0);
      expect(bind).not.toHaveBeenCalled();
      expect(screen.queryByAltText('封面预览')).toBeNull();
      expect(JSON.stringify(sessionStorage)).not.toContain(title);
      expect(URL.revokeObjectURL).toHaveBeenCalled();
      fireEvent.click(button('重新填写'));
      expect(await screen.findByLabelText(/活动标题/)).toHaveValue('');
      expect(screen.queryByAltText('封面预览')).toBeNull();
    } finally {
      cleanup();
      URL.createObjectURL = original;
      URL.revokeObjectURL = revoke;
    }
  },
);

function deniedCover() {
  return new ApiError({ code: 30100, status: 403, message: '无权访问' });
}

it('创建结果已明确失权时丢弃操作号，刷新不再用旧操作号查稿', async () => {
  await login();
  const post = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerCreate')
    .mockRejectedValue(new ApiError({ code: -1, status: 0, method: 'POST', message: '中断' }));
  const receipt = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerGetDraftCreationReceipt')
    .mockRejectedValue(deniedCover());
  const view = await begin();
  complete();
  fireEvent.click(button('创建草稿'));
  await waitFor(() => expect(receipt).toHaveBeenCalledOnce());
  await waitFor(() =>
    expect(
      Object.keys(localStorage).filter((key) => key.startsWith('srvfapp:quick-draft-receipt:')),
    ).toHaveLength(0),
  );
  expect(JSON.stringify(sessionStorage)).not.toContain(title);
  view.unmount();
  await begin();
  expect(field('活动标题')).toHaveValue('');
  expect(receipt).toHaveBeenCalledOnce();
  expect(post).toHaveBeenCalledOnce();
});

const inputSlot = 'srvfapp:quick-activity-input:v1';

it.each(['失效', '未来', '损坏', '换号', '换绑', '无效日期'] as const)(
  '暂存%s不能复活旧表单，也不能触发写入',
  async (mode) => {
    await login();
    const post = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreate');
    const previous = await begin();
    partial();
    previous.unmount();
    const value = JSON.parse(sessionStorage.getItem(inputSlot)!);
    if (mode === '失效') value.updated = Date.now() - 24 * 60 * 60 * 1000;
    if (mode === '未来') value.updated = Date.now() + 60_000;
    if (mode === '换号' || mode === '换绑') {
      const owner = JSON.parse(value.owner);
      owner[mode === '换号' ? 3 : 4] = 'another';
      value.owner = JSON.stringify(owner);
    }
    if (mode === '无效日期') value.input.startAt = '2029-90-33T12:77';
    sessionStorage.setItem(inputSlot, mode === '损坏' ? '{' : JSON.stringify(value));
    await begin();
    expect(field('活动标题')).toHaveValue('');
    expect(sessionStorage.getItem(inputSlot)).toBeNull();
    expect(post).not.toHaveBeenCalled();
  },
);

it('离开填写页后退出账号，原账号也不能带回未保存的表单', async () => {
  await login();
  const view = await begin();
  partial();
  view.unmount();
  expect(sessionStorage.getItem(inputSlot)).toContain(title);
  await useSession.getState().logout();
  expect(sessionStorage.getItem(inputSlot)).toBeNull();
  await login();
  await begin();
  expect(field('活动标题')).toHaveValue('');
});

it('上一标签页仍在创建时不覆盖操作号，也不发送这一份', async () => {
  await login();
  const view = await begin();
  complete();
  const { quickDraftStorageKey } = await import('@/features/manage/quick-draft-recovery');
  const other = quickDraftStorageKey('u-01', 'm-01');
  localStorage.setItem(other, 'another-intent');
  const post = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreate');
  const receipt = vi.spyOn(api.app, 'AppManagedActivitiesControllerGetDraftCreationReceipt');
  fireEvent.click(button('创建草稿'));
  expect(await screen.findByText(/还有一次创建正在核对/)).toBeVisible();
  expect(field('活动标题')).toHaveValue(title);
  expect(localStorage.getItem(other)).toBe('another-intent');
  expect(receipt).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
  view.unmount();
});

it('外页撤销发起权限后，切回窗口不再显示或持久化旧输入', async () => {
  await login();
  await begin();
  complete();
  const saved = useSession.getState().capabilities!;
  const reload = vi.spyOn(useSession.getState(), 'reloadIdentity').mockImplementationOnce(async () => {
    useSession.setState({
      capabilities: { ...saved, activities: { ...saved.activities, canInitiateActivity: false } },
    });
  });
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await waitFor(() => expect(reload).toHaveBeenCalled());
  expect(screen.queryByDisplayValue(title)).toBeNull();
  expect(sessionStorage.getItem(inputSlot)).toBeNull();
  expect(screen.queryByRole('button', { name: '创建草稿' })).toBeNull();
});

it('报名条件和考勤收起仍可辨认，受邀可见会明确停止队员申请，预览和建稿一致', async () => {
  await login();
  const post = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreate');
  await begin();
  complete();
  fireEvent.click(button('更多设置（选填）'));
  for (const group of ['报名与录取', '报名条件', '可见范围与通知', '考勤'])
    fireEvent.click(screen.getByText(group, { selector: 'summary span' }));
  expect(field('报名方式')).toHaveValue('open_apply');
  expect(screen.queryByRole('option', { name: '公开报名' })).toBeNull();
  fill('活动可见范围', 'invitation');
  expect(field('报名方式')).toHaveValue('invitation_only');
  fireEvent.click(screen.getByRole('switch', { name: /要求有效保险/ }));
  fireEvent.click(button('仅正式队员'));
  fireEvent.click(screen.getByRole('switch', { name: /要求定位签到/ }));
  fill('默认允许距离', '300');
  fill('报名截止', '2030-01-02T10:00');
  fireEvent.click(button('更多设置（选填）'));
  for (const label of [
    '仅受邀人可见',
    '仅邀请',
    '要求有效保险',
    '仅正式队员',
    '300 米内',
    '报名截止',
    '发布后不发招募通知',
  ]) {
    expect(screen.getByRole('region', { name: '报名设置' })).toHaveTextContent(label);
  }
  fireEvent.click(button('预览活动'));
  const dialog = screen.getByRole('dialog', { name: '活动预览' });
  for (const label of [
    '仅受邀人可见',
    '仅邀请',
    '要求有效保险',
    '仅正式队员',
    '300 米内',
    '报名截止',
    '发布后不发招募通知',
  ]) {
    expect(dialog).toHaveTextContent(label);
  }
  fireEvent.click(within(dialog).getByRole('button', { name: '返回填写' }));
  fireEvent.click(button('创建草稿'));
  await screen.findByText('进入活动草稿');
  expect(post).toHaveBeenCalledOnce();
  expect(post.mock.calls[0][0]).toMatchObject({
    visibilityCode: 'invitation',
    registrationModeCode: 'invitation_only',
    isPublicRegistration: false,
    defaultCheckInRadiusMeters: 300,
    requiresInsurance: true,
  });
});

it.each(['失去资格', '换绑'])('已确认%s后不能留下上一身份的待查操作号', async (reason) => {
  await login();
  const { quickDraftStorageKey } = await import('@/features/manage/quick-draft-recovery');
  const before = useSession.getState();
  const key = quickDraftStorageKey(before.me!.userId, String(before.me!.memberId));
  localStorage.setItem(key, 'earlier-command');
  if (reason === '失去资格') {
    const saved = before.capabilities!;
    useSession.setState({
      capabilities: { ...saved, activities: { ...saved.activities, canInitiateActivity: false } },
    });
  } else {
    useSession.setState({ me: { ...before.me!, memberId: 'm-02' } });
  }
  expect(localStorage.getItem(key)).toBeNull();
});

it('选择过的草稿照片通过可见按钮操作，不让键盘先落在隐藏的文件框上', async () => {
  await login();
  await begin();
  const group = screen.getByText('封面与相册');
  fireEvent.click(group);
  for (const label of ['选择活动封面', '选择相册图片']) {
    expect(screen.getByLabelText(label).tabIndex).toBe(-1);
  }
  expect(button('选择封面')).toBeEnabled();
  expect(button('选择相册图片')).toBeEnabled();
});

it('专业创建仅受邀时不开放申请，切回普通创建仍保留限制', async () => {
  await login();
  await begin();
  complete();
  fireEvent.click(screen.getByText('更多创建方式'));
  fireEvent.click(screen.getByRole('radio', { name: '专业创建' }));
  fireEvent.click(button('下一步'));
  fireEvent.click(button('下一步'));
  fill('活动可见范围', 'invitation');
  expect(field('报名方式')).toHaveValue('invitation_only');
  expect(field('报名方式').querySelector('option[value="open_apply"]')).toBeDisabled();
  fill('报名方式', 'paused');
  fill('活动可见范围', 'internal');
  fill('活动可见范围', 'invitation');
  expect(field('报名方式')).toHaveValue('paused');
  fireEvent.click(screen.getByText(/更多创建方式/));
  fireEvent.click(screen.getByRole('radio', { name: '快速创建' }));
  fireEvent.click(button('更多设置（选填）'));
  expect(field('报名方式')).toHaveValue('paused');
  expect(field('活动可见范围')).toHaveValue('invitation');
});

for (const mode of ['快速创建', '专业创建'] as const) {
  it.each([
    ['12:00:30.1', '04:00:30.100'],
    ['12:00:30.12', '04:00:30.120'],
    ['12:00:30.001', '04:00:30.001'],
    ['12:00:30.099', '04:00:30.099'],
    ['12:00:30', '04:00:30.000'],
    ['17:00:00.12', '09:00:00.120'],
    ['', ''],
  ])(mode + '的报名截止在校验、预览和建稿时一致 %s', async (local, utc) => {
    await login();
    const pro = mode === '专业创建';
    const save = vi.spyOn(api.app, pro ? 'AppManagedActivityCreationControllerProfessional' : 'AppManagedActivitiesControllerCreate');
    await begin();
    complete();
    fill('结束时间', '2030-01-03T17:00:00.12');
    if (pro) {
      fireEvent.click(screen.getByText('更多创建方式'));
      fireEvent.click(screen.getByRole('radio', { name: mode }));
      fireEvent.click(button('下一步'));
    } else {
      fireEvent.click(button('更多设置（选填）'));
      fireEvent.click(screen.getByText('报名与录取'));
    }
    const issue = '报名截止时间不能晚于活动结束时间';
    fill('报名截止', '2030-01-03T17:01');
    fireEvent.click(button(pro ? '下一步' : '创建草稿'));
    expect(screen.getAllByText(issue).length).toBeGreaterThan(0);
    fill('报名截止', '2030-01-03T17:00:00.121');
    fireEvent.click(button(pro ? '下一步' : '创建草稿'));
    expect(screen.getAllByText(issue).length).toBeGreaterThan(0);
    expect(save).not.toHaveBeenCalled();
    fill('报名截止', local && '2030-01-03T' + local);
    expect.soft(screen.queryAllByText(issue)).toHaveLength(0);
    if (pro) {
      fireEvent.click(button('下一步'));
      fireEvent.click(button('下一步'));
    } else {
      fireEvent.click(button('预览活动'));
    }
    const preview = pro ? document.body : screen.getByRole('dialog', { name: '活动预览' });
    expect.soft(preview).toHaveTextContent(local || '随活动结束');
    if (!pro) fireEvent.click(button('返回填写'));
    fireEvent.click(button('创建草稿'));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].registrationDeadline).toBe(utc ? '2030-01-03T' + utc + 'Z' : null);
    expect(save.mock.calls[0][0].endAt).toBe('2030-01-03T09:00:00.120Z');
    await screen.findByText('进入活动草稿');
  });
}
