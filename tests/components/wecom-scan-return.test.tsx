import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import WecomCallbackPage from '@/features/auth/WecomCallbackPage';
import LoginPage from '@/features/auth/LoginPage';
import ResetPasswordPage from '@/features/auth/ResetPasswordPage';
import BindPage from '@/features/auth/BindPage';
import { authBridge } from '@/api/auth-bridge';
import { RequireAuth } from '@/app/AppLayout';
import { captureWecomReturn, clearWecomScanReturn, resumeWecomScan, takeWecomScanFragment, wecomAuthorizeBody, rememberWecomScanReturn, wecomServerReturnPath } from '@/features/auth/wecom-flow';
import type * as WecomFlow from '@/features/auth/wecom-flow';

const state = vi.hoisted(() => ({
  mode: 'token',
  blocked: false, retryBoot: vi.fn(),
  status: 'anonymous',
  result: undefined as undefined | { intent: 'login' | 'bind'; code: string; state: string; returnTo: string; scanGeneration?: string },
  login: vi.fn(), authorize: vi.fn(), open: vi.fn(),
  boot: vi.fn(), password: vi.fn(), sms: vi.fn(),
  adopt: vi.fn(), bind: vi.fn(),
}));

vi.mock('@/api/settings', () => ({
  useSettings: (select: (value: { source: string; sessionMode: string }) => unknown) => select({ source: 'real', sessionMode: state.mode }),
  getSettings: () => ({ source: 'real', sessionMode: state.mode }),
  lockRuntimeSettings: vi.fn(),
  showDataSourceSettings: false,
}));
vi.mock('@/auth/session', () => ({
  useSession: Object.assign((select: (value: Record<string, unknown>) => unknown) => select({
    status: state.status, bootError: state.blocked ? '同步等待超时' : null,
    bootRetryable: state.blocked, bootSyncBlocked: state.blocked, boot: state.boot, retryBoot: state.retryBoot,
    loginWithWecom: state.login, loginWithPassword: state.password, loginWithSms: state.sms,
    adoptSession: state.adopt,
  }), { getState: () => ({ status: state.status }) }),
  useSessionStatus: () => 'anonymous',
  useMe: () => null,
}));
vi.mock('@/api/client', () => ({ api: { auth: {
  AuthControllerAuthorizeWecomLogin: state.authorize,
  AuthControllerAuthorizeWecomBindSelf: state.authorize,
  AuthControllerBindWecom: state.bind,
} } }));
vi.mock('@/features/auth/wecom-flow', async (importOriginal) => ({
  ...(await importOriginal<typeof WecomFlow>()),
  takeWecomReturn: () => state.result,
  claimWecomAutoLogin: () => /wxwork/.test(navigator.userAgent),
  openWecom: state.open,
}));

function BindDestination() {
  const location = useLocation();
  const value = location.state as { returnPath?: string } | null;
  return <div data-testid="destination">{value?.returnPath ?? 'missing'}</div>;
}

function LoginDestination() {
  const location = useLocation();
  const value = location.state as { from?: string } | null;
  return <div data-testid="login-destination">{value?.from ?? 'missing'}</div>;
}
function ScanDestination() { const location = useLocation(); return <div data-testid="scan-destination">{location.pathname}{location.hash}</div>; }

const scanPath = () => `/attendance/scan#v2.cmx1234567890123456789012.${Math.floor((Date.now() + 300_000) / 1000).toString(36)}.${'A'.repeat(22)}`;

const fragmentOf = (path: string) => path.slice('/attendance/scan'.length);
const pendingFragment = () => wecomAuthorizeBody('/attendance/scan').scanFragment;

beforeEach(() => {
  state.blocked = false;
  sessionStorage.clear();
  localStorage.removeItem('srvf.auth.token-generation');
  state.mode = 'token';
  state.status = 'anonymous';
  clearWecomScanReturn();
  state.result = undefined;
  state.authorize.mockResolvedValue({ data: { authorizeUrl: 'https://open.weixin.qq.com/connect/oauth2/authorize?state=x' } });
});
afterEach(() => { cleanup(); clearWecomScanReturn(); sessionStorage.clear(); vi.clearAllMocks(); });

