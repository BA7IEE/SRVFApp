import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authBridge } from '@/api/auth-bridge';
import { api } from '@/api/client';
import type { AppActivityMetricSelectionInputDto, AppActivityMetricSetOptionDto } from '@/api/generated/app/types';
import { ApiError } from '@/api/errors';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import ManagedActivityPage from '@/features/manage/ManagedActivityPage';
import { createdStamp, inputOwner, markCreatedDraft } from '@/features/manage/quick-activity-input';
import { getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';

const title = '周末绳索训练';
const startAt = '2030-01-06T01:00:00.000Z';
const endAt = '2030-01-06T09:00:00.000Z';
const button = (name: string) => screen.getByRole('button', { name });
const open = async (name: string) => {
  fireEvent.click(await screen.findByRole('button', { name }));
  return within(await screen.findByRole('dialog', { name }));
};
const sessions = (id: string) => getDb().sessions.filter((s) => s.activityId === id);

beforeEach(async () => {
  resetDb();
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});

async function draft(mark = true, suggestion?: AppActivityMetricSelectionInputDto) {
  const { data } = await api.app.AppManagedActivitiesControllerCreate({
    operationKey: crypto.randomUUID(),
    title,
    startAt,
    endAt,
    activityTypeCode: 'team_training',
    allocationModeCode: 'first_come',
    organizationId: 'org-training',
    registrationModeCode: 'open_apply',
    visibilityCode: 'internal',
    isPublicRegistration: true,
    location: '演练基地训练场',
    locationLongitude: 114.123,
    locationLatitude: 22.567,
    locationSupplement: '北门集合',
    capacity: 10,
  });
  const id = data.activity.id;
  if (mark) {
    const owner = await inputOwner({
      memberId: 'm-01',
      userId: 'u-01',
      version: authBridge.getIdentityVersion(),
      key: '',
    });
    markCreatedDraft(id, owner, createdStamp(data.activity), suggestion);
  }
  return id;
}

function mount(id: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/manage/activities/' + id]}>
        <Routes>
          <Route path="/manage/activities/:activityId" element={<ManagedActivityPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it('普通建稿后分别确认整场与成果，不代建岗位、不自动送审，保存后焦点可继续', async () => {
  const id = await draft();
  const post = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreateSession');
  const put = vi.spyOn(api.app, 'AppManagedActivityMetricsControllerSelect');
  const review = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreatePublishReview');
  const view = mount(id);
  const session = await open('按整场安排');
  expect(session.getByLabelText(/场次名称/)).toHaveValue(title);
  expect(session.getByLabelText(/名额/)).toHaveValue('10');
  expect(session.queryByText(/场次编号/)).toBeNull();
  expect(post).not.toHaveBeenCalled();
  const save = session.getByRole('button', { name: '保存场次' });
  fireEvent.click(save);
  fireEvent.click(save);
  await screen.findByText('场次已保存');
  expect(post).toHaveBeenCalledOnce();
  expect(post.mock.calls[0]).toEqual([
    id,
    expect.objectContaining({
      name: title,
      code: 'S1',
      startAt,
      endAt,
      locationText: '演练基地训练场',
      locationSupplement: '北门集合',
      capacity: 10,
    }),
  ]);
  expect(post.mock.calls[0][1]).not.toHaveProperty('positions');
  expect(put).not.toHaveBeenCalled();
  expect(button('选择成果要求')).toHaveFocus();
  const metric = await open('选择成果要求');
  expect(metric.queryByText(/第 0 版|时长规则|没有更多了/)).toBeNull();
  expect(metric.getByRole('combobox')).toHaveValue('');
  const submit = metric.getByRole('button', { name: '保存成果要求' });
  expect(submit).toBeDisabled();
  fireEvent.change(metric.getByRole('combobox'), { target: { value: 'not_required' } });
  fireEvent.click(submit);
  fireEvent.click(submit);
  expect(await screen.findByText('成果要求已保存')).toHaveFocus();
  const summary = within(screen.getByRole('group', { name: '场次与成果' }));
  expect(summary.getByText('已安排 1 场')).toBeVisible();
  expect(summary.getByText('无需填报')).toBeVisible();
  expect(summary.getByRole('status')).toHaveTextContent('成果要求已保存');
  expect(screen.queryByText('场次已保存')).toBeNull();
  expect(put).toHaveBeenCalledOnce();
  expect(put.mock.calls[0][1]).toMatchObject({
    expectedRevision: 0,
    metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null },
  });
  expect(review).not.toHaveBeenCalled();
  expect(await screen.findByRole('button', { name: '提交发布审核' })).toBeEnabled();
  view.unmount();

  // 重新进入时，队员可能在发布条件尚未返回时就聚焦了编辑按钮。
  const result = await api.app.AppManagedActivityMetricsControllerGet(id);
  let release!: () => void;
  const delayed = new Promise<typeof result>((resolve) => {
    release = () => resolve(result);
  });
  vi.spyOn(api.app, 'AppManagedActivityMetricsControllerGet').mockReturnValueOnce(delayed);
  mount(id);
  const edit = await screen.findByRole('button', { name: '编辑活动' });
  edit.focus();
  expect(screen.getByText('正在核对发布条件…')).toBeVisible();
  await act(async () => release());
  expect(await screen.findByRole('group', { name: '场次与成果' })).toBeVisible();
  expect(button('编辑活动')).toBe(edit);
  expect(edit).toHaveFocus();
  fireEvent.click(edit);
  expect(await screen.findByRole('dialog', { name: '编辑基本信息' })).toBeVisible();
  expect(review).not.toHaveBeenCalled();
});

it.each(['场次', '成果'] as const)('%s已落库但丢回执，核对后重进不再写入', async (part) => {
  const id = await draft();
  const session = part === '场次';
  const createSession = api.app.AppManagedActivitiesControllerCreateSession;
  const select = api.app.AppManagedActivityMetricsControllerSelect;
  const lost = session
    ? vi
        .spyOn(api.app, 'AppManagedActivitiesControllerCreateSession')
        .mockImplementationOnce(async (...args) => {
          await createSession(...args);
          throw new ApiError({ code: -1, status: 0, method: 'POST', message: '丢回执' });
        })
    : vi
        .spyOn(api.app, 'AppManagedActivityMetricsControllerSelect')
        .mockImplementationOnce(async (...args) => {
          await select(...args);
          throw new ApiError({ code: -1, status: 0, method: 'PUT', message: '丢回执' });
        });
  const view = mount(id);
  const layer = await open(session ? '按整场安排' : '选择成果要求');
  if (!session) fireEvent.change(layer.getByRole('combobox'), { target: { value: 'not_required' } });
  fireEvent.click(layer.getByRole('button', { name: session ? '保存场次' : '保存成果要求' }));
  expect(await screen.findByText(session ? /当前已有场次/ : /当前已有成果要求/)).toBeVisible();
  expect(screen.queryByText(/已保存$/)).toBeNull();
  view.unmount();
  mount(id);
  await screen.findByRole('button', { name: session ? '选择成果要求' : '按整场安排' });
  expect(screen.queryByRole('button', { name: session ? '按整场安排' : '选择成果要求' })).toBeNull();
  expect(lost).toHaveBeenCalledOnce();
});

it('活动号不同、无本次标记的旧草稿只能使用原设置', async () => {
  const existing = await draft(false);
  await draft();
  mount(existing);
  expect(await screen.findByRole('link', { name: '补充场次' })).toHaveAttribute(
    'href',
    '/manage/activities/' + existing + '/setup?tab=structure',
  );
  expect(screen.getByRole('link', { name: '设置成果要求' })).toBeVisible();
  expect(screen.queryByRole('button', { name: '按整场安排' })).toBeNull();
});

it('同一活动在另一处先建了首场，本页刷新再读并停住，不写第二场', async () => {
  const id = await draft();
  mount(id);
  const session = await open('按整场安排');
  await api.app.AppManagedActivitiesControllerCreateSession(id, {
    code: 'ALT',
    name: '外页的场次',
    startAt,
    endAt,
    locationText: '演练基地训练场',
    checkInOpenAt: startAt,
    checkInCloseAt: endAt,
    checkOutOpenAt: startAt,
    checkOutCloseAt: endAt,
    longitude: 114.123,
    latitude: 22.567,
    locationRequired: false,
  });
  const post = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreateSession');
  fireEvent.click(session.getByRole('button', { name: '保存场次' }));
  await screen.findByText(/当前已有场次/);
  expect(post).not.toHaveBeenCalled();
  expect(sessions(id).map((s) => s.code)).toEqual(['ALT']);
});

it('保存前确认失权，关掉表单并重新读详情，旧标题、场次和写动作均不可用', async () => {
  const id = await draft();
  mount(id);
  const session = await open('按整场安排');
  const post = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreateSession');
  vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail').mockRejectedValue(
    new ApiError({ code: 30100, status: 403, message: '无权访问' }),
  );
  fireEvent.click(session.getByRole('button', { name: '保存场次' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.queryByText(title)).toBeNull();
  expect(screen.queryByRole('button', { name: '按整场安排' })).toBeNull();
  expect(post).not.toHaveBeenCalled();
  expect(sessions(id)).toHaveLength(0);
});

it('网络断开不排队，重新连接后仍要本人按保存', async () => {
  const id = await draft();
  mount(id);
  await open('按整场安排');
  const post = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreateSession');
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event('offline'));
  });
  expect(button('保存场次')).toBeDisabled();
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
  await waitFor(() => expect(button('按整场安排')).toBeEnabled());
  expect(post).not.toHaveBeenCalled();
});

