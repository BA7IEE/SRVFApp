import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { api } from '@/api/client';
import { errorMessage } from '@/api/errors';
import { useSettings } from '@/api/settings';
import { DEMO_SMS_CODE } from '@/mock/demo';
import { safeWecomPath } from './wecom-flow';
import { Button, ButtonLink, Card, Field, Input, toast, TopBar } from '@/ui';

const PHONE_SHAPE = /^1\d{10}$/;
const PASSWORD_SHAPE = /^(?=.*[a-zA-Z])(?=.*\d).+$/;

export default function ResetPasswordPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const from = safeWecomPath((location.state as { from?: string } | null)?.from);
  const returnToLogin = () => navigate('/login', { replace: true, state: { from } });
  const source = useSettings((state) => state.source);
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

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

  const sendCode = () => {
    void run(async () => {
      await api.auth.AuthControllerSendPasswordResetCode({ phone: phone.trim() });
      setCooldown(60);
      toast.success('验证码已发送', source === 'mock' ? `演示验证码：${DEMO_SMS_CODE}` : '请查收短信');
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    void run(async () => {
      await api.auth.AuthControllerResetPasswordBySms({
        phone: phone.trim(),
        code: code.trim(),
        newPassword,
      });
      setDone(true);
    });
  };

  const phoneValid = PHONE_SHAPE.test(phone.trim());
  const passwordInvalid =
    newPassword.length > 0 && (newPassword.length < 8 || !PASSWORD_SHAPE.test(newPassword));
  const mismatch = confirm.length > 0 && confirm !== newPassword;
  const ready =
    phoneValid && code.trim().length === 6 && newPassword.length > 0 && !passwordInvalid && confirm === newPassword;

  return (
    <div>
      <TopBar title="找回密码" back={returnToLogin} />

      <div className="space-y-4 px-4 pt-4">
        {done ? (
          <Card>
            <div className="flex items-start gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-ok-tint text-ok">
                <CheckCircle2 size={18} />
              </span>
              <div className="min-w-0">
                <h2 className="text-md font-semibold text-ink">密码已重置</h2>
                <p className="mt-0.5 text-sm text-ink-2">其他设备上的登录状态已失效，请用新密码登录。</p>
              </div>
            </div>
            <ButtonLink to="/login" state={{ from }} block className="mt-4">
              回到登录页
            </ButtonLink>
          </Card>
        ) : (
          <Card>
            <form className="space-y-4" onSubmit={submit}>
              <Field label="手机号" htmlFor="reset-phone" hint="账号绑定的 11 位手机号。">
                <Input
                  id="reset-phone"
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
                htmlFor="reset-code"
                hint={source === 'mock' ? `演示验证码：${DEMO_SMS_CODE}` : undefined}
              >
                <div className="flex gap-2">
                  <Input
                    id="reset-code"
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
                    {cooldown > 0 ? `${cooldown} 秒` : '获取验证码'}
                  </Button>
                </div>
              </Field>
              <Field
                label="新密码"
                htmlFor="reset-password"
                hint="至少 8 位，且必须包含字母和数字。"
                error={passwordInvalid ? '新密码至少 8 位，且必须包含字母和数字' : undefined}
              >
                <Input
                  id="reset-password"
                  type="password"
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  autoComplete="new-password"
                  invalid={passwordInvalid}
                />
              </Field>
              <Field
                label="确认新密码"
                htmlFor="reset-confirm"
                error={mismatch ? '两次输入的密码不一致' : undefined}
              >
                <Input
                  id="reset-confirm"
                  type="password"
                  value={confirm}
                  onChange={(event) => setConfirm(event.target.value)}
                  autoComplete="new-password"
                  invalid={mismatch}
                />
              </Field>
              {error && (
                <p role="alert" className="text-sm text-danger-ink">
                  {error}
                </p>
              )}
              <Button type="submit" block size="lg" loading={busy} disabled={!ready}>
                重置密码
              </Button>
            </form>
          </Card>
        )}

        <p className="text-center text-sm text-ink-2">
          想起来了？
          <Link to="/login" state={{ from }} className="ml-1 inline-flex min-h-11 items-center font-medium text-navy">
            返回登录
          </Link>
        </p>
      </div>
    </div>
  );
}
