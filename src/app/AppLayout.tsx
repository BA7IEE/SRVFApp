import { OverlayBackGuard } from '@/ui/Overlay';
import { useContext, useEffect, useRef } from 'react';
import { normalizeEncodedScanHash } from './scan-hash-compat';
import {
  UNSAFE_DataRouterContext,
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useNavigationType,
} from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { LogOut, Settings, ShieldAlert } from 'lucide-react';
import { showDataSourceSettings } from '@/api/settings';
import { api } from '@/api/client';
import { qk } from '@/api/query';
import { useCapabilities, useMe, useSession, useSessionStatus } from '@/auth/session';
import { APP_ACCESS_REASON, labelOf } from '@/lib/labels';
import { cn } from '@/lib/cn';
import { Button, ButtonLink, Spinner, TabBar } from '@/ui';
import { rememberWecomScanReturn } from '@/features/auth/wecom-flow';

/** 一级页：显示底部导航。 */
const TAB_ROOTS = ['/', '/activities', '/ledger', '/manage', '/me'];

export function useUnreadCount(): number | undefined {
  const status = useSessionStatus();
  const { data, isSuccess, fetchStatus } = useQuery({
    queryKey: qk.unreadCount,
    queryFn: async () => (await api.app.NotificationAppControllerUnreadCount()).data.unreadCount,
    enabled: status === 'authenticated',
    staleTime: 30_000,
  });
  return status === 'authenticated' && isSuccess && fetchStatus === 'idle' ? data : undefined;
}

export function BootScreen() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-page">
      <div className="flex size-20 items-center justify-center rounded-[24px] bg-surface shadow-elevated ring-1 ring-hairline">
        <img
          src={`${import.meta.env.BASE_URL}logo.svg`}
          alt=""
          width={45}
          height={56}
          className="h-12 w-auto"
        />
      </div>
      <div className="flex items-center gap-2 text-sm text-ink-3">
        <Spinner size={16} className="text-brand" />
        <span>正在进入队员端</span>
      </div>
    </div>
  );
}

function AccessDenied() {
  const me = useMe();
  const logout = useSession((state) => state.logout);
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-6 text-center">
      <div className="w-full max-w-[340px] rounded-card border border-hairline bg-surface p-6 shadow-elevated">
        <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl bg-warn-tint text-warn">
          <ShieldAlert size={28} />
        </div>
        <h1 className="text-lg font-semibold text-ink">当前账号无法使用队员端</h1>
        <p className="mt-2 text-sm leading-relaxed text-ink-2">
          {labelOf(APP_ACCESS_REASON, me?.appAccessReason)}。请联系管理员处理后再试。
        </p>
        <div className="mt-6 flex flex-col gap-2.5">
          {showDataSourceSettings && (
            <ButtonLink to="/me/settings" variant="secondary" block icon={<Settings size={17} />}>
              调试设置
            </ButtonLink>
          )}
          <Button variant="ghost" block icon={<LogOut size={17} />} onClick={() => void logout()}>
            退出登录
          </Button>
        </div>
      </div>
    </div>
  );
}

/** 登录闸：启动时恢复会话；未登录去登录页；已登录但不可用队员端给说明。 */
function ScanLoginRedirect({ from }: { from: string }) {
  const navigate = useNavigate();
  useEffect(() => {
    rememberWecomScanReturn(from);
    navigate('/login', { replace: true, state: { from: '/attendance/scan' } });
  }, [from, navigate]);
  return <BootScreen />;
}