it('读取到另一场活动的成果数据不能开启发布动作，重查本场后才恢复', async () => {
  const id = await draft();
  const selection = await api.app.AppManagedActivityMetricsControllerGet(id);
  vi.spyOn(api.app, 'AppManagedActivityMetricsControllerGet').mockResolvedValueOnce({
    ...selection,
    data: { ...selection.data, activityId: 'other' },
  });
  mount(id);
  const retry = await screen.findByRole('button', { name: '重新核对' });
  expect(screen.queryByRole('button', { name: /提交发布审核|核对并发布|按整场安排/ })).toBeNull();
  fireEvent.click(retry);
  expect(await screen.findByRole('button', { name: '按整场安排' })).toBeEnabled();
});

it('核对时另一处已选择有效项目，原页面不能再覆盖它', async () => {
  const id = await draft();
  mount(id);
  const options = await open('选择成果要求');
  await options.findByRole('option', { name: /训练成果统计项目/ });
  fireEvent.change(options.getByRole('combobox'), { target: { value: 'not_required' } });
  const list = await api.app.AppManagedActivityMetricsControllerMetricSetOptions({
    organizationId: 'org-training',
    page: 1,
    pageSize: 100,
  });
  const [item]: AppActivityMetricSetOptionDto[] = list.data.items;
  const { code, version, schemaVersion, definitionHash } = item;
  await api.app.AppManagedActivityMetricsControllerSelect(id, {
    expectedRevision: 0,
    operationKey: crypto.randomUUID(),
    metricSelection: {
      metricRequirementCode: 'required',
      metricSetPointer: { id: item.id, code, version, schemaVersion, definitionHash },
    },
  });
  const put = vi.spyOn(api.app, 'AppManagedActivityMetricsControllerSelect');
  fireEvent.click(options.getByRole('button', { name: '保存成果要求' }));
  expect(await screen.findByText(/当前已有成果要求/)).toBeVisible();
  expect(put).not.toHaveBeenCalled();
  expect(getDb().outcomes[id].metricSetVersionId).toBe(item.id);
});

