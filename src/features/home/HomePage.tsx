import { ManagementEntry } from '@/features/manage/ActivityEntry';
import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useParticipationSummary } from '@/features/ledger/api';
import {
  Bell,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Clock3,
  QrCode,
  ScrollText,
} from 'lucide-react';
import { useMe } from '@/auth/session';
import { useUnreadCount } from '@/app/AppLayout';
import { bj, fmtDecimal, fmtRelative } from '@/lib/format';
import { asNumber, asText } from '@/lib/nullable';
import { MEMBER_GRADE, labelOf, toneOf } from '@/lib/labels';
import {
  Avatar,
  Button,
  ButtonLink,
  Card,
  EmptyState,
  ErrorState,
  IconButton,
  List,
  ListRow,
  Section,
  Skeleton,
  StatusBadge,
} from '@/ui';
import { useAvailableActivities, useMyActivities } from '@/features/activities/api';
import { ActivityFacts } from '@/features/activities/components/ActivityFacts';
import { PhaseBadge, phaseOf } from '@/features/activities/components/ActivityCard';
import { HomeActivityRow } from './HomeActivityRow';

const QUICK_ACTIONS = [
  { to: '/activities?tab=available', label: '找活动', icon: CalendarDays },
  { to: '/my/registrations', label: '我的报名', icon: ClipboardCheck },
  { to: '/my/credential', label: '出示签到码', icon: QrCode },
  { to: '/ledger/proof', label: '时长明细', icon: ScrollText },
] as const;

