import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '@/api/client';
import { authBridge } from '@/api/auth-bridge';
import { errorMessage } from '@/api/errors';
import { useSettings } from '@/api/settings';
import { assertScanGeneration, readScanGeneration, ScanIdentityChangedError } from '@/auth/scan-generation';
import { useSession, useSessionStatus } from '@/auth/session';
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
  const generationRef = useRef<string | undefined>(undefined);
  const [phase, setPhase] = useState<'working' | 'failed' | 'rescan'>('working');
  const [unbound, setUnbound] = useState(false);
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
        setReason(
          '本次授权已取消、失效，或未能恢复原窗口。登录时，请返回队员端重新登录。绑定时，请回到「我的 → 账号与安全」重新发起。扫码考勤时，请关闭本页，重新扫描负责人展示的最新二维码。',
        );
        setPhase('rescan');
      });
      return;
    }
    const { intent, code, state, returnTo, scanGeneration } = result;
    intentRef.current = intent;
    returnRef.current = safeWecomPath(returnTo);
    generationRef.current = scanGeneration;

    const fail = (message: string) => {
      setPhase('failed');
      setReason(message);
    };

    if (intent === 'bind-self') {
      // 本人换绑：code / state 交给「账号与安全」页，由它做身份验证后提交，这里不消费。
      navigate('/me/account', { replace: true, state: { wecomBind: { code, state } } });
      return;
    }

    if (source === 'real' && returnTo === '/attendance/scan' && scanGeneration === undefined) {
      clearWecomScanReturn();
      returnRef.current = '/';
      queueMicrotask(() => fail('本次扫码授权已失效，请重新进入。'));
      return;
    }

    const bindingOnly = intent === 'bind' && sessionMode === 'token';
    const exchange = bindingOnly
      ? loginWithWecom(code, state, scanGeneration, true)
      : loginWithWecom(code, state, scanGeneration);
    void exchange.then(
      ({ returnPath, bindingRequired, bindingTicket, scanFragment, completedScanGeneration }) => {
        if (!mounted.current) return;
        if (bindingRequired) {
          if (returnTo === '/attendance/scan') rememberWecomScanReturn(returnTo + (scanFragment ?? ''));
          if (sessionMode === 'h5') {
            setUnbound(true);
            fail('先用队员账号登录即可返回原页面。以后可在「账号与安全」绑定，方便下次直接进入。');
            return;
          }
          // 登录时发现身份未绑定：这次授权已经换到绑定票据，直接带去绑定页。
          navigate('/auth/bind', {
            replace: true,
            state: { mode: 'wecom', bindingTicket, returnPath: wecomServerReturnPath(returnTo || returnPath), scanGeneration },
          });
          return;
        }
        if (bindingOnly) {
          toast.info('这个企业微信身份已经绑定账号', '请直接登录');
          navigate('/login', { replace: true, state: { from: wecomServerReturnPath(returnRef.current), skipWecomAutoLogin: true } });
          return;
        }
        if (returnTo === '/attendance/scan') rememberWecomScanReturn(returnTo + (scanFragment ?? ''));
        navigate(resumeWecomScan(returnTo || returnPath, completedScanGeneration), { replace: true });
      },
      (error: unknown) => {
        clearWecomScanReturn();
        if (error instanceof ScanIdentityChangedError) {
          returnRef.current = '/';
          generationRef.current = undefined;
        }
        fail(errorMessage(error));
      },
    );
  }, [navigate, loginWithWecom, sessionMode, source]);

  const retry = async () => {
    const intent = intentRef.current;
    const version = authBridge.getIdentityVersion();
    const body = wecomAuthorizeBody(returnRef.current);
    try {
      await assertScanGeneration(generationRef.current);
      const scanGeneration = body.returnPath === '/attendance/scan'
        ? generationRef.current ?? await readScanGeneration()
        : undefined;
      const { data } = intent === 'bind-self'
        ? await api.auth.AuthControllerAuthorizeWecomBindSelf(wecomAuthorizeBody('/me/account'))
        : await api.auth.AuthControllerAuthorizeWecomLogin(body);
      await assertScanGeneration(scanGeneration);
      if (!mounted.current) return;
      if (version !== authBridge.getIdentityVersion()) {
        setReason('登录状态已变化，请重新进入。');
        return;
      }
      if (scanGeneration === undefined) openWecom(data.authorizeUrl, intent, body.returnPath);
      else openWecom(data.authorizeUrl, intent, body.returnPath, scanGeneration);
    } catch (error) {
      if (error instanceof ScanIdentityChangedError) {
        clearWecomScanReturn();
        returnRef.current = '/';
        generationRef.current = undefined;
      }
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
        <h1 className="text-md font-semibold text-ink">{unbound?'企业微信还未绑定':'企业微信授权没有完成'}</h1>
        <p role="alert" className="mt-1.5 text-sm text-ink-2">
          {reason ?? '请重新发起一次授权。'}
        </p>
        <div className="mt-4 flex flex-col gap-2">
          {phase === 'rescan' ? (
            <Button
              block
              onClick={() => navigate(authenticated ? '/' : '/login', {
                replace: true,
                state: authenticated ? undefined : { skipWecomAutoLogin: true },
              })}
            >
              返回新版队员端
            </Button>
          ) : (
            <>
              {!unbound&&<Button block onClick={() => void retry()}>
                重新发起授权
              </Button>}
              <Button onClick={() => navigate(authenticated ? '/me/account' : '/login', { replace: true, state: authenticated ? undefined : { from: wecomServerReturnPath(returnRef.current), skipWecomAutoLogin: true } })} variant={unbound?'primary':'secondary'} block>
                {authenticated ? '返回账号与安全' : unbound?'暂不绑定，用队员账号登录':'返回登录页'}
              </Button>
            </>
          )}
        </div>
      </Card>
    </div>
  );
}