it('核对结束前离开页面，迟到的场次列表不能触发写入', async () => {
  const id = await draft();
  const view = mount(id);
  const layer = await open('按整场安排');
  const response = await api.app.AppManagedActivitiesControllerListSessions(id, { page: 1, pageSize: 100 });
  let resume!: () => void;
  const checks = vi.spyOn(api.app, 'AppManagedActivitiesControllerListSessions').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resume = () => resolve(response);
      }),
  );
  const post = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreateSession');
  fireEvent.click(layer.getByRole('button', { name: '保存场次' }));
  await waitFor(() => expect(checks).toHaveBeenCalledOnce());
  view.unmount();
  await act(async () => {
    resume();
    await Promise.resolve();
  });
  expect(post).not.toHaveBeenCalled();
  expect(sessions(id)).toHaveLength(0);
});

it.each(['none', 'required', 'new-version', 'new-revision', 'new-login'])(
  '预选成果只跟随本人原稿与原项目版本，%s 不自动写入',
  async (scenario) => {
    const list = await api.app.AppManagedActivityMetricsControllerMetricSetOptions({
      organizationId: 'org-training',
      page: 1,
      pageSize: 100,
    });
    const options: AppActivityMetricSetOptionDto[] = list.data.items;
    const item = options.find(({ id }) => id === 'ms-02')!;
    const pointer = {
      id: item.id,
      code: item.code,
      version: item.version,
      schemaVersion: item.schemaVersion,
      definitionHash: item.definitionHash,
    };
    const selection: AppActivityMetricSelectionInputDto = scenario === 'none'
      ? { metricRequirementCode: 'not_required', metricSetPointer: null }
      : { metricRequirementCode: 'required', metricSetPointer: pointer };
    const id = await draft(true, selection);
    if (scenario === 'new-revision') getDb().activities.find((item) => item.id === id)!.workflowRevision++;
    if (scenario === 'new-version') {
      const changed = structuredClone(list);
      const replacements: AppActivityMetricSetOptionDto[] = changed.data.items;
      replacements.find(({ id }) => id === 'ms-02')!.version += 1;
      vi.spyOn(api.app, 'AppManagedActivityMetricsControllerMetricSetOptions').mockResolvedValue(changed);
    }
    if (scenario === 'new-login') {
      await useSession.getState().logout();
      await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
    }
    const put = vi.spyOn(api.app, 'AppManagedActivityMetricsControllerSelect');
    const view = mount(id);
    if (scenario === 'new-login') {
      expect(await screen.findByRole('link', { name: '设置成果要求' })).toBeVisible();
      expect(screen.queryByText(/尚未保存/)).toBeNull();
      expect(put).not.toHaveBeenCalled();
      return;
    }
    const layer = await open('选择成果要求');
    await layer.findByRole('option', { name: /训练成果统计项目/ });
    expect(put).not.toHaveBeenCalled();
    if (scenario === 'new-revision' || scenario === 'new-version') {
      expect(layer.getByRole('combobox')).toHaveValue('');
      expect(layer.getByRole('button', { name: '保存成果要求' })).toBeDisabled();
      if (scenario === 'new-version') expect(layer.getByText(/未核对到原预选版本/)).toBeVisible();
      else expect(screen.queryByText(/尚未保存/)).toBeNull();
      return;
    }
    expect(screen.getByText(/尚未保存/)).toBeInTheDocument();
    expect(layer.getByRole('combobox')).toHaveValue(scenario === 'none' ? 'not_required' : item.id);
    const label = scenario === 'none' ? /无需填报/ : /必须填报.*训练成果统计项目.*第 1 版/;
    expect(layer.getByRole('status')).toHaveTextContent(label);
    fireEvent.click(layer.getByRole('button', { name: '取消' }));
    expect(put).not.toHaveBeenCalled();
    const again = await open('选择成果要求');
    await again.findByRole('option', { name: /训练成果统计项目/ });
    fireEvent.click(again.getByRole('button', { name: '保存成果要求' }));
    expect(await screen.findByText('成果要求已保存')).toBeVisible();
    expect(put).toHaveBeenCalledExactlyOnceWith(id, expect.objectContaining({ metricSelection: selection }));
    view.unmount();
    mount(id);
    expect(await screen.findByText(label)).toBeVisible();
    expect(screen.queryByText(/尚未保存/)).toBeNull();
  },
);

