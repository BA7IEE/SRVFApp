import { useEffect, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { api } from '@/api/client';
import { authBridge } from '@/api/auth-bridge';
import { errorMessage } from '@/api/errors';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import { assertScanGeneration, readScanGeneration, ScanIdentityChangedError } from '@/auth/scan-generation';
import { DEMO_SMS_CODE } from '@/mock/demo';
import { clearWecomScanReturn, resumeWecomScan, openWecom, safeWecomPath, wecomAuthorizeBody, wecomServerReturnPath } from './wecom-flow';
import { Button, ButtonLink, Card, Field, Input, Segmented, toast, TopBar } from '@/ui';

type BindMode = 'wecom' | 'wechat';

const PHONE_SHAPE = /^1\d{10}$/;
/** 演示账号的手机号（虚构数据），只在演示数据源下作为填写提示。 */
const DEMO_PHONE_HINT = '演示环境可填 13800000001';

interface BindState {
  mode?: BindMode;
  bindingTicket?: string | null;
  returnPath?: string;
  scanGeneration?: string;
}

export default function BindPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const source = useSettings((state) => state.source);
  const adoptSession = useSession((state) => state.adoptSession);
  const routeState = (location.state as BindState | null) ?? null;
  const [mode, setMode] = useState<BindMode>(routeState?.mode === 'wechat' ? 'wechat' : 'wecom');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [wechatCode, setWechatCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const ticket = routeState?.bindingTicket ?? '';
  const returnPath = safeWecomPath(routeState?.returnPath);
  const scanGeneration = routeState?.scanGeneration;
  // 用户选择改用其他方式登录时，不再自动发起企微授权，也不携带绑定票据。
  const loginState = { from: wecomServerReturnPath(returnPath), skipWecomAutoLogin: true };
  const returnToLogin = () => navigate('/login', { replace: true, state: loginState });
  const wechatUnavailable = mode === 'wechat' && source !== 'mock';
  const needsTicket = mode === 'wecom' && !ticket;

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
      if (reason instanceof ScanIdentityChangedError) clearWecomScanReturn();
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const authorize = () => {
    void run(async () => {
      const version = authBridge.getIdentityVersion();
      const generation = returnPath === '/attendance/scan' ? scanGeneration ?? await readScanGeneration() : undefined;
      await assertScanGeneration(generation);
      const body = wecomAuthorizeBody(returnPath === '/attendance/scan' ? returnPath : '/auth/bind');
      const { data } = await api.auth.AuthControllerAuthorizeWecomLogin(body);
      await assertScanGeneration(generation);
      if (version !== authBridge.getIdentityVersion()) throw new ScanIdentityChangedError();
      if (generation === undefined) openWecom(data.authorizeUrl, 'bind', returnPath);
      else openWecom(data.authorizeUrl, 'bind', returnPath, generation);
    });
  };

  const sendCode = () => {
    if (wechatUnavailable) return;
    void run(async () => {
      if (scanGeneration !== undefined) await assertScanGeneration(scanGeneration);
      if (mode === 'wecom')
        await api.auth.AuthControllerSendWecomBindCode({ bindingTicket: ticket, phone: phone.trim() });
      else await api.auth.AuthControllerSendWechatBindCode({ phone: phone.trim() });
      setCooldown(60);
      toast.success('验证码已发送', source === 'mock' ? `演示验证码：${DEMO_SMS_CODE}` : '请查收短信');
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (wechatUnavailable) return;
    void run(async () => {
      const version = authBridge.getIdentityVersion();
      if (scanGeneration !== undefined) await assertScanGeneration(scanGeneration);
      if (authBridge.getIdentityVersion() !== version) throw new ScanIdentityChangedError();
      const { data } =
        mode === 'wecom'
          ? await api.auth.AuthControllerBindWecom({
              bindingTicket: ticket,
              phone: phone.trim(),
              smsCode: code.trim(),
            })
          : await api.auth.AuthControllerBindWechat({
              code: wechatCode.trim(),
              phone: phone.trim(),
              smsCode: code.trim(),
            });
      if (scanGeneration !== undefined) await assertScanGeneration(scanGeneration);
      if (authBridge.getIdentityVersion() !== version) {
        clearWecomScanReturn();
        throw new Error('登录状态已变化，请重新开始绑定。');
      }
      // 绑定接口返回的就是一次登录：接管会话直接进入应用；接管失败才回登录页。
      try {
        const generation = scanGeneration === undefined
          ? await adoptSession(data, version)
          : await adoptSession(data, version, scanGeneration);
        navigate(resumeWecomScan(returnPath, generation || undefined), { replace: true });
      } catch (reason) {
        clearWecomScanReturn();
        if (reason instanceof ScanIdentityChangedError) throw reason;
        setDone(true);
      }
    });
  };

  const phoneValid = PHONE_SHAPE.test(phone.trim());
  const ready = phoneValid && code.trim().length === 6 && (mode === 'wecom' || wechatCode.trim().length > 0);

  return (
    <div>
      <TopBar title="绑定账号" back={returnToLogin} />

      <div className="space-y-4 px-4 pt-4">
        {done ? (
          <Card>
            <div className="flex items-start gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-ok-tint text-ok">
                <CheckCircle2 size={18} />
              </span>
              <div className="min-w-0">
                <h2 className="text-md font-semibold text-ink">绑定成功</h2>
                <p className="mt-0.5 text-sm text-ink-2">
                  {mode === 'wecom' ? '企业微信身份已绑定到这个账号。' : '微信已绑定到这个账号。'}
                  现在可以用手机号或绑定的身份登录。
                </p>
              </div>
            </div>
            <Button block className="mt-4" onClick={returnToLogin}>
              去登录
            </Button>
          </Card>
        ) : (
          <>
            <Segmented
              options={[
                { value: 'wecom', label: '企业微信绑定' },
                { value: 'wechat', label: '微信绑定' },
              ]}
              value={mode}
              onChange={(value) => {
                if (value !== mode) clearWecomScanReturn();
                setMode(value);
                setError(null);
              }}
              ariaLabel="绑定方式"
            />

            {wechatUnavailable ? (
              <Card>
                <h2 className="text-md font-semibold text-ink">网页版暂不支持绑定普通微信</h2>
                <p className="mt-1 text-sm text-ink-2">
                  可返回登录页，使用密码或短信验证码登录；需要绑定企业微信时，请切换到「企业微信绑定」。
                </p>
              </Card>
            ) : needsTicket ? (
              <Card>
                <h2 className="text-md font-semibold text-ink">需要先完成企业微信授权</h2>
                <p className="mt-1 text-sm text-ink-2">
                  企业微信登录后发现这个身份还没有绑定账号。重新授权一次，就能用手机号把它绑定到现有账号。
                </p>
                <Button block className="mt-4" loading={busy} onClick={authorize}>
                  发起企业微信授权
                </Button>
                {error && (
                  <p role="alert" className="mt-3 text-sm text-danger-ink">
                    {error}
                  </p>
                )}
              </Card>
            ) : (
              <Card>
                <form className="space-y-4" onSubmit={submit}>
                  <p className="text-sm text-ink-2">用账号绑定的手机号验证，验证通过后完成绑定。</p>
                  {mode === 'wechat' && (
                    <Field
                      label="微信授权码"
                      htmlFor="bind-wechat-code"
                      hint="演示环境任意填写即可。"
                    >
                      <Input
                        id="bind-wechat-code"
                        value={wechatCode}
                        onChange={(event) => setWechatCode(event.target.value)}
                        autoCapitalize="off"
                        autoCorrect="off"
                        placeholder="微信授权 code"
                      />
                    </Field>
                  )}
                  <Field
                    label="手机号"
                    htmlFor="bind-phone"
                    hint={source === 'mock' ? DEMO_PHONE_HINT : '账号绑定的 11 位手机号。'}
                  >
                    <Input
                      id="bind-phone"
                      type="tel"
                      inputMode="tel"
                      value={phone}
                      onChange={(event) => setPhone(event.target.value)}
                      autoComplete="tel"
                      placeholder="11 位手机号"
                    />
                  </Field>
                  <Field
                    label="验证码"
                    htmlFor="bind-sms-code"
                    hint={source === 'mock' ? `演示验证码：${DEMO_SMS_CODE}` : undefined}
                  >
                    <div className="flex gap-2">
                      <Input
                        id="bind-sms-code"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        value={code}
                        onChange={(event) => setCode(event.target.value)}
                        placeholder="6 位验证码"
                      />
                      <Button
                        variant="secondary"
                        className="shrink-0"
                        disabled={busy || cooldown > 0 || !phoneValid}
                        onClick={sendCode}
                      >
                        {cooldown > 0 ? `${cooldown}s` : '获取验证码'}
                      </Button>
                    </div>
                  </Field>
                  {error && (
                    <p role="alert" className="text-sm text-danger-ink">
                      {error}
                    </p>
                  )}
                  <Button type="submit" block size="lg" loading={busy} disabled={!ready}>
                    {mode === 'wecom' ? '绑定企业微信' : '绑定微信'}
                  </Button>
                </form>
              </Card>
            )}
          </>
        )}

        <p className="text-center text-sm text-ink-2">
          不想绑定？
          <ButtonLink to="/login" replace state={loginState} variant="ghost" size="sm" className="ml-1">
            返回登录
          </ButtonLink>
        </p>
      </div>
    </div>
  );
}
