import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '@/api/client';
import { authBridge } from '@/api/auth-bridge';
import { errorMessage } from '@/api/errors';
import { useSettings } from '@/api/settings';
import { readGeneration } from '@/auth/generation';
import { useSession, useSessionStatus } from '@/auth/session';
import { asText } from '@/lib/nullable';
import { clearWecomScanReturn, openWecom, rememberWecomScanReturn, resumeWecomScan, safeWecomPath, takeWecomReturn, wecomAuthorizeBody, wecomServerReturnPath } from './wecom-flow';
import { Button, Card, Spinner, toast } from '@/ui';

export default function WecomCallbackPage() {
  const navigate = useNavigate();
  const sessionMode = useSettings((state) => state.sessionMode);
  const source = useSettings((state) => state.source);
  const loginWithWecom = useSession((state) => state.loginWithWecom);
  const authenticated = useSessionStatus() === 'authenticated';
  const started = useRef(false);
  const mounted = useRef(false);
  const intentRef = useRef<'login' | 'bind' | 'bind-self'>('login');
  const returnRef = useRef('/');
  const [phase, setPhase] = useState<'working' | 'failed'>('working');
  const [reason, setReason] = useState<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    // 授权 code / state 是一次性的：StrictMode 下 effect 会跑两次，必须只消费一次。
    if (started.current) return;
    started.current = true;
    const result = takeWecomReturn();
    if (!result) {
      clearWecomScanReturn();
      queueMicrotask(() => {
        setReason('本次授权已取消、失效，或不是从当前浏览器发起。请重新发起授权。');
        setPhase('failed');
      });
      return;
    }
    const { intent, code, state, returnTo, scanGeneration } = result;
    intentRef.current = intent;
    returnRef.current = safeWecomPath(returnTo);

    const fail = (message: string) => {
      setPhase('failed');
      setReason(message);
    };

    if (intent === 'bind-self') {
      // 本人换绑：code / state 交给「账号与安全」页，由它做身份验证后提交，这里不消费。
      navigate('/me/account', { replace: true, state: { wecomBind: { code, state } } });
      return;
    }

    if (intent === 'bind' && sessionMode === 'token') {
      // 登录时发现身份未绑定：这次授权要拿绑定票据，所以直接读登录接口的响应。
      const version = authBridge.getIdentityVersion();
      void api.auth.AuthControllerLoginByWecom({ code, state }).then(
        ({ data }) => {
          if (!mounted.current) return;
          if (version !== authBridge.getIdentityVersion()) {
            fail('登录状态已变化，请重新进入。');
            return;
          }
          if (data.bindingRequired) {
            if (returnTo === '/attendance/scan') rememberWecomScanReturn(returnTo + (data.scanFragment ?? ''));
            navigate('/auth/bind', {
              replace: true,
              state: { mode: 'wecom', bindingTicket: asText(data.bindingTicket), returnPath: wecomServerReturnPath(returnTo) },
            });
            return;
          }
          toast.info('这个企业微信身份已经绑定账号', '请直接登录');
          navigate('/login', { replace: true });
        },
        (error: unknown) => fail(errorMessage(error)),
      );
      return;
    }

    void loginWithWecom(code, state, scanGeneration).then(
      ({ returnPath, bindingRequired, bindingTicket, scanFragment }) => {
        if (!mounted.current) return;
        if (returnTo === '/attendance/scan') rememberWecomScanReturn(returnTo + (scanFragment ?? ''));
        if (bindingRequired) {
          if (sessionMode === 'h5') {
            fail('该企业微信尚未绑定，请先用队员账号登录，再在「账号与安全」中绑定。');
            return;
          }
          // 登录时发现身份未绑定：这次授权已经换到绑定票据，直接带去绑定页。
          navigate('/auth/bind', {
            replace: true,
            state: { mode: 'wecom', bindingTicket, returnPath: wecomServerReturnPath(returnTo || returnPath) },
          });
          return;
        }
        navigate(resumeWecomScan(returnTo || returnPath), { replace: true });
      },
      (error: unknown) => fail(errorMessage(error)),
    );
  }, [navigate, loginWithWecom, sessionMode]);

  const retry = async () => {
    const intent = intentRef.current;
    const version = authBridge.getIdentityVersion();
    const body = wecomAuthorizeBody(returnRef.current);
    try {
      const scanGeneration = body.scanFragment && source === 'real' && sessionMode === 'h5'
        ? await readGeneration()
        : undefined;
      const { data } = intent === 'bind-self'
        ? await api.auth.AuthControllerAuthorizeWecomBindSelf({ returnPath: '/me/account' })
        : await api.auth.AuthControllerAuthorizeWecomLogin(body);
      if (!mounted.current) return;
      if (version !== authBridge.getIdentityVersion()) {
        setReason('登录状态已变化，请重新进入。');
        return;
      }
      if (scanGeneration === undefined) openWecom(data.authorizeUrl, intent, body.returnPath);
      else openWecom(data.authorizeUrl, intent, body.returnPath, scanGeneration);
    } catch (error) {
      setReason(errorMessage(error));
    }
  };

  if (phase === 'working') {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
        <Spinner size={22} className="text-ink-3" />
        <p className="text-sm text-ink-2">正在完成企业微信授权…</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col justify-center px-4">
      <Card>
        <h1 className="text-md font-semibold text-ink">企业微信授权没有完成</h1>
        <p role="alert" className="mt-1.5 text-sm text-ink-2">
          {reason ?? '请重新发起一次授权。'}
        </p>
        <div className="mt-4 flex flex-col gap-2">
          <Button block onClick={() => void retry()}>
            重新发起授权
          </Button>
          <Button onClick={() => navigate(authenticated ? '/me/account' : '/login', { state: authenticated ? undefined : { from: wecomServerReturnPath(returnRef.current) } })} variant="secondary" block>
            {authenticated ? '返回账号与安全' : '返回登录页'}
          </Button>
        </div>
      </Card>
    </div>
  );
}