// 发布由正式确认接口完成。这里仅控制确认后重新查询到的职责与图片事实。
async function publishedDraft(owner: string | null) {
  const id = await draft();
  const db = getDb();
  const row = db.activities.find((item) => item.id === id)!;
  row.statusCode = 'published';
  row.closureStatus = 'published';
  row.ownerMemberId = owner;
  row.nextAction = null;
  if (owner) db.collaborators.push({
    id: 'assignment-' + id,
    activityId: id,
    memberId: owner,
    responsibilityType: 'owner',
    canManageRegistrations: true,
    canManageAttendance: true,
    status: 'active',
    startedAt: new Date().toISOString(),
    endedAt: null,
    assignedByUserId: 'u-01',
    endedByUserId: null,
    source: 'publish',
    reason: null,
  });
  return id;
}

it.each(['东门组', '西门组'])('已发布的 %s 在概览开头完整显示全名，页名不重复活动标题', async (group) => {
  const id = await publishedDraft('m-01');
  const name = '年末城市联合搜救演练与跨区域通信装备复核（' + group + '）';
  getDb().activities.find((item) => item.id === id)!.title = name;
  mount(id);
  const overview = await screen.findByRole('region', { name: '活动概览' });
  const heading = within(overview).getByRole('heading', { name, level: 2 });
  expect(overview.firstElementChild).toBe(heading);
  expect(heading).toBeVisible();
  expect(heading).toHaveAttribute('tabindex', '-1');
  expect(screen.getAllByRole('heading', { name })).toHaveLength(1);
  expect(screen.getByRole('heading', { name: '管理活动', level: 1 })).toBeVisible();
  expect(screen.getByRole('button', { name: '返回' })).toBeEnabled();
});

