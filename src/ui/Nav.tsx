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

/** 二级页的吸顶栏：返回 + 标题 + 动作。 */
export function TopBar({ title, subtitle, back, actions, className }: TopBarProps) {
  const navigate = useNavigate();
  const onBack = () => {
    if (typeof back === 'function') back();
    else if (typeof back === 'string') navigate(back, { replace: true });
    else navigate(-1);
  };
  return (
    <header
      className={cn('sticky top-0 z-30 flex min-h-[52px] items-center gap-1 border-b border-hairline bg-surface/90 px-2 backdrop-blur-md', className)}
      style={{ paddingTop: 'var(--safe-top)' }}
    >
      {back ? (
        <IconButton label="返回" onClick={onBack}>
          <ChevronLeft size={22} />
        </IconButton>
      ) : (
        <span className="w-2" />
      )}
      <div className="min-w-0 flex-1 px-1">
        <h1 className="truncate text-md font-semibold text-ink">{title}</h1>
        {subtitle && <p className="truncate text-xs text-ink-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-0.5 pr-1">{actions}</div>}
    </header>
  );
}

/** 一级页的大标题：不吸顶，跟着内容滚。 */
export function PageHeader({ title, subtitle, actions, className }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <header className={cn('flex items-end justify-between gap-3 px-4 pt-[calc(1rem+var(--safe-top))] pb-3', className)}>
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-ink-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
    </header>
  );
}

const TABS = [
  { to: '/', label: '首页', icon: House, end: true },
  { to: '/activities', label: '活动', icon: CalendarDays, end: false },
  { to: '/ledger', label: '账本', icon: BookOpen, end: false },
  { to: '/manage', label: '管理', icon: ClipboardList, end: false },
  { to: '/me', label: '我的', icon: User, end: false },
] as const;

export function TabBar({ unread = 0, showManagement }: { unread?: number; showManagement: boolean }) {
  const tabs = TABS.filter(tab => tab.to !== '/manage' || showManagement);
  return (
    <nav
      aria-label="主导航"
      className="fixed inset-x-0 bottom-0 z-30 mx-auto w-full max-w-[560px] border-t border-hairline bg-surface/92 backdrop-blur-md"
      style={{ paddingBottom: 'var(--safe-bottom)' }}
    >
      <ul className="grid h-[var(--tabbar-height)] grid-flow-col auto-cols-fr">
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
                    'relative flex h-full flex-col items-center justify-center gap-0.5 text-xs transition-colors',
                    isActive ? 'font-medium text-brand' : 'text-ink-2',
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    {isActive && <span aria-hidden className="absolute inset-x-7 top-0 h-[2px] rounded-full bg-brand" />}
                    <span className="relative">
                      <Icon size={22} strokeWidth={isActive ? 2.2 : 1.8} />
                      {showDot && (
                        <span
                          aria-label={`${unread} 条未读通知`}
                          className="absolute -top-1 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[10px] font-semibold text-white tabular"
                        >
                          {unread > 99 ? '99+' : unread}
                        </span>
                      )}
                    </span>
                    <span>{tab.label}</span>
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
