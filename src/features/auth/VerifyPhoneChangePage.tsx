import { useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { CheckCircle2, ShieldCheck } from 'lucide-react';
import { api } from '@/api/client';
import { errorMessage, isApiError, isResultUnknown } from '@/api/errors';
import { useSettings } from '@/api/settings';
import { Button, ButtonLink, Card, Field, Input, TopBar } from '@/ui';

export default function VerifyPhoneChangePage() {
  const navigate = useNavigate();
  const fromAccount = useLocation().state?.fromAccount === true;
  const back = fromAccount ? '/me/account' : '/login';
  const demo = useSettings((state) => state.source === 'mock');
  const [memberNo, setMemberNo] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const ready = /^[A-Za-z0-9-]{1,32}$/.test(memberNo.trim()) &&
    /^1[3-9]\d{9}$/.test(phone.trim()) && /^\d{6}$/.test(code.trim());
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || demo || pending.current || done) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await api.auth.AuthControllerVerifyMemberPhoneChange({
        memberNo: memberNo.trim(), phone: phone.trim(), code: code.trim(),
      });
      setDone(true);
      setPhone('');
      setMemberNo('');
    } catch (reason) {
      setError(!isApiError(reason) || isResultUnknown(reason) || reason.isNetwork || reason.status >= 500
        ? '暂时无法确认结果，请让管理员先查询核验状态，勿重复提交。'
        : reason.code === 24010
          ? '核验未通过。请检查队员编号、新手机号和验证码，或联系管理员重新发起。'
          : errorMessage(reason));
    } finally {
      setCode('');
      setBusy(false);
      pending.current = false;
    }
  };

  return (
    <div>
      <TopBar title="核验新登录手机号" back={() => navigate(back, { replace: true, state: { skipWecomAutoLogin: true } })} />
      <main className="space-y-4 px-4 pb-8 pt-4">
        {done ? (
          <Card>
            <div role="status" className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 shrink-0 text-ok" size={22} />
              <div>
                <h2 className="text-md font-semibold text-ink">新号码已核验</h2>
                <p className="mt-1 text-sm leading-relaxed text-ink-2">
                  请让管理员查询核验结果并确认换号。待换号完成、账号已启用后，再用新号码登录。
                </p>
              </div>
            </div>
            <ButtonLink to={back} state={{ skipWecomAutoLogin: true }} block className="mt-4">
              {fromAccount ? '返回账号页' : '返回登录页'}
            </ButtonLink>
          </Card>
        ) : (
          <>
            <div className="flex items-start gap-2 text-sm leading-relaxed text-ink-2">
              <ShieldCheck size={18} className="mt-0.5 shrink-0 text-navy" />
              <p>仅限已当面申请协助换号的队员。请在本人手机上操作，<strong className="text-ink">不要把验证码告诉任何人，包括管理员。</strong></p>
            </div>
            {demo ? (
              <Card>演示数据不支持换号核验，请在实际服务中使用。</Card>
            ) : (
              <Card>
                <form className="space-y-4" autoComplete="off" onSubmit={(event) => void submit(event)}>
                  <Field label="队员编号" htmlFor="change-member">
                    <Input id="change-member" placeholder="完整编号，保留开头的 0" value={memberNo} maxLength={32}
                      disabled={busy} onChange={(event) => setMemberNo(event.target.value)} />
                  </Field>
                  <Field label="新登录手机号" htmlFor="change-phone">
                    <Input id="change-phone" type="tel" inputMode="tel" placeholder="接收本次验证码的手机号" value={phone} maxLength={11}
                      disabled={busy} onChange={(event) => setPhone(event.target.value)} />
                  </Field>
                  <Field label="换号验证码" htmlFor="change-code" hint="管理员发起后发送，5 分钟内有效。">
                    <Input id="change-code" type="password" inputMode="numeric" autoComplete="one-time-code"
                      placeholder="6 位短信验证码" value={code} maxLength={6}
                      disabled={busy} onChange={(event) => setCode(event.target.value)} />
                  </Field>
                  {error && <p role="alert" className="text-sm text-danger-ink">{error}</p>}
                  <Button block size="lg" type="submit" disabled={!ready || busy} loading={busy}>本人确认使用新号码</Button>
                </form>
              </Card>
            )}
            <p className="px-1 text-sm text-ink-2">本次只核验新号码，登录手机号由管理员最后确认更换。个人档案里的联系电话保持原样。</p>
          </>
        )}
      </main>
    </div>
  );
}
