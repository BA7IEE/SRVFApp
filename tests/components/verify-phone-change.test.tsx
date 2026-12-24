import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import { useSettings } from '@/api/settings';
import VerifyPhoneChangePage from '@/features/auth/VerifyPhoneChangePage';

const source = useSettings.getState().source;
const request = () => vi.spyOn(api.auth, 'AuthControllerVerifyMemberPhoneChange');
const mount = (data: 'real' | 'mock' = 'real') => {
  useSettings.setState({ source: data });
  render(<MemoryRouter><VerifyPhoneChangePage /></MemoryRouter>);
};
const fill = () => {
  const body = { memberNo: '00123', phone: '139' + '0'.repeat(8), code: '2'.repeat(6) };
  for (const [label, value] of [['队员编号', body.memberNo], ['新登录手机号', body.phone], ['换号验证码', body.code]]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  return body;
};
afterEach(() => { cleanup(); vi.restoreAllMocks(); useSettings.setState({ source }); });

it('本人输入完整编号、号码与验证码，连点只核验一次，不代替管理员提交', async () => {
  const send = request().mockResolvedValue({ code: 0, message: 'ok', data: null });
  mount();
  const submit = screen.getByRole('button', { name: '本人确认使用新号码' });
  expect(submit).toBeDisabled();
  const body = fill();
  expect(screen.getByLabelText('换号验证码')).toHaveAttribute('type', 'password');
  fireEvent.click(submit);
  fireEvent.click(submit);
  expect(await screen.findByText('新号码已核验')).toBeVisible();
  expect(screen.getByText(/请让管理员查询核验结果/)).toBeVisible();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(body);
  expect(document.body.textContent).not.toContain(body.phone);
  expect(screen.queryByLabelText('换号验证码')).not.toBeInTheDocument();
});

it.each([[24010, 400, /核验未通过/], [-1, 0, /先查询核验状态/]] as const)(
  '错误 %s 不泄露账号状态，清空验证码且不重试',
  async (code, status, text) => {
    const send = request().mockRejectedValue(new ApiError({ status, code, message: '原始错误不能透传' }));
    mount();
    fill();
    fireEvent.click(screen.getByRole('button', { name: '本人确认使用新号码' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.getByLabelText('换号验证码')).toHaveValue('');
    expect(send).toHaveBeenCalledTimes(1);
  },
);

it('演示模式完全没有收集验证码的输入框', () => {
  const send = request();
  mount('mock');
  expect(screen.getByText(/演示数据不支持/)).toBeVisible();
  expect(screen.queryByLabelText('换号验证码')).not.toBeInTheDocument();
  expect(send).not.toHaveBeenCalled();
});
it('从账号页核验成功后返回账号页，不误导仍有登录态的队员', async () => {
  useSettings.setState({ source: 'real' });
  request().mockResolvedValue({ code: 0, message: 'ok', data: null });
  render(
    <MemoryRouter initialEntries={[{ pathname: '/phone-change', state: { fromAccount: true } }]}>
      <VerifyPhoneChangePage />
    </MemoryRouter>,
  );
  fill();
  fireEvent.click(screen.getByRole('button', { name: '本人确认使用新号码' }));
  expect(await screen.findByRole('link', { name: '返回账号页' })).toHaveAttribute('href', '/me/account');
});
