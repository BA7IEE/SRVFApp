import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { toast } from '@/ui/Toast';
import { api } from '@/api/client';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import CreateActivityPage from '@/features/manage/CreateActivityPage';
import { resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';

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

it('普通创建提交同一活动草稿，分别保存说明和正文，截止可以等于开始', async () => {
  await login();
  const save = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreate');
  mount();
  const field = (name: string, value: string) =>
    fireEvent.change(screen.getByLabelText(name, { exact: false }), { target: { value } });
  const next = () => fireEvent.click(screen.getByRole('button', { name: '下一步' }));

  await screen.findByLabelText(/活动标题/);
  field('活动标题', '夜间跨日演练');
  field('活动组织', 'org-city');
  await waitFor(() => expect(screen.getByLabelText(/活动类型/)).not.toBeDisabled());
  field('活动类型', 'team_training');
  field('录取方式', 'lottery');
  field('活动说明', '列表短说明');
  field('报名说明', '参与装备要求');
  field('详情正文', '# 详细安排');
  next();

  field('开始时间', '2030-01-02T20:00');
  field('结束时间', '2030-01-03T05:00');
  field('活动地点', '合成演练场');
  field('报名截止', '2030-01-02T20:01');
  next();
  expect(screen.getByText('报名截止时间不能晚于活动开始时间')).toBeTruthy();
  field('报名截止', '2030-01-02T20:00');
  next();

  field('报名方式', 'invitation_only');
  field('活动可见范围', 'invitation');
  field('性别要求', 'female');
  fireEvent.click(screen.getByRole('switch', { name: /要求有效保险/ }));
  next();

  fireEvent.click(screen.getByRole('button', { name: '创建草稿' }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  const [body] = save.mock.calls[0];
  expect(body).toMatchObject({
    allocationModeCode: 'lottery',
    description: '列表短说明',
    registrationNotes: '参与装备要求',
    content: { format: 'markdown', body: '# 详细安排' },
    registrationModeCode: 'invitation_only',
    visibilityCode: 'invitation',
    genderRequirementCode: 'female',
    isPublicRegistration: false,
    requiresInsurance: true,
    defaultLocationRequired: false,
  });
  expect(body.registrationDeadline).toBe(body.startAt);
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

it('套模板创建失败有表内说明，同意图重试成功只留成功反馈', async () => {
  await login();
  const failure = vi.spyOn(toast, 'error');
  const success = vi.spyOn(toast, 'success');
  const save = vi.spyOn(api.app, 'AppManagedActivityCreationControllerQuick')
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
  field('模板版本', types.options[1].value);
  next();
  field('开始时间', '2030-01-02T20:00');
  field('结束时间', '2030-01-02T22:00');
  field('活动地点', '本地演练培训场地');
  field('名额', '2');
  next();
  next();
  submit();
  expect(await screen.findByRole('alert')).toHaveTextContent('操作结果暂时无法确认');
  submit();
  expect(await screen.findByText('进入活动草稿')).toBeVisible();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1][0]).toEqual(save.mock.calls[0][0]);
  expect(success).toHaveBeenCalledWith('草稿已创建');
  expect(failure).not.toHaveBeenCalled();
});
