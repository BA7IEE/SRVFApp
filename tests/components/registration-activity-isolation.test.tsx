import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import RegisterPage from '@/features/activities/RegisterPage';
import { ApiError } from '@/api/errors';
import { act } from 'react';

const state = vi.hoisted(() => {
  const qualification = { resultCode: 'pass', unmetRules: [] };
  const position = { id: 'position-1', name: '现场岗位', qualification, attendanceRoleCode: 'member' };
  const session = {
    id: 'session-1',
    name: '上午场次',
    positions: [position],
    qualification,
    startAt: '2030-01-01T02:00:00Z',
    endAt: '2030-01-01T03:00:00Z',
    locationText: '现场',
  };
  const activity = {
    title: '合成活动',
    qualification,
    sessions: [session],
    requiresInsurance: true,
    myInvitations: [
      {
        invitationId: 'invitation-1',
        sessionId: 'session-1',
        positionId: 'position-1',
        status: 'pending',
        expiresAt: '2031-01-01T00:00:00Z',
      },
    ],
    publicRegistrationOpen: true,
    startAt: session.startAt,
    endAt: session.endAt,
    formVersion: 1,
    registrationForm: { version: 1,
      fields: [
        { fieldCode: 'note', label: '报名备注', typeCode: 'short_text', required: true, sortOrder: 1 },
        { fieldCode: 'proof', label: '报名附件', typeCode: 'file', required: true, sortOrder: 2 },
      ],
    },
  };
  return {
    activity,
    registration: null as { myRegistrationId: string; myRegistrationStatusCode: string } | null,
    submit: vi.fn(),
    accept: vi.fn(),
    access: {} as Record<string, unknown>,
    read: vi.fn(),
    create: vi.fn(),
    upload: vi.fn(),
    insuranceSave: vi.fn(),
    userId: 'user-1',
  };
});
vi.mock('@/auth/session', () => ({ useMe: () => ({ userId: state.userId }) }));
vi.mock('@/features/activities/api', async () => {
  const { useQuery } = await import('@tanstack/react-query');
  return {
    readRegistrationActivity: state.read,
    activityKeys: { detail: (id: string) => ['activities', 'detail', id], insurance: (activityId: string) => ['activities', 'insurance', activityId] },
    useActivityDetail: (id: string) => useQuery({
      queryKey: ['activities', 'detail', id],
      initialData: { ...state.activity, ...state.access, title: id },
      enabled: false,
    }),
    useMyActivity: () => ({ data: state.registration }),
    useActivityPositions: () => ({ data: [] }),
    useRegistrationInsurance: () => ({ data: { eligible: false } }),
    useSubmitRegistration: () => ({ mutate: state.submit }),
    useAcceptInvitation: () => ({ mutate: state.accept }),
    useCreateUploadSession: () => ({ mutateAsync: state.create }),
    useUploadRegistrationFile: () => ({ mutateAsync: state.upload }),
  };
});
vi.mock('@/features/ledger/InsurancesPage', () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <div>
      <h2>保险覆盖页</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          state.insuranceSave();
        }}
      >
        <button type="submit">保存保险</button>
      </form>
      <button type="button" onClick={onClose}>
        返回报名
      </button>
    </div>
  ),
}));

const pendingInvitation = { ...state.activity.myInvitations[0] };

beforeEach(() => {
  state.activity.myInvitations = [{ ...pendingInvitation }];
  state.registration = null;
  state.submit.mockReset();
  state.accept.mockReset();
  state.insuranceSave.mockReset();
  state.upload.mockReset();
  state.access = {};
  state.read.mockReset();
  state.create.mockReset();
  state.create.mockResolvedValue({ id: 'upload-1', token: 'secret', formVersion: 1, expiresAt: '2031-01-01T00:00:00Z' });
  state.userId = 'user-1';
  document.body.style.overflow = '';
});
afterEach(cleanup);