describe('扫码后的企微登录回跳', () => {
  it('启动同步超时保留原扫码入口，不展示扫码内容，不自动跳登录或发起授权', async () => {
    state.mode = 'h5';
    state.blocked = true;
    const target = scanPath();
    render(<MemoryRouter initialEntries={[target]}>
      <Routes>
        <Route element={<RequireAuth />}><Route path="/attendance/scan" element={<ScanDestination />} /></Route>
        <Route path="/login" element={<LoginDestination />} />
      </Routes>
    </MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('同步等待超时');
    expect(screen.queryByTestId('login-destination')).toBeNull();
    expect(document.body.textContent).not.toContain(fragmentOf(target));
    expect(JSON.stringify(sessionStorage)).not.toContain(fragmentOf(target));
    expect(state.authorize).not.toHaveBeenCalled();
    expect(state.retryBoot).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '恢复登录' }));
    expect(state.retryBoot).toHaveBeenCalledOnce();
    expect(state.boot).toHaveBeenCalledOnce();
  });

  it('未登录访问扫码链接时保留片段，登录后才能安全解析', async () => {
    const target = scanPath();
    render(<MemoryRouter initialEntries={[target]}><Routes><Route element={<RequireAuth />}><Route path="/attendance/scan" element={<div>unreachable</div>} /></Route><Route path="/login" element={<LoginDestination />} /></Routes></MemoryRouter>);
    expect(await screen.findByTestId('login-destination')).toHaveTextContent('/attendance/scan');
    expect(screen.getByTestId('login-destination')).not.toHaveTextContent('#v2.');
    expect(pendingFragment()).toBe(fragmentOf(target));
    expect(JSON.stringify(sessionStorage)).not.toContain(fragmentOf(target));
  });
  it('token 会话首次绑定使用本标签原目标', async () => {
    state.mode = 'token';
    const target = scanPath();
    state.result = { intent: 'login', code: 'synthetic-code', state: 'synthetic-state', returnTo: '/attendance/scan', scanGeneration: 'token:' };
    state.login.mockResolvedValue({ bindingRequired: true, bindingTicket: 'synthetic-ticket', returnPath: '/attendance/scan', scanFragment: fragmentOf(target) });
    render(<MemoryRouter initialEntries={['/callback']}><Routes><Route path="/callback" element={<WecomCallbackPage />} /><Route path="/auth/bind" element={<BindDestination />} /></Routes></MemoryRouter>);
    expect(await screen.findByTestId('destination')).toHaveTextContent('/attendance/scan');
    expect(screen.getByTestId('destination')).not.toHaveTextContent('#v2.');
  });

  it('H5 Cookie 会话未绑定时引导账号登录并保留扫码目标', async () => {
    const target = scanPath();
    state.result = { intent: 'login', code: 'synthetic-code', state: 'synthetic-state', returnTo: '/attendance/scan', scanGeneration: 'token:' };
    state.mode = 'h5';
    state.result.scanGeneration = 'closed:cookie';
    state.login.mockResolvedValueOnce({ bindingRequired: true, scanFragment: fragmentOf(target) });
    render(<MemoryRouter initialEntries={['/callback']}><Routes><Route path="/callback" element={<WecomCallbackPage />} /><Route path="/login" element={<LoginDestination />} /></Routes></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: '企业微信还未绑定' })).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('队员账号登录即可返回原页面');
    expect(screen.queryByRole('button', { name: '重新发起授权' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '暂不绑定，用队员账号登录' }));
    expect(await screen.findByTestId('login-destination')).toHaveTextContent('/attendance/scan');
  });

  it('token 模式二次绑定也使用本标签原目标', async () => {
    state.mode = 'token';
    const target = scanPath();
    state.result = { intent: 'bind', code: 'synthetic-code', state: 'synthetic-state', returnTo: '/attendance/scan', scanGeneration: 'token:' };
    state.login.mockResolvedValueOnce({ bindingRequired: true, bindingTicket: 'synthetic-ticket', scanFragment: fragmentOf(target) });
    render(<MemoryRouter initialEntries={['/callback']}><Routes><Route path="/callback" element={<WecomCallbackPage />} /><Route path="/auth/bind" element={<BindDestination />} /></Routes></MemoryRouter>);
    expect(await screen.findByTestId('destination')).toHaveTextContent('/attendance/scan');
    expect(state.login).toHaveBeenCalledWith('synthetic-code', 'synthetic-state', 'token:', true);
  });

  it('旧版未记录身份代次的扫码回跳不交换 code', async () => {
    state.result = { intent: 'bind', code: 'synthetic-code', state: 'synthetic-state', returnTo: '/attendance/scan' };
    render(<MemoryRouter><WecomCallbackPage /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('扫码授权已失效');
    expect(state.login).not.toHaveBeenCalled();
  });

  it('另一标签切号后重试不再发起旧扫码授权', async () => {
    state.result = { intent: 'bind', code: 'synthetic-code', state: 'synthetic-state', returnTo: '/attendance/scan', scanGeneration: 'token:' };
    state.login.mockRejectedValueOnce(new Error('网络断开'));
    render(<MemoryRouter><WecomCallbackPage /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('网络断开');
    localStorage.setItem('srvf.auth.token-generation', 'other-tab');
    fireEvent.click(screen.getByRole('button', { name: '重新发起授权' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('登录状态已变化'));
    expect(state.authorize).not.toHaveBeenCalled();
    expect(state.open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '重新发起授权' }));
    await waitFor(() => expect(state.authorize).toHaveBeenCalledWith({ callbackClient: 'srvf-app', returnPath: '/' }));
  });

  it('绑定页停留期间另一标签切号，不提交绑定或接管会话', async () => {
    rememberWecomScanReturn(scanPath());
    render(<MemoryRouter initialEntries={[{ pathname: '/auth/bind', state: {
      mode: 'wecom', bindingTicket: 'synthetic', returnPath: '/attendance/scan', scanGeneration: 'token:',
    } }]}><BindPage /></MemoryRouter>);
    localStorage.setItem('srvf.auth.token-generation', 'other-tab');
    fireEvent.change(screen.getByLabelText('手机号'), { target: { value: '13800000001' } });
    fireEvent.change(screen.getByLabelText('验证码'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: '绑定企业微信' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('登录状态已变化');
    expect(state.bind).not.toHaveBeenCalled();
    expect(state.adopt).not.toHaveBeenCalled();
    expect(pendingFragment()).toBeUndefined();
  });

  it('第一方授权请求携带扫码片段，回跳地址不携带', async () => {
    const target = scanPath();
    rememberWecomScanReturn(target);
    render(<MemoryRouter initialEntries={[{ pathname: '/login', state: { from: '/attendance/scan' } }]}><LoginPage /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: '企业微信登录' }));
    await waitFor(() => expect(state.authorize).toHaveBeenCalledWith({ callbackClient: 'srvf-app', returnPath: '/attendance/scan', scanFragment: fragmentOf(target) }));
    expect(state.open).toHaveBeenCalledWith(expect.any(String), 'login', '/attendance/scan', 'token:');
  });

  it('断网后重新发起授权仍使用内存片段', async () => {
    const target = scanPath();
    rememberWecomScanReturn(target);
    state.authorize.mockRejectedValueOnce(new Error('网络暂不可用'));
    render(<MemoryRouter initialEntries={[{ pathname: '/login', state: { from: '/attendance/scan' } }]}><LoginPage /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: '企业微信登录' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '企业微信登录' }));
    await waitFor(() => expect(state.open).toHaveBeenCalledWith(expect.any(String), 'login', '/attendance/scan', 'token:'));
    expect(state.authorize).toHaveBeenCalledTimes(2);
    expect(state.authorize).toHaveBeenNthCalledWith(1, { callbackClient: 'srvf-app', returnPath: '/attendance/scan', scanFragment: fragmentOf(target) });
    expect(state.authorize).toHaveBeenNthCalledWith(2, { callbackClient: 'srvf-app', returnPath: '/attendance/scan', scanFragment: fragmentOf(target) });
  });

  it.each(['missing', 'blocked', 'cancelled'])('%s：返回新版，不自动授权或恢复扫码', async (scenario) => {
    vi.stubEnv('BASE_URL', '/h5/srvfapp/');
    vi.stubEnv('VITE_HASH_ROUTER', 'true');
    const flow = await vi.importActual<typeof WecomFlow>('@/features/auth/wecom-flow');
    const key = 'srvf.app.wecom.intent';
    if (scenario === 'cancelled') {
      sessionStorage.setItem(key, JSON.stringify({ intent: 'login', state: 'oauth-state' }));
    }
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('wxwork');
    const read = scenario === 'blocked'
      ? vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => { throw new Error('storage blocked'); })
      : undefined;
    try {
      const query = scenario === 'cancelled' ? '' : 'code=oauth-code&state=oauth-state';
      history.replaceState(null, '', '/h5/srvfapp/#/wecom-return?' + query);
      captureWecomReturn();
      expect(location.pathname + location.search + location.hash).toBe('/h5/srvfapp/#/auth/wecom/callback');
      expect(flow.takeWecomReturn()).toBeUndefined();
      expect(sessionStorage.getItem(key)).toBeNull();
      render(<MemoryRouter initialEntries={['/callback']}><Routes>
        <Route path="/callback" element={<WecomCallbackPage />} />
        <Route path="/login" element={<LoginPage />} />
      </Routes></MemoryRouter>);
      const feedback = await screen.findByRole('alert');
      expect(feedback).toHaveTextContent('登录时，请返回队员端重新登录');
      expect(feedback).toHaveTextContent('绑定时，请回到「我的 → 账号与安全」重新发起');
      expect(feedback).toHaveTextContent('扫码考勤时，请关闭本页，重新扫描负责人展示的最新二维码');
      expect(screen.queryByRole('button', { name: '重新发起授权' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '返回新版队员端' }));
      expect(await screen.findByRole('button', { name: '企业微信登录' })).toBeInTheDocument();
      expect(state.login).not.toHaveBeenCalled();
      expect(state.authorize).not.toHaveBeenCalled();
      expect(takeWecomScanFragment()).toBeUndefined();
    } finally {
      read?.mockRestore();
      ua.mockRestore();
      vi.unstubAllEnvs();
      history.replaceState(null, '', '/');
    }
  });

  it('通知授权失败后重试保留通知地址和筛选参数', async () => {
    const target = '/notifications/demo-message?source=notice';
    state.result = { intent: 'login', code: 'synthetic-code', state: 'synthetic-state', returnTo: target };
    state.login.mockRejectedValueOnce(new Error('网络断开'));
    render(<MemoryRouter><WecomCallbackPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: '重新发起授权' }));
    await waitFor(() => expect(state.authorize).toHaveBeenCalledWith({ callbackClient: 'srvf-app', returnPath: target }));
    expect(state.open).toHaveBeenCalledWith(expect.any(String), 'login', target);
  });

  it.each(['返回登录', '返回'])('通知深链经找回密码后可用%s回到原登录目标', async (label) => {
    const target = '/notifications/demo-message?source=notice';
    function LoginWithProbe() { return <><LoginDestination /><LoginPage /></>; }
    render(<MemoryRouter initialEntries={[{ pathname: '/login', state: { from: target } }]}><Routes>
      <Route path="/login" element={<LoginWithProbe />} />
      <Route path="/forgot-password" element={<ResetPasswordPage />} />
    </Routes></MemoryRouter>);
    fireEvent.click(screen.getByRole('link', { name: '忘记密码' }));
    fireEvent.click(label === '返回' ? screen.getByRole('button', { name: label }) : screen.getByRole('link', { name: label }));
    expect(await screen.findByTestId('login-destination')).toHaveTextContent(target);
  });

  it('短码只留当前标签且能清除，失效后不恢复', () => {
    const target = scanPath();
    rememberWecomScanReturn(target);
    expect(pendingFragment()).toBe(fragmentOf(target));
    expect(JSON.stringify(sessionStorage)).not.toContain(fragmentOf(target));
    expect(wecomServerReturnPath(target)).toBe('/attendance/scan');
    clearWecomScanReturn();
    expect(pendingFragment()).toBeUndefined();
    rememberWecomScanReturn('/attendance/scan#v2.cmx1234567890123456789012.1.' + 'A'.repeat(22));
    expect(pendingFragment()).toBeUndefined();
  });
  it('密码登录后经干净路由恢复一次，后续切换身份作废', async () => {
    const target = scanPath();
    rememberWecomScanReturn(target);
    state.password.mockImplementationOnce(async () => { state.status = 'authenticated'; });
    render(<MemoryRouter initialEntries={[{ pathname: '/login', state: { from: '/attendance/scan' } }]}><Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/attendance/scan" element={<ScanDestination />} />
    </Routes></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('账号'), { target: { value: 'synthetic' } });
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'not-a-secret' } });
    fireEvent.click(screen.getByRole('button', { name: '登录' }));
    expect(await screen.findByTestId('scan-destination')).toHaveTextContent(/^\/attendance\/scan$/);
    expect(takeWecomScanFragment()?.fragment).toBe(fragmentOf(target));
    expect(takeWecomScanFragment()).toBeUndefined();
    rememberWecomScanReturn(target);
    resumeWecomScan('/attendance/scan');
    authBridge.invalidateIdentity();
    expect(takeWecomScanFragment()).toBeUndefined();
  });

  it('从无扫码内存的 OAuth 回跳用服务端响应恢复一次', async () => {
    const target = scanPath();
    const flow = await vi.importActual<typeof WecomFlow>('@/features/auth/wecom-flow');
    const key = 'srvf.app.wecom.intent';
    sessionStorage.setItem(key, JSON.stringify({ intent: 'login', state: 'oauth-state', returnTo: '/attendance/scan', scanGeneration: 'token:' }));
    history.replaceState(null, '', '/#/wecom-return?code=oauth-code&state=oauth-state');
    captureWecomReturn();
    state.result = flow.takeWecomReturn() as typeof state.result;
    expect(state.result?.returnTo).toBe('/attendance/scan');
    expect(sessionStorage.getItem(key)).toBeNull();
    expect(location.search).toBe('');
    expect(flow.takeWecomReturn()).toBeUndefined();
    state.login.mockResolvedValueOnce({ bindingRequired: false, returnPath: '/attendance/scan', scanFragment: fragmentOf(target) });
    render(<MemoryRouter initialEntries={['/callback']}><Routes>
      <Route path="/callback" element={<WecomCallbackPage />} />
      <Route path="/attendance/scan" element={<ScanDestination />} />
    </Routes></MemoryRouter>);
    expect(await screen.findByTestId('scan-destination')).toHaveTextContent(/^\/attendance\/scan$/);
    expect(JSON.stringify(sessionStorage)).not.toContain(fragmentOf(target));
    expect(takeWecomScanFragment()?.fragment).toBe(fragmentOf(target));
    expect(takeWecomScanFragment()).toBeUndefined();
  });

  it('另一标签的 state 不接收当前 OAuth 回跳', async () => {
    const flow = await vi.importActual<typeof WecomFlow>('@/features/auth/wecom-flow');
    sessionStorage.setItem('srvf.app.wecom.intent', JSON.stringify({ intent: 'login', state: 'tab-b', returnTo: '/attendance/scan' }));
    history.replaceState(null, '', '/auth/wecom/callback?code=unused&state=tab-a');
    captureWecomReturn();
    expect(flow.takeWecomReturn()).toBeUndefined();
    expect(takeWecomScanFragment()).toBeUndefined();
  });

  it('登录停留到短码自然过期后不能恢复扫码目标', () => {
    const start = Date.now();
    rememberWecomScanReturn(scanPath());
    vi.spyOn(Date, 'now').mockReturnValue(start + 301_000);
    expect(pendingFragment()).toBeUndefined();
    vi.restoreAllMocks();
  });
  it.each([false, true])('企微绑定成功后只恢复未过期短码（过期=%s）', async (expired) => {
    const target = scanPath();
    const start = Date.now();
    rememberWecomScanReturn(target);
    if (expired) vi.spyOn(Date, 'now').mockReturnValue(start + 301_000);
    state.bind.mockResolvedValue({ data: {} });
    state.adopt.mockResolvedValue(undefined);
    render(<MemoryRouter initialEntries={[{ pathname: '/auth/bind', state: { mode: 'wecom', bindingTicket: 'synthetic', returnPath: '/attendance/scan' } }]}><Routes>
      <Route path="/auth/bind" element={<BindPage />} /><Route path="/attendance/scan" element={<ScanDestination />} />
    </Routes></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('手机号'), { target: { value: '13800000001' } });
    fireEvent.change(screen.getByLabelText('验证码'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: '绑定企业微信' }));
    expect(await screen.findByTestId('scan-destination')).toHaveTextContent(/^\/attendance\/scan$/);
    expect(takeWecomScanFragment()?.fragment).toBe(expired ? undefined : fragmentOf(target));
    expect(takeWecomScanFragment()).toBeUndefined();
    if (expired) expect(screen.getByTestId('scan-destination')).not.toHaveTextContent('#v2.');
    expect(pendingFragment()).toBeUndefined();
    vi.restoreAllMocks();
  });
  it('binding response after QR expires must not navigate with the expired fragment', async () => {
    const start = Date.now();
    rememberWecomScanReturn(scanPath());
    let finish!: (value: { data: object }) => void;
    state.bind.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    state.adopt.mockResolvedValueOnce(undefined);
    render(<MemoryRouter initialEntries={[{ pathname: '/auth/bind', state: { mode: 'wecom', bindingTicket: 'synthetic', returnPath: '/attendance/scan' } }]}><Routes>
      <Route path="/auth/bind" element={<BindPage />} /><Route path="/attendance/scan" element={<ScanDestination />} />
    </Routes></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('手机号'), { target: { value: '13800000001' } });
    fireEvent.change(screen.getByLabelText('验证码'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: '绑定企业微信' }));
    expect(state.bind).toHaveBeenCalledOnce();
    vi.spyOn(Date, 'now').mockReturnValue(start + 301_000);
    finish({ data: {} });
    try { expect(await screen.findByTestId('scan-destination')).not.toHaveTextContent('#v2.'); }
    finally { vi.restoreAllMocks(); }
  });
  it('绑定请求期间切换账号不得接管旧绑定结果', async () => {
    rememberWecomScanReturn(scanPath());
    let finish!: (value: { data: object }) => void;
    state.bind.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    state.adopt.mockClear();
    render(<MemoryRouter initialEntries={[{ pathname: '/auth/bind', state: { mode: 'wecom', bindingTicket: 'synthetic', returnPath: '/attendance/scan' } }]}><Routes>
      <Route path="/auth/bind" element={<BindPage />} /><Route path="/attendance/scan" element={<ScanDestination />} />
    </Routes></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('手机号'), { target: { value: '13800000001' } });
    fireEvent.change(screen.getByLabelText('验证码'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: '绑定企业微信' }));
    authBridge.invalidateIdentity();
    finish({ data: {} });
    expect(await screen.findByRole('alert')).toHaveTextContent('登录状态已变化');
    expect(state.adopt).not.toHaveBeenCalled();
    expect(pendingFragment()).toBeUndefined();
  });
});