it('首次发布后以已读取的负责人职责进入办理，空封面和空相册可编辑，未产生报名', async () => {
  const id = await publishedDraft('m-01');
  const detail = (await api.app.AppManagedActivitiesControllerDetail(id)).data;
  expect(detail).toMatchObject({
    owner: { id: 'm-01' },
    myResponsibility: { responsibilityType: 'owner' },
    editableCoverAttachmentId: null,
    editableGalleryAttachmentIds: [],
  });
  mount(id);
  await screen.findByRole('link', { name: /报名与审核/ });
  expect(screen.getByRole('link', { name: /现场签到/ })).toBeVisible();
  expect(screen.getByText('发起人兼负责人')).toBeVisible();
  expect(screen.getByText('发起人、负责人')).toBeVisible();
  expect(screen.queryByText(/图片信息不完整|这是历史活动|请联系负责人分配职责/)).toBeNull();
  expect(button('添加封面')).toBeVisible();
  expect(button('添加相册图片')).toBeVisible();
  expect(getDb().registrations.filter((item) => item.activityId === id)).toEqual([]);
});

it('发布后职责缺失只说明当前缺项，不推断历史、授予操作或建议找不存在的负责人', async () => {
  const id = await publishedDraft(null);
  mount(id);
  await screen.findByText(/请联系管理员核对负责人/);
  expect(screen.queryByText(/历史活动|请联系负责人分配职责/)).toBeNull();
  expect(screen.queryByRole('link', { name: /报名与审核|现场签到/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /移交负责人|添加协办/ })).toBeNull();
  expect(getDb().collaborators.filter((item) => item.activityId === id)).toEqual([]);
});

it('保留已存在的其他负责人，发起人不能管理报名，负责人也不能因此读取可编辑图片标识', async () => {
  const id = await publishedDraft('m-02');
  mount(id);
  await screen.findByText(/请联系负责人分配职责/);
  expect(screen.queryByRole('link', { name: /报名与审核|现场签到/ })).toBeNull();
  expect(button('添加封面')).toBeVisible();
  cleanup();
  await useSession.getState().loginWithPassword('linhai', DEMO_PASSWORD);
  const other = (await api.app.AppManagedActivitiesControllerDetail(id)).data;
  expect(other.myResponsibility?.responsibilityType).toBe('owner');
  expect(other).not.toHaveProperty('editableGalleryAttachmentIds');
  expect(other).not.toHaveProperty('editableCoverAttachmentId');
  expect(other.initiator?.id).toBe('m-01');
});

it('未核实的空图片不能视为可编辑，显式重读只请求详情，不写图片', async () => {
  const id = await publishedDraft('m-01');
  const raw = await api.app.AppManagedActivitiesControllerDetail(id);
  const incomplete = structuredClone(raw);
  delete incomplete.data.editableCoverAttachmentId;
  delete incomplete.data.editableGalleryAttachmentIds;
  const recheck = vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail').mockResolvedValueOnce(incomplete);
  const cover = vi.spyOn(api.app, 'AppManagedActivitiesControllerSetCover');
  const album = vi.spyOn(api.app, 'AppManagedActivitiesControllerSetGallery');
  mount(id);
  const retry = await screen.findByRole('button', { name: '重新读取图片' });
  expect(screen.queryByRole('button', { name: /添加封面|添加相册图片/ })).toBeNull();
  fireEvent.click(retry);
  fireEvent.click(retry);
  await screen.findByRole('button', { name: '添加封面' });
  expect(recheck).toHaveBeenCalledTimes(2);
  expect(cover).not.toHaveBeenCalled();
  expect(album).not.toHaveBeenCalled();
});

it('模拟的非空图片没有附件表时，不虚构可写的附件标识', async () => {
  const id = await publishedDraft('m-01');
  const row = getDb().activities.find((item) => item.id === id)!;
  row.galleryImageUrls = ['/test/picture.webp'];
  const detail = (await api.app.AppManagedActivitiesControllerDetail(id)).data;
  expect(detail).not.toHaveProperty('editableGalleryAttachmentIds');
  expect(detail).not.toHaveProperty('editableCoverAttachmentId');
  mount(id);
  await screen.findByRole('button', { name: '重新读取图片' });
  expect(screen.queryByRole('button', { name: /添加封面|添加相册图片|移除相册/ })).toBeNull();
});
