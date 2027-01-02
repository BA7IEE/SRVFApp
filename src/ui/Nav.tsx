import type { ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { BookOpen, CalendarDays, ChevronLeft, ClipboardList, House, User } from 'lucide-react';
import { cn } from '@/lib/cn';
import { IconButton } from './Button';

export interface TopBarProps {
  title: ReactNode;
  subtitle?: ReactNode;
  /** true = 返回上一页；字符串 = 跳到指定路径；函数 = 自定义。 */
  back?: true | string | (() => void);
  actions?: ReactNode;
  className?: string;
}

/** 二级页的吸顶栏：清透毛玻璃底 + 返回 + 标题 + 右侧操作。 */
export function TopBar({ title, subtitle, back, actions, className }: TopBarProps) {
  const navigate = useNavigate();
  const onBack = () => {
    if (typeof back === 'function') back();
    else if (typeof back === 'string') navigate(back, { replace: true });
    else navigate(-1);
  };
  return (
    <header
      className={cn(
        'sticky top-0 z-30 flex min-h-[54px] items-center gap-1 border-b border-hairline bg-surface/88 px-2 backdrop-blur-xl',
        className,
      )}
      style={{ paddingTop: 'var(--safe-top)' }}
    >
      {back ? (
        <IconButton label="返回" size="sm" onClick={onBack}>
          <ChevronLeft size={22} strokeWidth={2.2} />
        </IconButton>
      ) : (
        <span className="w-2" />
      )}
      <div className="min-w-0 flex-1 px-1">
        <h1 className="truncate text-md font-semibold tracking-tight text-ink">{title}</h1>
        {subtitle && <p className="truncate text-xs text-ink-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1 pr-1">{actions}</div>}
    </header>
  );
}

/** 一级页的大标题：不吸顶，随内容自然滚动。 */
export function PageHeader({
  title,
  subtitle,
  actions,
  className,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        'flex items-center justify-between gap-3 px-4 pt-[calc(1.125rem+var(--safe-top))] pb-3',
        className,
      )}
    >
      <div className="min-w-0">
        <h1 className="text-2xl font-bold tracking-tight text-ink">{title}</h1>
        {subtitle && <div className="mt-0.5 text-sm text-ink-2">{subtitle}</div>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </header>
  );
}

const TABS = [
  { to: '/', label: '首页', icon: House, end: true },
  { to: '/activities', label: '活动', icon: CalendarDays, end: false },
  { to: '/ledger', label: '时长', icon: BookOpen, end: false },
  { to: '/manage', label: '管理', icon: ClipboardList, end: false },
  { to: '/me', label: '我的', icon: User, end: false },
] as const;

export function TabBar({ unread = 0, showManagement }: { unread?: number; showManagement: boolean }) {
  const tabs = TABS.filter((tab) => tab.to !== '/manage' || showManagement);
  return (
    <nav
      aria-label="主导航"
      className="fixed inset-x-0 bottom-0 z-30 mx-auto w-full max-w-[560px] border-t border-hairline bg-surface/92 shadow-[0_-4px_20px_rgb(13_24_41/0.06)] backdrop-blur-xl"
      style={{ paddingBottom: 'var(--safe-bottom)' }}
    >
      <ul className="grid h-[var(--tabbar-height)] grid-flow-col auto-cols-fr px-1">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const showDot = tab.to === '/me' && unread > 0;
          return (
            <li key={tab.to} className="relative">
              <NavLink
                to={tab.to}
                end={tab.end}
                className={({ isActive }) =>
                  cn(
                    'group relative flex h-full flex-col items-center justify-center gap-0.5 text-[11px] transition-colors',
                    isActive ? 'font-semibold text-navy' : 'font-medium text-ink-2 active:text-ink',
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <span
                      className={cn(
                        'relative flex h-8 w-14 items-center justify-center rounded-full transition-colors duration-200',
                        isActive ? 'bg-brand-tint text-navy' : 'bg-transparent',
                      )}
                    >
                      <Icon size={20} strokeWidth={isActive ? 2.3 : 1.85} />
                      {showDot && (
                        <span
                          aria-label={`${unread} 条未读通知`}
                          className="absolute top-0 right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold text-white ring-2 ring-surface tabular"
                        >
                          {unread > 99 ? '99+' : unread}
                        </span>
                      )}
                    </span>
                    <span className="leading-none">{tab.label}</span>
                  </>
                )}
              </NavLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