function mount(path = '/activities/activity-1/register') {
  const router = createMemoryRouter(
    [{ path: '/activities/:activityId/register', element: <RegisterPage /> }],
    { initialEntries: [path] },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

it('必填校验后显示最近的选文件错误，并支持重试、移除和重新上传', async () => {
  state.upload.mockRejectedValueOnce(new ApiError({ code: 0, status: 0, message: '' }));
  state.upload.mockResolvedValueOnce({ originalName: '附件.pdf', size: 3 });
  state.upload.mockResolvedValueOnce({ originalName: '替换.pdf', size: 3 });
  state.create.mockResolvedValueOnce({ id: 'first-attempt', token: 'test-token', formVersion: 1, expiresAt: '2031-01-01T00:00:00Z' });
  state.create.mockResolvedValueOnce({ id: 'first-upload', token: 'test-token', formVersion: 1, expiresAt: '2031-01-01T00:00:00Z' });
  state.create.mockResolvedValueOnce({ id: 'replacement', token: 'test-token', formVersion: 1, expiresAt: '2031-01-01T00:00:00Z' });
  const router = mount();
  const submit = () => fireEvent.click(screen.getByRole('button', { name: '提交报名' }));
  const pick = (file: File) =>
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
  const missing = '请上传「报名附件」';
  const formatError = /JPEG \/ PNG \/ WebP \/ PDF(?: 文件)?$/;
  const sizeError = '请选择不超过 10 MB 的文件';
  const pdf = new File(['abc'], '附件.pdf', { type: 'application/pdf' });
  fireEvent.change(screen.getByLabelText(/报名备注/), { target: { value: '测试备注' } });
  fireEvent.click(screen.getByLabelText(/上午场次/));
  fireEvent.click(screen.getByLabelText(/现场岗位/));
  const formSection = screen.getByLabelText(/报名备注/).closest('.scroll-mt-16')!;
  Object.defineProperty(formSection, 'scrollIntoView', { value: vi.fn() });

  submit();
  expect(screen.getByText(missing)).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('还有必填项没有完成');
  pick(new File(['abc'], '附件.txt', { type: 'text/plain' }));
  expect(screen.getByText(formatError)).toBeInTheDocument();
  expect(screen.queryByText(missing)).not.toBeInTheDocument();
  pick(new File([new Uint8Array(10 * 1024 * 1024 + 1)], '大附件.pdf', { type: 'application/pdf' }));
  expect(screen.queryByText(formatError)).not.toBeInTheDocument();
  submit();
  expect(screen.getByText(sizeError)).toBeInTheDocument();
  expect(state.create).not.toHaveBeenCalled();
  expect(state.upload).not.toHaveBeenCalled();
  expect(state.submit).not.toHaveBeenCalled();

  pick(pdf);
  const networkError = '网络连接失败，请检查网络后重试';
  expect(await screen.findByText(networkError)).toBeInTheDocument();
  expect(screen.queryByText(missing)).not.toBeInTheDocument();
  expect(screen.queryByText(sizeError)).not.toBeInTheDocument();
  expect(state.upload).toHaveBeenCalledOnce();
  pick(pdf);
  await screen.findByText('附件.pdf');
  expect(screen.queryByText(networkError)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '移除「报名附件」的附件' }));
  submit();
  expect(screen.getByText(missing)).toBeInTheDocument();
  expect(state.submit).not.toHaveBeenCalled();

  pick(new File(['abc'], '替换.pdf', { type: 'application/pdf' }));
  await screen.findByText('替换.pdf');
  submit();
  expect(screen.queryByText('还有必填项没有完成')).not.toBeInTheDocument();
  expect(state.submit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      answers: expect.arrayContaining([{ fieldCode: 'proof', uploadSessionId: 'replacement' }]),
    }),
    expect.anything(),
  );
  router.dispose();
});

