import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { toast } from '@/ui/Toast';
import { api } from '@/api/client';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import CreateActivityPage from '@/features/manage/CreateActivityPage';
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
  vi.restoreAllMocks();
});

async function login() {
  resetDb();
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/manage/activities/new']}>
        <Routes>
          <Route path="/manage/activities/new" element={<CreateActivityPage />} />
          <Route path="/manage/activities/:activityId" element={<p>进入活动草稿</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it.each(['2030-01-02T20:00', '2030-01-03T05:00'])('普通创建保存说明和正文，截止可等于开始或结束 %s', async (value) => {
  await login();
  const save = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreate');
  mount();
  const field = (name: string, value: string) =>
    fireEvent.change(screen.getByLabelText(name, { exact: false }), { target: { value } });
  expect(screen.queryByRole('button', { name: '下一步' })).toBeNull();
  const create = () => fireEvent.click(screen.getByRole('button', { name: '创建草稿' }));

  await screen.findByLabelText(/活动标题/);
  field('活动标题', '夜间跨日演练');
  field('承办部门', 'org-city');
  await waitFor(() => expect(screen.getByLabelText(/活动类型/)).not.toBeDisabled());
  field('活动类型', 'team_training');
  expect(screen.queryByLabelText(/录取方式/)).toBeNull();
  expect(screen.queryByLabelText(/详情正文/)).toBeNull();
  create();
  expect(save).not.toHaveBeenCalled();
  expect(screen.getAllByText(/请在地图上选点/).length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: /更多设置/ }));
  for (const group of ['报名与录取', '报名条件', '图文详情', '可见范围与通知']) {
    fireEvent.click(screen.getByText(group, { selector: 'summary span' }));
  }
  field('录取方式', 'lottery');
  field('活动说明', '列表短说明');
  field('报名说明', '参与装备要求');
  field('详情正文', '# 详细安排');
  field('开始时间', '2030-01-02T20:00');
  field('结束时间', '2030-01-03T05:00');
  fireEvent.click(screen.getByRole('button', { name: '地图选点' }));
  field('具体集合点', '北门停车场');
  expect(screen.getByText(/合成演练场/)).toBeVisible();
  expect(screen.getByText('查看坐标').closest('details')).not.toHaveAttribute('open');
  fireEvent.click(screen.getByText('查看坐标'));
  expect(screen.getByText(/114.21345/)).toBeVisible();
  expect(screen.queryByRole('textbox', { name: /地图标准地址|经纬度/ })).toBeNull();
  field('报名截止', '2030-01-03T05:01');
  create();
  expect(save).not.toHaveBeenCalled();
  expect(screen.getAllByText('报名截止时间不能晚于活动结束时间').length).toBeGreaterThan(0);
  const deadline = screen.getByLabelText(/报名截止/);
  expect(deadline).toHaveAttribute('max', '2030-01-03T05:00');
  field('报名截止', '2030-01-02T20:01');
  expect(deadline).toBeValid();
  field('报名截止', value);
  field('报名方式', 'invitation_only');
  const visibility = screen.getByLabelText(/活动可见范围/) as HTMLSelectElement;
  expect(visibility.value).toBe('internal');
  expect(Array.from(visibility.options, (option) => option.text)).toEqual([
    '全队可见',
    '仅本部门可见',
    '仅受邀人可见',
  ]);
  field('活动可见范围', 'invitation');
  field('性别限制', 'female');
  const limit = screen.getByRole('group', { name: '队员等级限制' });
  expect(within(limit).getByRole('button', { name: '不限' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(within(limit).getByRole('button', { name: '仅正式队员' }));
  expect(within(limit).getByText('当前选择：仅正式队员')).toBeVisible();
  fireEvent.click(within(limit).getByRole('button', { name: '自选等级' }));
  fireEvent.click(within(limit).getByLabelText('后备队员'));
  fireEvent.click(within(limit).getByLabelText('正式队员 1 级'));
  fireEvent.click(screen.getByRole('switch', { name: /要求有效保险/ }));
  fireEvent.click(screen.getByRole('button', { name: /更多设置/ }));
  create();
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  const [body] = save.mock.calls[0];
  expect(body).toMatchObject({
    isOnline: false,
    location: '合成演练场',
    locationLongitude: 114.21345,
    locationLatitude: 22.60321,
    locationSupplement: '北门停车场',
    allocationModeCode: 'lottery',
    description: '列表短说明',
    registrationNotes: '参与装备要求',
    content: { format: 'markdown', body: '# 详细安排' },
    registrationModeCode: 'invitation_only',
    visibilityCode: 'invitation',
    genderRequirementCode: 'female',
    gradeCodes: ['reserve', 'level-2', 'level-3', 'level-4', 'level-5', 'level-6', 'level-7'],
    isPublicRegistration: false,
    requiresInsurance: true,
    defaultLocationRequired: false,
  });
  expect(body.registrationDeadline).toBe(value.endsWith('20:00') ? body.startAt : body.endAt);
  expect(body.capacity).toBeUndefined();
  expect(body.operationKey).toEqual(expect.any(String));
  expect(await screen.findByText('进入活动草稿')).toBeTruthy();
});

it('字典请求失败时停用活动类型选择，重试后才出现服务器选项', async () => {
  await login();
  const list = vi
    .spyOn(api.app, 'AppActivityAuthoringOptionsControllerListActivityTypes')
    .mockRejectedValueOnce(new Error('合成网络故障'))
    .mockResolvedValueOnce({
      code: 0,
      message: 'ok',
      data: [{ code: 'custom_rescue_type', label: '服务器新增类型' }],
    });
  mount();
  expect(await screen.findByText(/读取活动类型失败/)).toBeVisible();
  const options = screen.getByLabelText(/活动类型/);
  expect(options).toBeDisabled();
  expect(options.querySelector('option[value="team_training"]')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await waitFor(() => expect(options).not.toBeDisabled());
  expect(screen.getByRole('option', { name: '服务器新增类型' })).toHaveValue('custom_rescue_type');
  expect(options.querySelector('option[value="team_training"]')).toBeNull();
  expect(list).toHaveBeenCalledTimes(2);
});

it('快速创建和模板各自保留活动范围，切换模式不会扩大范围', async () => {
  await login();
  mount();
  const more = async () => {
    fireEvent.click(await screen.findByRole('button', { name: /更多设置/ }));
    fireEvent.click(screen.getByText('可见范围与通知'));
  };
  const visibility = () => screen.getByLabelText(/活动可见范围/) as HTMLSelectElement;
  await more();
  fireEvent.change(visibility(), { target: { value: 'invitation' } });
  fireEvent.click(screen.getByRole('radio', { name: /从模板创建/ }));
  const template = (await screen.findByLabelText(/模板版本/)) as HTMLSelectElement;
  await waitFor(() => expect(template.options.length).toBeGreaterThan(1));
  fireEvent.change(template, { target: { value: 'tv-event-v5' } });
  fireEvent.click(screen.getByRole('radio', { name: /快速创建/ }));
  expect(screen.getByText(/仅受邀人可见/)).toBeVisible();
  await more();
  expect(visibility().value).toBe('invitation');
});

it('模板列表取到第二页，名称和版本相同的模板能区分，切换组织后清空所选模板', async () => {
  await login();
  const catalog = getDb().catalog.templateVersions;
  const original = catalog[0];
  catalog.splice(
    0,
    catalog.length,
    ...Array.from({ length: 101 }, (_, i) => ({
      ...original,
      id: 'version-' + i,
      family: { ...original.family, id: 'training-group-' + i },
    })),
  );
  const list = vi.spyOn(api.app, 'AppManagedActivityMetricsControllerTemplateVersionOptions');
  mount();
  fireEvent.click(await screen.findByRole('radio', { name: /从模板创建/ }));
  const org = screen.getByLabelText(/活动组织/) as HTMLSelectElement;
  await waitFor(() => expect(org.value).toBeTruthy());
  const current = org.value;
  const select = screen.getByLabelText(/模板版本/) as HTMLSelectElement;
  await waitFor(() => expect(select.options).toHaveLength(102));
  expect(list).toHaveBeenCalledWith({ organizationId: current, page: 2, pageSize: 100 });
  expect(select.options[1].text).not.toBe(select.options[101].text);
  fireEvent.change(select, { target: { value: 'version-100' } });
  expect(select.value).toBe('version-100');
  const other = Array.from(org.options).find((row) => row.value && row.value !== current);
  expect(other).toBeDefined();
  fireEvent.change(org, { target: { value: other!.value } });
  await waitFor(() => expect(select.options).toHaveLength(102));
  expect(select.value).toBe('');
  expect(list).toHaveBeenCalledWith({ organizationId: other!.value, page: 2, pageSize: 100 });
});

it('套模板创建失败有表内说明，同意图重试成功只留成功反馈', async () => {
  await login();
  const failure = vi.spyOn(toast, 'error');
  const success = vi.spyOn(toast, 'success');
  const save = vi
    .spyOn(api.app, 'AppManagedActivityCreationControllerQuick')
    .mockRejectedValueOnce(new ApiError({ code: -1, status: 0, method: 'POST', message: '断连' }));
  mount();
  const field = (name: string, value: string) =>
    fireEvent.change(screen.getByLabelText(name, { exact: false }), { target: { value } });
  const next = () => fireEvent.click(screen.getByRole('button', { name: '下一步' }));
  const submit = () => fireEvent.click(screen.getByRole('button', { name: '从模板创建草稿' }));
  fireEvent.click(await screen.findByRole('radio', { name: /从模板创建/ }));
  field('活动标题', '换乘引导');
  field('活动组织', 'org-city');
  const types = screen.getByLabelText(/模板版本/) as HTMLSelectElement;
  await waitFor(() => expect(types.options.length).toBeGreaterThan(1));
  field('模板版本', 'tv-rescue-v2');
  next();
  field('开始时间', '2030-01-02T20:00');
  field('结束时间', '2030-01-02T22:00');
  fireEvent.click(screen.getByRole('button', { name: '地图选点' }));
  expect(screen.queryByLabelText(/名额/)).not.toBeInTheDocument();
  next();
  expect(screen.getByLabelText(/活动可见范围/)).toHaveValue('department');
  expect(screen.getByLabelText(/地点可见范围/)).toHaveValue('public');
  expect(screen.getByLabelText(/地点可见范围/).closest('details')).not.toHaveAttribute('open');
  next();
  expect(screen.getByText('仅本部门可见')).toBeVisible();
  expect(screen.getByText('沿用模板')).toBeVisible();
  submit();
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0]).toMatchObject({
    visibilityCode: 'department',
    defaultPlaceVisibilityCode: 'public',
    places: [{ visibilityCode: 'public' }],
  });
  expect(save.mock.calls[0][0]).not.toHaveProperty('confirmedCapacity');
  expect(save.mock.calls[0][0]).toHaveProperty('useActivityScheduleForSimpleTemplate', true);
  expect(await screen.findByRole('alert')).toHaveTextContent('操作结果暂时无法确认');
  expect(screen.queryByRole('button', { name: '上一步' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '按原内容继续确认' }));
  expect(await screen.findByText('进入活动草稿')).toBeVisible();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1][0]).toEqual(save.mock.calls[0][0]);
  expect(success).toHaveBeenCalledWith('草稿已创建');
  expect(failure).not.toHaveBeenCalled();
});

