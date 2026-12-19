import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import AccountPage from '@/features/me/AccountPage';
import { queryClient } from '@/api/query';
import { ApiError } from '@/api/errors';

const calls = vi.hoisted(() => ({
  account: vi.fn(),
  bind: vi.fn(),
  step: vi.fn(),
  send: vi.fn(),
}));

vi.mock('@/api/client', () => ({
  api: {
    app: {
      AppMeControllerGetMeAccount: calls.account,
      AppMeControllerBindMyPhone: calls.bind,
      AppMeControllerSendMyPhoneCode: calls.send,
      AppMeControllerGetMyAvatar: async () => ({ data: { accessUrl: null } }),
      AppMeControllerGetMyWechat: async () => ({ data: { bound: false } }),
      AppMeControllerGetMyWecom: async () => ({ data: { bound: false } }),
    },
    auth: { AuthControllerStepUpWithPassword: calls.step },
  },
}));

const account = (phoneMasked: string | null, phoneVerified: boolean) => ({
  data: { username: '合成队员', canUseApp: true, status: 'ACTIVE', phoneMasked, phoneVerified },
});
const phoneButton = () => screen.findByRole('button', { name: /^手机号/ });
const another = '139' + '0'.repeat(4) + '4444';

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { ...queryClient.getDefaultOptions().queries, retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/me/account']}>
        <AccountPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openForm() {
  calls.step.mockImplementation(async () => ({ data: { stepUpToken: crypto.randomUUID() } }));
  fireEvent.click(await phoneButton());
  const panel = within(screen.getByRole('dialog'));
  fireEvent.change(panel.getByLabelText('当前密码'), { target: { value: 'test1234' } });
  fireEvent.click(panel.getByRole('button', { name: '验证身份' }));
  fireEvent.change(await panel.findByLabelText('新手机号'), { target: { value: another } });
  fireEvent.change(panel.getByLabelText('验证码'), { target: { value: '123456' } });
  return panel;
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('首次绑定以后重新读取账号，清楚地区分服务端已验证的号码和本地输入', async () => {
  calls.account.mockResolvedValue(account(null, false));
  calls.bind.mockImplementation(async () => {
    calls.account.mockResolvedValue(account('139****4444', true));
    return { data: { phone: another } };
  });
  show();
  const button = await phoneButton();
  expect(button).toHaveTextContent('未绑定');
  const panel = await openForm();
  fireEvent.click(panel.getByRole('button', { name: '绑定手机号' }));
  await waitFor(() => expect(button).toHaveTextContent('139****4444'));
  expect(button).toHaveTextContent('已验证');
  expect(button).not.toHaveTextContent(another);
  expect(calls.account).toHaveBeenCalledTimes(2);
  expect(calls.bind).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('换绑只依赖本人账号回读结果，不拿表单或写回执冒充绑定状态', async () => {
  calls.account.mockResolvedValue(account('138****2222', true));
  calls.bind.mockImplementation(async () => {
    calls.account.mockResolvedValue(account('137****6666', false));
    return { data: { phone: another } };
  });
  show();
  const button = await phoneButton();
  expect(button).toHaveTextContent('138****2222');
  const panel = await openForm();
  fireEvent.click(panel.getByRole('button', { name: '换绑手机号' }));
  await waitFor(() => expect(button).toHaveTextContent('137****6666'));
  expect(button).toHaveTextContent('未验证');
  expect(button).not.toHaveTextContent('138****2222');
  expect(button).not.toHaveTextContent('4444');
});

it('二次验证失效后必须重新验证身份，不重复使用无效证明或验证码', async () => {
  calls.account.mockResolvedValue(account('138****2222', true));
  calls.bind.mockRejectedValue(new ApiError({ status: 401, code: 10008, message: 'invalid' }));
  show();
  const panel = await openForm();
  fireEvent.click(panel.getByRole('button', { name: '换绑手机号' }));
  expect(await panel.findByLabelText('当前密码')).toHaveValue('');
  expect(panel.queryByLabelText('验证码')).not.toBeInTheDocument();
  expect(calls.bind).toHaveBeenCalledOnce();
  expect(calls.send).not.toHaveBeenCalled();
  expect(await phoneButton()).toHaveTextContent('138****2222');
  fireEvent.change(panel.getByLabelText('当前密码'), { target: { value: 'test1234' } });
  fireEvent.click(panel.getByRole('button', { name: '验证身份' }));
  expect(await panel.findByLabelText('验证码')).toHaveValue('');
  expect(panel.getByLabelText('新手机号')).toHaveValue(another);
  expect(calls.step).toHaveBeenCalledTimes(2);
  expect(calls.bind).toHaveBeenCalledOnce();
  const renewed = await calls.step.mock.results[1].value;
  expect(renewed.data.stepUpToken).not.toBe(calls.bind.mock.calls[0][0].stepUpToken);
});

it('验证码失效后清空旧码，保留待验证号码，重新取码不自动提交', async () => {
  calls.account.mockResolvedValue(account('138****2222', true));
  calls.bind.mockRejectedValue(new ApiError({ status: 400, code: 24010, message: '验证码错误或已失效' }));
  calls.send.mockResolvedValue({ data: { expiresInSeconds: 300 } });
  show();
  const panel = await openForm();
  const save = panel.getByRole('button', { name: '换绑手机号' });
  fireEvent.click(save);
  await waitFor(() => expect(panel.getByLabelText('验证码')).toHaveValue(''));
  expect(panel.getByLabelText('新手机号')).toHaveValue(another);
  expect(save).toBeDisabled();
  fireEvent.click(panel.getByRole('button', { name: '获取验证码' }));
  await waitFor(() => expect(calls.send).toHaveBeenCalledOnce());
  expect(calls.bind).toHaveBeenCalledOnce();
});
it('换绑写入已确认而本人资料还在刷新时不能再次提交同一笔', async () => {
  calls.account.mockResolvedValue(account('138****2222', true));
  let finish!: (reply: ReturnType<typeof account>) => void;
  const reading = new Promise<ReturnType<typeof account>>((resolve) => { finish = resolve; });
  calls.bind.mockImplementation(async () => {
    calls.account.mockReturnValue(reading);
    return { data: { phone: another } };
  });
  show();
  const button = await phoneButton();
  const panel = await openForm();
  const submit = panel.getByRole('button', { name: '换绑手机号' });
  fireEvent.click(submit);
  await waitFor(() => expect(calls.account).toHaveBeenCalledTimes(2));
  expect(submit).toBeDisabled();
  fireEvent.click(submit);
  expect(calls.bind).toHaveBeenCalledOnce();
  finish(account('137****6666', true));
  await waitFor(() => expect(button).toHaveTextContent('137****6666'));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('本人账号读回的掩码格式异常时不把完整号码显示在列表', async () => {
  calls.account.mockResolvedValue(account(another, true));
  show();
  const button = await phoneButton();
  expect(button).not.toHaveTextContent(another);
  expect(button).toHaveTextContent('暂时无法确认绑定状态');
});