function greeting(hour: number): string {
  if (hour < 6) return '夜深了';
  if (hour < 11) return '早上好';
  if (hour < 14) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

export default function HomePage() {
  const me = useMe();
  const navigate = useNavigate();
  const unread = useUnreadCount();

  const summary = useParticipationSummary(false);
  const mine = useMyActivities('pass');
  const available = useAvailableActivities();

  const next = useMemo(() => {
    const items = (mine.data?.pages[0]?.items ?? []).filter(
      (item) => item.statusCode === 'published' || item.statusCode === 'completed',
    );
    const byStart = items
      .filter((item) => item.statusCode === 'published')
      .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
    return (
      byStart.find((item) => phaseOf(item.startAt, item.endAt) === 'ongoing') ??
      byStart.find((item) => phaseOf(item.startAt, item.endAt) === 'upcoming') ??
      [...items].sort((a, b) => Date.parse(b.endAt) - Date.parse(a.endAt))[0]
    );
  }, [mine.data]);

  const name = asText(me?.realName) || asText(me?.nickname) || me?.username || '';
  const grade = asText(me?.gradeCode);
  const gradeLabel = grade ? labelOf(MEMBER_GRADE, grade) : null;
  const memberLabel = asText(me?.memberLabel);
  const affiliation =
    name && memberLabel?.startsWith(`${name} · `) ? memberLabel.slice(name.length + 3).trim() : null;
  const committed = asNumber(summary.data?.totalServiceHours);
  const inFlight = asNumber(summary.data?.ledgerTotals?.inFlightServiceHours) ?? 0;
  const nextPhase = next ? phaseOf(next.startAt, next.endAt) : null;
  const nextOngoing = nextPhase === 'ongoing';
  const upcoming = available.data?.pages[0]?.items.slice(0, 2) ?? [];
  const hasPending = (unread ?? 0) > 0 || inFlight > 0;

  return (
    <div className="space-y-3 animate-rise">
      <header className="flex items-center justify-between gap-3 px-4 pt-[calc(0.75rem+var(--safe-top))] pb-0.5">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar name={name || '队'} size="md" />
          <div className="min-w-0">
            <h1 className="truncate text-xl font-bold tracking-tight text-ink">
              {greeting(bj().hour())}
              {name ? `，${name}` : ''}
            </h1>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
              {grade && <StatusBadge tone={toneOf(MEMBER_GRADE, grade)}>{gradeLabel}</StatusBadge>}
              {affiliation && affiliation !== name && affiliation !== gradeLabel && (
                <span className="truncate text-xs font-medium text-ink-2">{affiliation}</span>
              )}
            </div>
          </div>
        </div>
        <IconButton
          label={unread !== undefined && unread > 0 ? `通知，${unread} 条未读` : '通知'}
          size="sm"
          tone="surface"
          onClick={() => navigate('/notifications')}
          className="relative"
        >
          <Bell size={19} />
          {unread !== undefined && unread > 0 && (
            <span
              aria-hidden
              className="absolute top-1.5 right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold text-white ring-2 ring-surface tabular"
            >
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </IconButton>
      </header>

      <Section
        title={
          !next || mine.hasNextPage
            ? '我的活动'
            : nextOngoing
              ? '正在进行'
              : nextPhase === 'upcoming'
                ? '我的下一场'
                : '最近参加'
        }
        action={
          <Link
            to="/activities?tab=mine"
            className="inline-flex min-h-11 min-w-11 items-center justify-end gap-0.5 font-medium text-navy"
          >
            全部
            <ChevronRight size={15} />
          </Link>
        }
      >
        {mine.isPending ? (
          <Card>
            <Skeleton className="h-5 w-24" />
            <Skeleton className="mt-3 h-6 w-3/4" />
            <Skeleton className="mt-3 h-4 w-full" />
            <Skeleton className="mt-2 h-4 w-2/3" />
          </Card>
        ) : mine.isError && !mine.data ? (
          <Card>
            <ErrorState
              title="我的活动暂时加载失败"
              description="请重新加载，或稍后到活动列表查看。"
              onRetry={() => void mine.refetch()}
              className="py-5"
            />
          </Card>
        ) : !next ? (
          mine.hasNextPage ? (
            <Card variant="tinted" className="text-sm text-ink-2">
              还有其他活动，点“全部”查看。
            </Card>
          ) : (
            <Card>
              <EmptyState
                icon={<CalendarDays size={22} />}
                title="暂时没有已录取的活动"
                description="可以先看看开放报名的活动。"
                className="py-5"
                action={
                  <ButtonLink to="/activities?tab=available" variant="primary" size="sm">
                    找活动
                  </ButtonLink>
                }
              />
            </Card>
          )
        ) : (
          <Card variant={nextOngoing ? 'live' : 'default'} className="relative overflow-hidden">
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <PhaseBadge startAt={next.startAt} endAt={next.endAt} />
                {nextPhase === 'upcoming' && (
                  <span className="text-xs font-medium text-navy">{fmtRelative(next.startAt)}开始</span>
                )}
                {nextOngoing && <span className="text-xs font-semibold text-danger-ink">现场值勤中</span>}
              </div>
              {nextOngoing && (
                <ButtonLink
                  to={`/activities/${next.activityId}/scan`}
                  variant="primary"
                  size="sm"
                  className="shrink-0"
                  icon={<QrCode size={18} />}
                >
                  扫码考勤
                </ButtonLink>
              )}
            </div>

            <Link
              to={`/activities/${next.activityId}`}
              aria-label="活动详情"
              className="mt-1 block rounded-control transition-colors active:bg-surface-2"
            >
              <div className="flex items-center gap-2">
                <h3 className="min-w-0 flex-1 text-lg font-bold leading-snug tracking-tight text-ink wrap-anywhere">
                  {next.title}
                </h3>
                <ChevronRight size={17} aria-hidden className="shrink-0 text-ink-3" />
              </div>
              <div className="mt-1">
                <ActivityFacts startAt={next.startAt} endAt={next.endAt} location={next.location} />
              </div>
            </Link>

            {mine.hasNextPage && (
              <p className="mt-2.5 rounded-control bg-surface-2 px-3 py-1.5 text-xs text-ink-2">
                还有其他活动，点“全部”查看。
              </p>
            )}
          </Card>
        )}
      </Section>

      <Section>
        <nav
          aria-label="常用"
          className="grid grid-cols-4 gap-1 rounded-card border border-hairline bg-surface p-1.5 shadow-card"
        >
          {QUICK_ACTIONS.map((action) => {
            const Icon = action.icon;
            return (
              <Link
                key={action.to}
                to={action.to}
                className="flex min-h-[64px] min-w-0 flex-col items-center justify-center gap-1 rounded-control px-1 py-1.5 text-center transition-colors active:bg-surface-2"
              >
                <span className="flex size-8 items-center justify-center rounded-[10px] bg-brand-tint text-navy">
                  <Icon size={19} aria-hidden />
                </span>
                <span className="text-xs font-medium leading-tight text-ink wrap-anywhere">
                  {action.label}
                </span>
              </Link>
            );
          })}
        </nav>
      </Section>

      <Section
        title="待办"
        action={
          <Link
            to="/ledger"
            className="inline-flex min-h-11 items-center justify-end gap-1.5 rounded-control px-1 text-right text-navy active:bg-surface-2"
          >
            <span className="text-xs font-medium text-ink-2">累计服务时长</span>
            <strong className="text-base font-semibold tabular">
              {committed == null ? '—' : fmtDecimal(committed)}
            </strong>
            <span className="text-xs font-medium">小时</span>
            <ChevronRight size={14} aria-hidden />
          </Link>
        }
      >
        <List>
          {unread !== undefined && unread > 0 && (
            <ListRow
              to="/notifications"
              title="有未读通知"
              meta={`${unread} 条`}
              className="py-2.5"
              leading={
                <span className="flex size-9 items-center justify-center rounded-[11px] bg-brand-tint text-navy">
                  <Bell size={18} aria-hidden />
                </span>
              }
            />
          )}

          {summary.isPending ? (
            <div className="flex items-center gap-3 px-4 py-3.5" aria-hidden>
              <Skeleton className="size-9 rounded-[11px]" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-1/3" />
                <Skeleton className="h-3 w-2/3" />
              </div>
            </div>
          ) : summary.isError ? (
            <div className="px-4 py-3.5" role="alert">
              <p className="text-sm font-semibold text-ink">暂时无法查看时长</p>
              <p className="mt-1 text-sm text-ink-2">请重新加载后再核对审核进度。</p>
              <Button
                variant="secondary"
                size="sm"
                className="mt-2"
                loading={summary.isFetching}
                onClick={() => void summary.refetch()}
              >
                重试
              </Button>
            </div>
          ) : inFlight > 0 ? (
            <ListRow
              to="/ledger"
              title="有时长正在审核"
              meta={`${fmtDecimal(inFlight)} 小时`}
              className="py-2.5"
              leading={
                <span className="flex size-9 items-center justify-center rounded-[11px] bg-warn-tint text-warn-ink">
                  <Clock3 size={18} aria-hidden />
                </span>
              }
            />
          ) : null}

          {!hasPending && !summary.isPending && !summary.isError && (
            <ListRow
              title="暂无待办"
              subtitle="新通知和审核进度会在这里出现"
              leading={
                <span className="flex size-9 items-center justify-center rounded-[11px] bg-ok-tint text-ok-ink">
                  <CheckCircle2 size={18} aria-hidden />
                </span>
              }
            />
          )}
        </List>
      </Section>

      <Section
        title="近期活动"
        action={
          <Link
            to="/activities?tab=available"
            className="inline-flex min-h-11 min-w-11 items-center justify-end gap-0.5 font-medium text-navy"
          >
            全部
            <ChevronRight size={15} />
          </Link>
        }
      >
        {available.isPending ? (
          <div aria-hidden>
            <List>
              {[0, 1].map((item) => (
                <div key={item} className="px-4 py-3.5">
                  <Skeleton className="h-5 w-16" />
                  <Skeleton className="mt-2 h-5 w-3/4" />
                  <Skeleton className="mt-2.5 h-4 w-full" />
                  <Skeleton className="mt-2 h-4 w-2/3" />
                </div>
              ))}
            </List>
          </div>
        ) : available.isError && !available.data ? (
          <Card>
            <ErrorState
              title="开放报名活动暂时加载失败"
              description="请检查网络后重新加载。"
              onRetry={() => void available.refetch()}
              className="py-5"
            />
          </Card>
        ) : upcoming.length === 0 ? (
          <Card>
            <EmptyState
              title="暂时没有开放报名的活动"
              description="有新活动发布后会出现在这里。"
              className="py-5"
            />
          </Card>
        ) : (
          <List>
            {upcoming.map((item) => (
              <HomeActivityRow key={item.id} activity={item} />
            ))}
          </List>
        )}
      </Section>

      <ManagementEntry />
    </div>
  );
}