it('默认主组织，可切换到另一个已授权组织，改为线上时不提交旧地图或定位要求', async () => {
  await login();
  const list = vi.spyOn(api.app, 'AppManagedActivitiesControllerOrganizationOptions').mockResolvedValue({
    code: 0,
    message: 'ok',
    data: [
      { organizationId: 'org-city', name: '协作组', pathLabel: '协作组', source: 'cross-org-grant' },
      {
        organizationId: 'org-test',
        name: '主组织',
        pathLabel: '主组织',
        source: 'membership',
        membershipType: 'PRIMARY',
      },
    ],
  });
  const save = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreate');
  mount();
  const organization = await screen.findByLabelText(/承办部门/);
  expect(organization).toHaveValue('org-test');
  fireEvent.change(organization, { target: { value: 'org-city' } });
  fireEvent.change(screen.getByLabelText(/活动标题/), { target: { value: '线上会议' } });
  await waitFor(() => expect(screen.getByLabelText(/活动类型/)).not.toBeDisabled());
  fireEvent.change(screen.getByLabelText(/活动类型/), { target: { value: 'team_training' } });
  fireEvent.click(screen.getByRole('button', { name: '地图选点' }));
  fireEvent.change(screen.getByLabelText(/具体集合点/), { target: { value: '北门' } });
  fireEvent.click(screen.getByRole('switch', { name: /线上活动/ }));
  expect(screen.queryByText('北门')).toBeNull();
  fireEvent.change(screen.getByLabelText(/线上参与方式/), { target: { value: '会前在群里发链接' } });
  fireEvent.click(screen.getByRole('button', { name: '创建草稿' }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  const [body] = save.mock.calls[0];
  expect(body).toMatchObject({
    isOnline: true,
    organizationId: 'org-city',
    location: '会前在群里发链接',
    defaultLocationRequired: false,
    allocationModeCode: 'first_come',
    registrationModeCode: 'open_apply',
    visibilityCode: 'internal',
    requiresInsurance: false,
  });
  expect(body.locationLongitude).toBeUndefined();
  expect(body.locationLatitude).toBeUndefined();
  expect(body.locationSupplement).toBeUndefined();
  expect(list).toHaveBeenCalled();
  expect(await screen.findByText('进入活动草稿')).toBeVisible();
});

it('只返回一个授权组织时，自动带入但仍显示选择框', async () => {
  await login();
  vi.spyOn(api.app, 'AppManagedActivitiesControllerOrganizationOptions').mockResolvedValue({
    code: 0,
    message: 'ok',
    data: [{ organizationId: 'org-only', name: '一组', pathLabel: '一组', source: 'membership' }],
  });
  mount();
  const field = await screen.findByRole('combobox', { name: /承办部门/ });
  expect(field).toBeEnabled();
  expect(field).toHaveValue('org-only');
});

it('首次选封面可换可移除，绑定失败后沿用同一草稿和已确认附件', async () => {
  await login();
  const create = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreate');
  const media = await import('@/features/manage/activity-media');
  const upload = vi.spyOn(media, 'uploadActivityImage').mockResolvedValue('cover-a');
  const bind = vi.spyOn(api.app, 'AppManagedActivitiesControllerSetCover')
    .mockRejectedValueOnce(new Error('断开')).mockImplementationOnce((id) => api.app.AppManagedActivitiesControllerDetail(id));
  const original = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  URL.createObjectURL = () => 'blob:preview';
  URL.revokeObjectURL = () => {};
  try {
    mount();
    const input = await screen.findByLabelText('选择活动封面');
    const pick = (name:string) => fireEvent.change(input, { target: { files: [new File(['image'], name, {type:'image/png'})] } });
    pick('first.png');
    expect(await screen.findByAltText('封面预览')).toBeVisible();
    fireEvent.click(screen.getByText('移除选择'));
    expect(screen.queryByAltText('封面预览')).toBeNull();
    pick('second.png');
    pick('last.png');
    expect(upload).not.toHaveBeenCalled();
    const field = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name, { exact: false }), { target: { value } });
    field('活动标题', '保留标题');
    field('承办部门', 'org-city');
    await waitFor(() => expect(screen.getByLabelText(/活动类型/)).not.toBeDisabled());
    field('活动类型', 'team_training');
    field('开始时间', '2030-01-02T20:00');
    field('结束时间', '2030-01-03T05:00');
    fireEvent.click(screen.getByRole('button', { name: '地图选点' }));
    fireEvent.click(screen.getByRole('button', { name: '创建草稿' }));
    fireEvent.click(await screen.findByText('保存封面'));
    fireEvent.click(await screen.findByText('重试保存封面'));
    expect(await screen.findByText('封面已保存')).toBeVisible();
    expect(create).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][1].name).toBe('last.png');
    expect(bind.mock.calls[0]).toEqual(bind.mock.calls[1]);
    expect(getDb().activities.find(row=>row.id===bind.mock.calls[0][0])?.title).toBe('保留标题');
  } finally {
    cleanup();
    URL.createObjectURL = original;
    URL.revokeObjectURL = revoke;
  }
});

