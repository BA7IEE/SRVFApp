import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Building2, Eye, EyeOff, KeyRound, Lock, Server, Smartphone, User } from 'lucide-react';
import { api } from '@/api/client';
import { errorMessage } from '@/api/errors';
import { showDataSourceSettings, useSettings } from '@/api/settings';
import { assertScanGeneration, readScanGeneration, ScanIdentityChangedError } from '@/auth/scan-generation';
import { authBridge } from '@/api/auth-bridge';
import { useSession } from '@/auth/session';
import {
  claimWecomAutoLogin,
  clearWecomScanReturn,
  openWecom,
  resumeWecomScan,
  safeWecomPath,
  wecomAuthorizeBody,
} from './wecom-flow';
import { DataSourceSettings } from '@/app/DataSourceSettings';
import { DEMO_PASSWORD, DEMO_SMS_CODE } from '@/mock/demo';
import { Button, Card, Field, IconButton, Input, Segmented, Sheet, Spinner, toast } from '@/ui';

const DEMO_ACCOUNTS = [
  {
    username: 'chenlan',
    name: '陈岚',
    badge: '5 级',
    role: '活动负责人',
    note: '活动管理与收尾',
    accent: 'bg-brand-tint text-navy',
  },
  {
    username: 'linhai',
    name: '林海',
    badge: '3 级',
    role: '正式队员 · 协办',
    note: '报名签到与时长',
    accent: 'bg-ok-tint text-ok-ink',
  },
  {
    username: 'zhoumo',
    name: '周沫',
    badge: '志愿',
    role: '志愿者',
    note: '找活动与入队',
    accent: 'bg-gold-tint text-gold-ink',
  },
  {
    username: 'admin',
    name: 'admin',
    badge: '管理',
    role: '系统管理员',
    note: '验证准入拦截',
    accent: 'bg-surface-3 text-ink-2',
  },
] as const;

