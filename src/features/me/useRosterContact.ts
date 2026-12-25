import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { isApiError } from '@/api/errors';
import { tokenGenerationKey } from '@/auth/scan-generation';
import { useSession } from '@/auth/session';
import { readRosterContact, type RosterChoice } from './roster-api';

type Contact = { memberNo: string } & (
  { phase: 'pending' } | { phase: 'ready'; mobile: string | null } | { phase: 'failed'; message: string }
);

const lifetime = 30_000;

export function useRosterContact(choice: RosterChoice) {
  const [contact, setContact] = useState<Contact | null>(null);
  const [denied, setDenied] = useState(false);
  const active = useRef<AbortController | null>(null);
  const close = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setContact(null);
  }, []);

  useLayoutEffect(() => {
    // 标签页快照和后退缓存可能早于 React 下一次绘制，先同步撤下电话。
    const hide = () => {
      if (active.current) flushSync(close);
    };
    const storage = (event: StorageEvent) => {
      if (event.key === null || event.key === tokenGenerationKey) hide();
    };
    const unsubscribe = useSession.subscribe((session, previous) => {
      if (
        session.me !== previous.me ||
        session.capabilities !== previous.capabilities ||
        session.status !== previous.status ||
        session.loginAt !== previous.loginAt
      )
        close();
    });
    const events = ['blur', 'pagehide', 'hashchange', 'popstate'] as const;
    for (const event of events) window.addEventListener(event, hide);
    window.addEventListener('storage', storage);
    document.addEventListener('visibilitychange', hide);
    return () => {
      active.current?.abort();
      unsubscribe();
      for (const event of events) window.removeEventListener(event, hide);
      window.removeEventListener('storage', storage);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [close]);

  async function open(memberNo: string) {
    if (document.hidden || denied) return;
    close();
    const request = new AbortController();
    active.current = request;
    const { signal } = request;
    const version = authBridge.getIdentityVersion();
    const deadline = Date.now() + lifetime;
    const valid = () =>
      !signal.aborted &&
      !document.hidden &&
      version === authBridge.getIdentityVersion() &&
      Date.now() < deadline;
    const expire = () => {
      if (!signal.aborted) close();
    };
    const timer = window.setTimeout(expire, lifetime);
    // 无跨标签通知的浏览器也核对本地会话标记。不会请求服务器或重读电话。
    const guard = window.setInterval(() => {
      if (!valid()) expire();
      else void authBridge.validateIdentity().catch(expire);
    }, 1000);
    signal.addEventListener(
      'abort',
      () => {
        window.clearTimeout(timer);
        window.clearInterval(guard);
      },
      { once: true },
    );
    setContact({ memberNo, phase: 'pending' });
    try {
      const mobile = await readRosterContact(choice, memberNo, signal);
      if (!valid()) return expire();
      if (mobile !== null && typeof mobile !== 'string') throw new Error();
      setContact({ memberNo, phase: 'ready', mobile: mobile?.trim() || null });
    } catch (error) {
      if (!valid()) return expire();
      if (
        error instanceof IdentityChangedError ||
        (isApiError(error) && (error.isForbidden || error.isUnauthorized || error.code === 30100))
      ) {
        close();
        setDenied(true);
        return;
      }
      // 不转发响应、错误正文或请求参数。
      const limited = isApiError(error) && (error.isRateLimited || error.code === 42900);
      setContact({
        memberNo,
        phase: 'failed',
        message: limited ? '查看次数较多，请稍后再试。' : '暂时无法读取联系电话，请稍后重试。',
      });
    }
  }

  return { contact, denied, open, close };
}