describe('报名期间查看保险', () => {
  it('QA: 活动变更后不保留另一活动的报名备注', async () => {
    const router = mount();
    fireEvent.change(screen.getByLabelText(/报名备注/), { target: { value: '仅供活动 A 的备注' } });
    await act(() => router.navigate('/activities/activity-2/register'));
    expect(screen.getByRole('heading', { name: 'activity-2' })).toBeInTheDocument();
    expect(screen.getByLabelText(/报名备注/)).toHaveValue('');
    router.dispose();
  });
  it('活动切换时关闭保险弹层并清除旧表单', async () => {
    const router = mount();
    fireEvent.change(screen.getByLabelText(/报名备注/), { target: { value: '旧活动备注' } });
    fireEvent.click(screen.getByRole('button', { name: '去我的保险' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await act(() => router.navigate('/activities/activity-2/register'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe('');
    expect(screen.getByLabelText(/报名备注/)).toHaveValue('');
    router.dispose();
  });
  it('离开活动时尚未创建完的附件会话不得继续上传', async () => {
    let finish!: (value: { id: string; token: string }) => void;
    state.create.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const router = mount();
    fireEvent.change(document.querySelector('input[type=file]')!, {
      target: { files: [new File(['abc'], '旧活动.pdf', { type: 'application/pdf' })] },
    });
    await waitFor(() => expect(state.create).toHaveBeenCalledOnce());
    await act(() => router.navigate('/activities/activity-2/register'));
    await act(async () => {
      finish({ id: 'old-upload', token: 'secret' });
    });
    expect(state.upload).not.toHaveBeenCalled();
    expect(screen.queryByText('旧活动.pdf')).not.toBeInTheDocument();
    router.dispose();
  });
  it('离开活动时上传结果不可落入新活动表单', async () => {
    let finish!: (value: { originalName: string; size: number }) => void;
    state.upload.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const router = mount();
    fireEvent.change(document.querySelector('input[type=file]')!, {
      target: { files: [new File(['abc'], '旧活动.pdf', { type: 'application/pdf' })] },
    });
    await waitFor(() => expect(state.upload).toHaveBeenCalledOnce());
    await act(() => router.navigate('/activities/activity-2/register'));
    await act(async () => {
      finish({ originalName: '旧活动.pdf', size: 3 });
    });
    expect(screen.queryByText('旧活动.pdf')).not.toBeInTheDocument();
    router.dispose();
  });
  it('同一路由切换登录身份时不保留上一账号内容或弹层', async () => {
    const router = mount();
    fireEvent.change(screen.getByLabelText(/报名备注/), { target: { value: '上一账号' } });
    fireEvent.click(screen.getByRole('button', { name: '去我的保险' }));
    state.userId = 'user-2';
    await act(() => router.navigate('/activities/activity-1/register?refresh=1'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/报名备注/)).toHaveValue('');
    router.dispose();
  });
  it('保留文字、场次岗位和已上传附件，保险保存不会误提交报名', async () => {
    state.upload.mockResolvedValue({ originalName: '附件.pdf', size: 3 });
    const router = mount();
    fireEvent.change(screen.getByLabelText(/报名备注/), { target: { value: '测试备注' } });
    fireEvent.click(screen.getByLabelText(/上午场次/));
    fireEvent.click(screen.getByLabelText(/现场岗位/));
    const file = new File(['abc'], '附件.pdf', { type: 'application/pdf' });
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
    await screen.findByText('附件.pdf');
    fireEvent.click(screen.getByRole('button', { name: '去我的保险' }));
    const dialog = screen.getByRole('dialog', { name: '我的保险' });
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.click(within(dialog).getByRole('button', { name: '保存保险' }));
    expect(state.insuranceSave).toHaveBeenCalledOnce();
    expect(state.submit).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '返回报名' }));
    expect(document.body.style.overflow).toBe('');
    expect(screen.getByLabelText(/报名备注/)).toHaveValue('测试备注');
    expect(screen.getByLabelText(/上午场次/)).toBeChecked();
    expect(screen.getByLabelText(/现场岗位/)).toBeChecked();
    expect(screen.getByText('附件.pdf')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '提交报名' }));
    expect(state.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        answers: expect.arrayContaining([
          { fieldCode: 'note', value: '测试备注' },
          { fieldCode: 'proof', uploadSessionId: 'upload-1' },
        ]),
        preferences: [{ sessionId: 'session-1', positionIds: ['position-1'] }],
      }),
      expect.anything(),
    );
    router.dispose();
  });

  it('上传中打开保险，完成上传后关闭页面仍保留附件和邀请范围', async () => {
    let finish!: (result: { originalName: string; size: number }) => void;
    state.upload.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const router = mount('/activities/activity-1/register?invitation=invitation-1');
    fireEvent.change(document.querySelector('input[type=file]')!, {
      target: { files: [new File(['abc'], '进行中.pdf', { type: 'application/pdf' })] },
    });
    await waitFor(() => expect(state.upload).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: '去我的保险' }));
    finish({ originalName: '进行中.pdf', size: 3 });
    await screen.findByText('进行中.pdf');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '返回报名' }));
    expect(screen.getByText('进行中.pdf')).toBeInTheDocument();
    expect(screen.getByLabelText(/上午场次/)).toBeChecked();
    expect(screen.getByLabelText(/现场岗位/)).toBeChecked();
    expect(router.state.location.search).toBe('?invitation=invitation-1');
    expect(state.accept).not.toHaveBeenCalled();
    router.dispose();
  });
});