it('相册只向创建成功的草稿上传，部分失败保留附件并重试，整组只绑定一次', async () => {
  await login();
  const create = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreate');
  const media = await import('@/features/manage/activity-media');
  const upload = vi.spyOn(media, 'uploadActivityImage')
    .mockResolvedValueOnce('a').mockRejectedValueOnce(new Error('断开')).mockResolvedValueOnce('b');
  const bind = vi.spyOn(api.app, 'AppManagedActivitiesControllerSetGallery')
    .mockImplementation((id) => api.app.AppManagedActivitiesControllerDetail(id));
  const original = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  URL.createObjectURL = () => 'blob:preview';
  URL.revokeObjectURL = () => {};
  try {
    mount();
    const input = await screen.findByLabelText('选择相册图片');
    const files = ['a','b'].map((name) => new File(['pic'], name, {type:'image/png'}));
    fireEvent.change(input, {target: {files}});
    fireEvent.change(input, {target: {files: []}});
    expect(screen.getAllByAltText(/相册预览/)).toHaveLength(2);
    expect(upload).not.toHaveBeenCalled();
    const field = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name, {exact:false}), {target:{value}});
    field('活动标题', '相册保文');
    field('承办部门', 'org-city');
    await waitFor(() => expect(screen.getByLabelText(/活动类型/)).not.toBeDisabled());
    field('活动类型', 'team_training');
    field('开始时间', '2030-01-02T20:00');
    field('结束时间', '2030-01-03T05:00');
    fireEvent.click(screen.getByRole('button',{name:'地图选点'}));
    fireEvent.click(screen.getByText('创建草稿'));
    fireEvent.click(await screen.findByText('保存相册'));
    expect(await screen.findByText(/已有 1 张附件确认/)).toBeVisible();
    expect(bind).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('保存相册'));
    expect(await screen.findByText('相册已保存')).toBeVisible();
    expect(create).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls.map(([,file])=>file.name)).toEqual(['a','b','b']);
    expect(new Set(upload.mock.calls.map(([owner])=>owner)).size).toBe(1);
    expect(bind).toHaveBeenCalledTimes(1);
    expect(bind).toHaveBeenCalledWith(upload.mock.calls[0][0], {attachmentIds:['a','b']});
  } finally {
    URL.createObjectURL = original;
    URL.revokeObjectURL = revoke;
  }
});