it.each(['back','link'])('绑定页退出经 %s 返回原活动登录，避免企微自动再跳', async (action) => {
  function Destination() {
    const { state: saved } = useLocation();
    return <output>{JSON.stringify(saved)}</output>;
  }
  render(<MemoryRouter initialEntries={[{pathname:'/auth/bind',state:{mode:'wecom',returnPath:'/activities/act-01',bindingTicket:'fixture'}}]}>
    <Routes><Route path="/auth/bind" element={<BindPage />} /><Route path="/login" element={<Destination />} /></Routes>
  </MemoryRouter>);
  fireEvent.click(action==='back' ? screen.getByRole('button',{name:'返回'}) : screen.getByText('返回登录'));
  expect(JSON.parse((await screen.findByRole('status')).textContent ?? '{}')).toEqual({from:'/activities/act-01',skipWecomAutoLogin:true});
});

it('企微授权失败手动返回登录时保留本场，不自动重发', async () => {
  state.result={intent:'login', code:'fixture', state:'fixture',returnTo:'/activities/act-01'};
  state.login.mockRejectedValueOnce(new Error('授权已过期'));
  function Destination() {
    const { state: saved } = useLocation();
    return <output>{JSON.stringify(saved)}</output>;
  }
  render(<MemoryRouter initialEntries={['/auth/wecom/callback']}><Routes>
    <Route path="/auth/wecom/callback" element={<WecomCallbackPage />} />
    <Route path="/login" element={<Destination />} />
  </Routes></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button',{name:'返回登录页'}));
  expect(JSON.parse((await screen.findByRole('status')).textContent ?? '{}')).toEqual({from:'/activities/act-01',skipWecomAutoLogin:true});
});