describe('受邀报名的回读状态', () => {
  const invitationUrl = '/activities/activity-1/register?invitation=invitation-1';

  it('已接受的邀请即使超过原有效期也显示已接受和本人报名入口', async () => {
    state.activity.myInvitations[0] = { ...pendingInvitation, status: 'accepted', expiresAt: '2000-01-01T00:00:00Z' };
    state.registration = { myRegistrationId: 'existing-registration', myRegistrationStatusCode: 'pass' };
    const router = mount(invitationUrl);
    expect(await screen.findByText('邀请已接受')).toBeVisible();
    expect(screen.getByRole('link', { name: '查看报名' })).toHaveAttribute('href', '/my/registrations/existing-registration');
    expect(screen.queryByText('邀请已失效')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '接受邀请并提交报名' })).not.toBeInTheDocument();
    expect(state.accept).not.toHaveBeenCalled();
    router.dispose();
  });

  it.each([
    ['已撤回', [{ ...pendingInvitation, status: 'revoked' }]],
    ['未接受且已过期', [{ ...pendingInvitation, expiresAt: '2000-01-01T00:00:00Z' }]],
    ['未返回该邀请', []],
  ])('%s 的邀请依然不可接受', async (_, invitations) => {
    state.activity.myInvitations = invitations;
    const router = mount(invitationUrl);
    expect(await screen.findByText('邀请已失效')).toBeVisible();
    expect(screen.queryByText('邀请已接受')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '接受邀请并提交报名' })).not.toBeInTheDocument();
    expect(state.accept).not.toHaveBeenCalled();
    router.dispose();
  });
});