export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const skipWecomAutoLogin = location.state?.skipWecomAutoLogin === true;
  const status = useSession((state) => state.status);
  const bootError = useSession((state) => state.bootError);
  const bootRetryable = useSession((state) => state.bootRetryable);
  const boot = useSession((state) => state.boot);
  const retryBoot = useSession((state) => state.retryBoot);
  const loginWithPassword = useSession((state) => state.loginWithPassword);
  const loginWithSms = useSession((state) => state.loginWithSms);
  const source = useSettings((state) => state.source);

  const [mode, setMode] = useState<'password' | 'sms'>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [openingWecom, setOpeningWecom] = useState(false);

  const submitting = useRef(false);
  const mounted = useRef(false);
  const from = safeWecomPath((location.state as { from?: string } | null)?.from);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    void boot();
  }, [boot]);

  useEffect(() => {
    if (status === 'authenticated' && !submitting.current) {
      clearWecomScanReturn();
      navigate(from, { replace: true });
    }
  }, [status, from, navigate]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const signIn = async (login: () => Promise<string | void>) => {
    if (submitting.current) return;
    submitting.current = true;
    await run(async () => {
      try {
        const generation = await login();
        if (mounted.current && useSession.getState().status === 'authenticated') {
          navigate(resumeWecomScan(from, generation || undefined), { replace: true });
        }
      } finally {
        submitting.current = false;
      }
    });
  };

  const submitPassword = (event: FormEvent) => {
    event.preventDefault();
    void signIn(() => loginWithPassword(username.trim(), password));
  };

  const submitSms = (event: FormEvent) => {
    event.preventDefault();
    void signIn(() => loginWithSms(phone.trim(), code.trim()));
  };

  const sendCode = () => {
    void run(async () => {
      await api.auth.AuthControllerSendLoginSmsCode({ phone: phone.trim() });
      setCooldown(60);
      toast.success('验证码已发送', source === 'mock' ? `演示验证码：${DEMO_SMS_CODE}` : '请查收短信');
    });
  };

  const loginWecom = useCallback(async () => {
    setBusy(true);
    setOpeningWecom(true);
    setError(null);
    try {
      const version = authBridge.getIdentityVersion();
      const body = wecomAuthorizeBody(from);
      const scanGeneration = body.returnPath === '/attendance/scan' ? await readScanGeneration() : undefined;
      const { data } = await api.auth.AuthControllerAuthorizeWecomLogin(body);
      await assertScanGeneration(scanGeneration);
      if (
        mounted.current &&
        useSession.getState().status === 'anonymous' &&
        version === authBridge.getIdentityVersion()
      ) {
        openWecom(data.authorizeUrl, 'login', body.returnPath, scanGeneration);
      } else {
        setOpeningWecom(false);
        setBusy(false);
      }
    } catch (reason) {
      if (reason instanceof ScanIdentityChangedError) clearWecomScanReturn();
      setError(errorMessage(reason));
      setOpeningWecom(false);
      setBusy(false);
    }
  }, [from]);

  useEffect(() => {
    if (status === 'anonymous' && !bootError && !skipWecomAutoLogin && claimWecomAutoLogin()) {
      queueMicrotask(() => {
        if (useSession.getState().status === 'anonymous') void loginWecom();
      });
    }
  }, [status, bootError, loginWecom, skipWecomAutoLogin]);

  return (
    <div className="flex min-h-dvh flex-col bg-page pb-[calc(1.5rem+var(--safe-bottom))]">
      {/* 官方盾标深蓝品牌顶栏 */}
      <header className="srvf-hero-surface relative overflow-hidden rounded-b-[28px] px-5 pt-[calc(2.25rem+var(--safe-top))] pb-14 text-white">
        <div className="relative flex items-center gap-3.5">
          <div className="flex size-15 shrink-0 items-center justify-center rounded-[18px] bg-white/96 p-2 shadow-md">
            <img
              src={`${import.meta.env.BASE_URL}logo.svg`}
              alt=""
              width={40}
              height={50}
              className="h-11 w-auto"
            />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium tracking-wider text-white/75">深圳公益救援队</p>
            <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-white">SRVF 队员端</h1>
            <p className="mt-0.5 text-sm text-white/80">备勤报名 · 现场考勤 · 服务记录</p>
          </div>
        </div>
      </header>

      <div className="-mt-8 flex flex-1 flex-col gap-4 px-4">
        <Card className="animate-rise shadow-elevated">
          {bootError && (
            <div role="alert" className="mb-4 rounded-control border border-warn/20 bg-warn-tint p-3.5 text-sm text-warn-ink">
              <p className="font-medium">{bootError}</p>
              {bootRetryable && (
                <>
                  <p className="mt-1">请稍等片刻，再点击“恢复登录”。</p>
                  <Button variant="secondary" size="sm" className="mt-2.5" onClick={() => void retryBoot()}>
                    恢复登录
                  </Button>
                </>
              )}
            </div>
          )}

          <Segmented
            options={[
              { value: 'password', label: '密码登录' },
              { value: 'sms', label: '短信登录' },
            ]}
            value={mode}
            onChange={(value) => {
              setMode(value);
              setError(null);
            }}
            ariaLabel="登录方式"
          />

          {mode === 'password' ? (
            <form className="mt-4 space-y-3.5" onSubmit={submitPassword}>
              <Field label="账号" htmlFor="login-username">
                <div className="relative">
                  <User
                    aria-hidden
                    size={17}
                    className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-3"
                  />
                  <Input
                    id="login-username"
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                    autoComplete="username"
                    autoCapitalize="off"
                    autoCorrect="off"
                    placeholder="请输入用户名"
                    className="pl-10"
                  />
                </div>
              </Field>
              <Field label="密码" htmlFor="login-password">
                <div className="relative">
                  <Lock
                    aria-hidden
                    size={17}
                    className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-3"
                  />
                  <Input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="current-password"
                    placeholder="请输入密码"
                    className="pr-11 pl-10"
                  />
                  <IconButton
                    label={showPassword ? '隐藏密码' : '显示密码'}
                    size="sm"
                    onClick={() => setShowPassword((value) => !value)}
                    className="absolute top-1/2 right-0 -translate-y-1/2"
                  >
                    {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </IconButton>
                </div>
              </Field>
              {error && (
                <p role="alert" className="rounded-control bg-danger-tint px-3 py-2 text-sm font-medium text-danger-ink">
                  {error}
                </p>
              )}
              <Button type="submit" block size="lg" loading={busy} disabled={!username.trim() || !password}>
                登录
              </Button>
            </form>
          ) : (
            <form className="mt-4 space-y-3.5" onSubmit={submitSms}>
              <Field label="手机号" htmlFor="login-phone">
                <div className="relative">
                  <Smartphone
                    aria-hidden
                    size={17}
                    className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-3"
                  />
                  <Input
                    id="login-phone"
                    type="tel"
                    inputMode="tel"
                    value={phone}
                    onChange={(event) => setPhone(event.target.value)}
                    autoComplete="tel"
                    placeholder="11 位手机号"
                    className="pl-10"
                  />
                </div>
              </Field>
              <Field
                label="验证码"
                htmlFor="login-code"
                hint={source === 'mock' ? `演示验证码：${DEMO_SMS_CODE}` : undefined}
              >
                <div className="flex gap-2">
                  <div className="relative min-w-0 flex-1">
                    <KeyRound
                      aria-hidden
                      size={17}
                      className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-3"
                    />
                    <Input
                      id="login-code"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={code}
                      onChange={(event) => setCode(event.target.value)}
                      placeholder="6 位验证码"
                      className="pl-10"
                    />
                  </div>
                  <Button
                    variant="secondary"
                    className="shrink-0"
                    disabled={busy || cooldown > 0 || phone.trim().length < 11}
                    onClick={sendCode}
                  >
                    {cooldown > 0 ? `${cooldown} 秒` : '获取验证码'}
                  </Button>
                </div>
              </Field>
              {error && (
                <p role="alert" className="rounded-control bg-danger-tint px-3 py-2 text-sm font-medium text-danger-ink">
                  {error}
                </p>
              )}
              <Button
                type="submit"
                block
                size="lg"
                loading={busy}
                disabled={phone.trim().length < 11 || code.trim().length < 4}
              >
                登录
              </Button>
            </form>
          )}

          <div className="mt-4 flex items-center gap-3">
            <span aria-hidden className="h-px flex-1 bg-hairline" />
            <span className="text-xs text-ink-3">或通过企微快捷进入</span>
            <span aria-hidden className="h-px flex-1 bg-hairline" />
          </div>

          <div className="mt-3">
            <Button
              variant="secondary"
              block
              icon={<Building2 size={17} className="text-navy" />}
              onClick={() => void loginWecom()}
              disabled={busy}
            >
              企业微信登录
            </Button>
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 text-sm font-medium text-navy">
            <Link to="/phone-change" className="inline-flex min-h-11 items-center">
              核验管理员协助换号
            </Link>
            <Link to="/forgot-password" state={{ from }} className="inline-flex min-h-11 items-center">
              忘记密码
            </Link>
          </div>
        </Card>

        {source === 'mock' && (
          <Card variant="tinted" className="bg-surface/90 shadow-card">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-sm font-semibold text-ink">演示账号一键体验</p>
              <span className="text-xs text-ink-3 tabular">口令 {DEMO_PASSWORD}</span>
            </div>
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              {DEMO_ACCOUNTS.map((account) => (
                <button
                  key={account.username}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setMode('password');
                    setUsername(account.username);
                    setPassword(DEMO_PASSWORD);
                    void signIn(() => loginWithPassword(account.username, DEMO_PASSWORD));
                  }}
                  className="flex items-start gap-2.5 rounded-[14px] border border-hairline bg-surface p-2.5 text-left transition-all duration-150 active:scale-[0.98] active:bg-surface-2 disabled:opacity-50"
                >
                  <span
                    aria-hidden
                    className={`mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-bold ${account.accent}`}
                  >
                    {account.name.charAt(0)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1">
                      <span className="truncate text-sm font-semibold text-ink">{account.name}</span>
                      <span className="rounded bg-surface-2 px-1 py-0.5 text-[10px] font-medium text-ink-2">
                        {account.badge}
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-ink-2">{account.role}</span>
                    <span className="mt-0.5 block line-clamp-1 text-[11px] text-ink-3">{account.note}</span>
                  </span>
                </button>
              ))}
            </div>
          </Card>
        )}

        {showDataSourceSettings && (
          <div className="mt-auto pt-2">
            <button
              type="button"
              onClick={() => setSourceOpen(true)}
              className="mx-auto flex min-h-11 items-center gap-2 rounded-full border border-hairline bg-surface/80 px-4 py-2 text-sm text-ink-2 shadow-xs active:bg-surface-2"
            >
              <Server size={15} className="text-ink-3" />
              数据源：{source === 'mock' ? '内置演示数据' : '实际服务'}
              <span className="font-semibold text-navy">切换</span>
            </button>
          </div>
        )}

        {openingWecom && (
          <p role="status" className="text-center text-sm text-ink-2">
            正在通过企业微信登录…
          </p>
        )}
      </div>

      {status === 'booting' && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-page/80 backdrop-blur-xs">
          <Spinner size={22} className="text-brand" />
        </div>
      )}

      {showDataSourceSettings && (
        <Sheet
          open={sourceOpen}
          onClose={() => setSourceOpen(false)}
          title="调试设置"
          description="切换后会退出当前登录。"
        >
          <DataSourceSettings />
        </Sheet>
      )}
    </div>
  );
}