export function RequireAuth() {
  const status = useSessionStatus();
  const me = useMe();
  const location = useLocation();
  const boot = useSession((state) => state.boot);
  const syncError = useSession((state) => (state.bootSyncBlocked ? state.bootError : null));
  const retryBoot = useSession((state) => state.retryBoot);

  useEffect(() => {
    void boot();
  }, [boot]);

  if (status === 'booting') return <BootScreen />;
  if (status === 'anonymous') {
    // 尚未发出续登请求。留在当前入口，保留原场次，不触发自动授权。
    if (syncError) {
      return (
        <main className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
          <p className="max-w-[26em] text-sm text-ink-2" role="alert">
            {syncError}
          </p>
          <Button variant="primary" onClick={() => void retryBoot()}>
            恢复登录
          </Button>
        </main>
      );
    }
    if (location.pathname === '/attendance/scan' && location.hash)
      return <ScanLoginRedirect from={`${location.pathname}${location.hash}`} />;
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}${location.hash}` }}
      />
    );
  }
  if (me && !me.canUseApp && location.pathname !== '/me/settings') return <AccessDenied />;
  return <Outlet />;
}

/** 应用外壳：页面内容 + 一级页的底部导航。 */
export function AppLayout() {
  const capabilities = useCapabilities();
  const location = useLocation();
  // 路由只允许一个 blocker。新建页已有未保存和上传保护，保留它的退出判断。
  const router = useContext(UNSAFE_DataRouterContext);
  const guardBack = router && !/^\/manage\/activities\/new\/?$/i.test(location.pathname);
  const showTabs = TAB_ROOTS.includes(location.pathname);
  const reloadIdentity = useSession((state) => state.reloadIdentity);
  // 负责人可能在别处加了协办。返回应用时重读本人资料和权限，不改登录方式。
  useEffect(() => {
    let pending = false;
    function recheck() {
      if (document.visibilityState !== 'visible' || pending) return;
      pending = true;
      void reloadIdentity()
        .catch(() => undefined)
        .finally(() => {
          pending = false;
        });
    }
    document.addEventListener('visibilitychange', recheck);
    return () => document.removeEventListener('visibilitychange', recheck);
  }, [reloadIdentity]);

  const unread = useUnreadCount();

  const navigation = useNavigationType();
  const list = useRef<{ search: string; top: number } | null>(null);
  const priorPath = useRef('');
  useEffect(() => {
    const previous = priorPath.current;
    const path = location.pathname;
    priorPath.current = path;
    if (path !== '/activities') {
      if (!/^\/(?:manage\/)?activities\/[^/]+(?:\/.*)?$/.test(path)) list.current = null;
      if (previous !== path) window.scrollTo(0, 0);
      return;
    }
    // 顶栏返回使用 replace，不会触发浏览器原有的历史滚动恢复。
    const top =
      previous !== path && navigation !== 'PUSH' && list.current?.search === location.search
        ? list.current.top
        : 0;
    if (previous !== path) window.scrollTo(0, top);
    const remember = () => {
      list.current = { search: location.search, top: window.scrollY };
    };
    remember();
    window.addEventListener('scroll', remember, { passive: true });
    if (!top || window.scrollY >= top || typeof ResizeObserver === 'undefined') {
      return () => window.removeEventListener('scroll', remember);
    }
    const observer = new ResizeObserver(() => {
      window.scrollTo(0, top);
      if (window.scrollY >= top) observer.disconnect();
    });
    const stop = () => observer.disconnect();
    observer.observe(document.body);
    const timer = window.setTimeout(stop, 2000);
    window.addEventListener('touchstart', stop, { once: true });
    window.addEventListener('wheel', stop, { once: true });
    return () => {
      stop();
      window.clearTimeout(timer);
      window.removeEventListener('scroll', remember);
      window.removeEventListener('touchstart', stop);
      window.removeEventListener('wheel', stop);
    };
  }, [location.pathname, location.search, navigation]);

  return (
    <div
      className={cn(
        'min-h-dvh',
        showTabs
          ? 'pb-[calc(var(--tabbar-height)+var(--safe-bottom)+36px)]'
          : 'pb-[calc(2rem+var(--safe-bottom))]',
      )}
    >
      {guardBack && <OverlayBackGuard />}
      <Outlet />
      {showTabs && (
        <TabBar unread={unread} showManagement={!!capabilities?.managed.canViewManagedActivities} />
      )}
    </div>
  );
}

export function NotFoundPage() {
  const { pathname, search, hash } = useLocation();
  // 相机复用已打开的标签页时只改变 hash，不会再次执行启动时的扫码地址恢复。
  if (import.meta.env.VITE_HASH_ROUTER === 'true' && window.location.pathname === import.meta.env.BASE_URL) {
    const raw = `#${pathname}${search}${hash}`;
    const restored = raw === window.location.hash ? normalizeEncodedScanHash(raw) : null;
    if (restored) return <Navigate to={restored.slice(1)} replace />;
  }
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-6 text-center">
      <h1 className="text-xl font-semibold text-ink">找不到这个页面</h1>
      <p className="mt-2 text-sm text-ink-2">这个页面不存在，或者已经移动了。</p>
      <ButtonLink to="/" variant="secondary" className="mt-5">
        回到首页
      </ButtonLink>
    </div>
  );
}