describe('附件只用于本人核对过的报名表', () => {
  const pdf = new File(['content'], '本人材料.pdf', { type: 'application/pdf' });
  const session = (version: number) => ({
    id: 'session-' + version, token: 'test-token', formVersion: version, expiresAt: '2031-01-01T00:00:00Z',
  });
  const select = () => fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [pdf] } });
  const expired = new ApiError({ status: 404, code: 13001, message: '已失效' });

  it.each([
    { visibilityCode: 'invitation', registrationMode: 'open_apply' },
    { registrationMode: 'invitation_only' },
    { registrationMode: 'admin_only' },
    { registrationMode: 'paused' },
  ])('保留开放标记时也核对自报入口和直达权限 %o', async (access) => {
    state.access = access;
    const router = mount();
    expect(await screen.findByText('当前不能报名')).toBeVisible();
    expect(document.querySelector('input[type=file]')).toBeNull();
    expect(state.submit).not.toHaveBeenCalled();
    expect(state.create).not.toHaveBeenCalled();
    router.dispose();
  });

  it('本人持有有效邀请仍可按该岗位提交，邀请参数为空不能转成自报', async () => {
    state.access = { publicRegistrationOpen: false, visibilityCode: 'department', registrationMode: 'open_apply' };
    const router = mount('/activities/activity-1/register?invitation=invitation-1');
    expect(await screen.findByRole('button', { name: '接受邀请并提交报名' })).toBeEnabled();
    expect(screen.getByLabelText(/现场岗位/)).toBeChecked();
    await act(() => router.navigate('/activities/activity-1/register?invitation='));
    expect(await screen.findByText('邀请已失效')).toBeVisible();
    expect(state.submit).not.toHaveBeenCalled();
    router.dispose();
  });

  it.each(['首建', '重开'])('%s拿到其他版本时不发送文件或报名', async (step) => {
    if (step === '重开') {
      state.create.mockResolvedValueOnce(session(1));
      state.upload.mockRejectedValueOnce(expired);
      state.read.mockResolvedValueOnce(state.activity);
    }
    state.create.mockResolvedValueOnce(session(2));
    const router = mount();
    select();
    await screen.findByRole('button', { name: '重新核对报名表' });
    expect(state.upload).toHaveBeenCalledTimes(step === '重开' ? 1 : 0);
    expect(screen.getByRole('button', { name: '提交报名' })).toBeDisabled();
    expect(state.submit).not.toHaveBeenCalled();
    router.dispose();
  });

  it.each(['撤邀', '暂停', '截止', '换题', '失去资格', '换人'])('会话失效时先核对，%s后不再开会话', async (cause) => {
    state.upload.mockRejectedValueOnce(expired);
    const latest = structuredClone(state.activity);
    if (cause === '撤邀') latest.myInvitations = [];
    if (cause === '暂停') Object.assign(latest, { registrationMode: 'paused' });
    if (cause === '截止') Object.assign(latest, { registrationDeadline: '2020-01-01T00:00:00Z' });
    if (cause === '换题') latest.registrationForm.fields[1].label = '另一份材料';
    if (cause === '失去资格') latest.qualification.resultCode = 'fail';
    state.read.mockResolvedValueOnce(cause === '换人' ? null : latest);
    const router = mount('/activities/activity-1/register?invitation=invitation-1');
    select();
    await waitFor(() => expect(state.read).toHaveBeenCalledOnce());
    expect(state.create).toHaveBeenCalledOnce();
    expect(state.upload).toHaveBeenCalledOnce();
    expect(state.accept).not.toHaveBeenCalled();
    router.dispose();
  });

  it('交表时方式变更被拒，原位再点不能重交或改为接邀', async () => {
    state.upload.mockResolvedValue({ originalName: pdf.name, size: pdf.size });
    const router = mount();
    fireEvent.click(screen.getByLabelText(/上午场次/));
    fireEvent.click(screen.getByLabelText(/现场岗位/));
    fireEvent.change(screen.getByLabelText(/报名备注/), { target: { value: '自报材料' } });
    select();
    await screen.findByText(pdf.name);
    const submit = screen.getByRole('button', { name: '提交报名' });
    fireEvent.click(submit);
    act(() => state.submit.mock.calls[0][1].onError(new ApiError({ code: 20120, status: 409, message: '活动未开放报名' })));
    expect(screen.getByRole('status')).toHaveFocus();
    expect(screen.getByRole('button', { name: '返回活动详情' })).toBeEnabled();
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    fireEvent.submit(submit.closest('form')!);
    expect(screen.getByLabelText(/上午场次/)).toBeChecked();
    expect(screen.getByLabelText(/上午场次/)).toBeDisabled();
    expect(state.submit).toHaveBeenCalledOnce();
    expect(state.accept).not.toHaveBeenCalled();
    expect(state.upload).toHaveBeenCalledOnce();
    router.dispose();
  });

  it('同版只重开一次，交表遇 21036 后等本人核对新版，保留原题输入', async () => {
    state.upload.mockRejectedValueOnce(expired).mockResolvedValue({ originalName: pdf.name, size: pdf.size });
    state.read.mockResolvedValueOnce(state.activity);
    const router = mount('/activities/activity-1/register?invitation=invitation-1');
    fireEvent.change(screen.getByLabelText(/报名备注/), { target: { value: '带安全绳' } });
    select();
    await screen.findByText(pdf.name);
    expect(state.create).toHaveBeenCalledTimes(2);
    expect(state.read).toHaveBeenCalledOnce();
    const submit = screen.getByRole('button', { name: '接受邀请并提交报名' });
    fireEvent.click(submit);
    expect(state.accept).toHaveBeenCalledOnce();
    act(() => state.accept.mock.calls[0][1].onError(new ApiError({ code: 21036, status: 409, message: '换表' })));
    expect(submit).toBeDisabled();
    expect(screen.queryByText(pdf.name)).not.toBeInTheDocument();
    const retry = screen.getByRole('button', { name: '重新核对报名表' });
    state.read.mockResolvedValueOnce(state.activity);
    fireEvent.click(retry);
    await screen.findByText('暂时读不到新版报名表，请稍后再核对。');
    expect(submit).toBeDisabled();
    const next = structuredClone(state.activity);
    next.registrationForm.version = next.formVersion = 2;
    next.registrationForm.fields[1].label = '新附件';
    state.read.mockResolvedValueOnce(next);
    fireEvent.click(retry);
    await screen.findByText('新附件');
    expect(screen.getByLabelText(/报名备注/)).toHaveValue('带安全绳');
    expect(screen.getByLabelText(/现场岗位/)).toBeChecked();
    expect(state.accept).toHaveBeenCalledOnce();
    expect(state.submit).not.toHaveBeenCalled();
    router.dispose();
  });
});
