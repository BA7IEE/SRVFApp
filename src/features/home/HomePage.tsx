import { ManagementEntry } from '@/features/manage/ActivityEntry';
import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useParticipationSummary } from '@/features/ledger/api';
import { Award, Bell, ChevronRight, ClipboardCheck, QrCode, ScrollText, ShieldCheck } from 'lucide-react';
import { useMe } from '@/auth/session';
import { useUnreadCount } from '@/app/AppLayout';
import { bj, fmtDecimal } from '@/lib/format';
import { asNumber, asText } from '@/lib/nullable';
import { MEMBER_GRADE, labelOf, toneOf } from '@/lib/labels';
import { Button, ButtonLink, Card, EmptyState, ErrorState, IconButton, PageHeader, Section, Skeleton, StatusBadge } from '@/ui';
import { useAvailableActivities, useMyActivities } from '@/features/activities/api';
import { ActivityFacts } from '@/features/activities/components/ActivityFacts';
import { ActivityCard, PhaseBadge, phaseOf } from '@/features/activities/components/ActivityCard';

const QUICK_ACTIONS = [
  { to: '/my/registrations', label: '我的报名', icon: ClipboardCheck },
  { to: '/ledger/proof', label: '时长明细', icon: ScrollText },
  { to: '/my/certificates', label: '证书', icon: Award },
  { to: '/my/insurances', label: '保险', icon: ShieldCheck },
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
    const items = (mine.data?.pages[0]?.items ?? []).filter((item) => item.statusCode === 'published' || item.statusCode === 'completed');
    const byStart = items.filter((item) => item.statusCode === 'published').sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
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
  const affiliation = name && memberLabel?.startsWith(`${name} · `) ? memberLabel.slice(name.length + 3).trim() : null;
  const totals = summary.data?.ledgerTotals;
  const committed = asNumber(summary.data?.totalServiceHours);
  const inFlight = asNumber(totals?.inFlightServiceHours) ?? 0;
  const nextOngoing = next ? phaseOf(next.startAt, next.endAt) === 'ongoing' : false;
  const upcoming = available.data?.pages[0]?.items.slice(0, 3) ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        className="pb-0"
        title={`${greeting(bj().hour())}${name ? `，${name}` : ''}`}
        subtitle={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            {grade && <StatusBadge tone={toneOf(MEMBER_GRADE, grade)}>{gradeLabel}</StatusBadge>}
            {affiliation && affiliation !== name && affiliation !== gradeLabel && <span className="text-sm text-ink-2 wrap-anywhere">{affiliation}</span>}
          </span>
        }
        actions={
          <IconButton
            label={unread !== undefined && unread > 0 ? `通知，${unread} 条未读` : '通知'}
            onClick={() => navigate('/notifications')}
            className="relative"
          >
            <Bell size={21} />
            {unread !== undefined && unread > 0 && (
              <span aria-hidden className="absolute top-1.5 right-1.5 size-2 rounded-full bg-brand" />
            )}
          </IconButton>
        }
      />

      {mine.isError && !mine.data && (
        <Section title="我的活动">
          <ErrorState title="我的活动暂时加载失败" description="请重新加载，或稍后到活动列表查看。" onRetry={() => void mine.refetch()} className="py-6" />
        </Section>
      )}

      {(next || mine.hasNextPage) && (
        <Section
          title={!next || mine.hasNextPage ? '我的活动' : nextOngoing ? '正在进行' : phaseOf(next.startAt, next.endAt) === 'upcoming' ? '我的下一场' : '最近参加'}
          action={
            <Link to="/activities?tab=mine" className="inline-flex min-h-11 min-w-11 items-center justify-center gap-0.5 font-medium text-navy">
              全部
              <ChevronRight size={15} />
            </Link>
          }
        >
          {!next ? <p className="text-sm text-ink-2">还有其他活动，点“全部”查看。</p> : <Card>
            <div className="flex items-start justify-between gap-2">
              <h3 className="min-w-0 text-md font-semibold text-ink wrap-anywhere">{next.title}</h3>
              <PhaseBadge startAt={next.startAt} endAt={next.endAt} />
            </div>
            <div className="mt-2">
              <ActivityFacts startAt={next.startAt} endAt={next.endAt} location={next.location} />
            </div>
            {mine.hasNextPage && <p className="mt-2 text-sm text-ink-2">还有其他活动，点“全部”查看。</p>}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-2">
              <ButtonLink to={`/activities/${next.activityId}`} variant="ghost" className="px-1 text-navy" iconRight={<ChevronRight size={16} />}>
                活动详情
              </ButtonLink>
              {nextOngoing && (
                <ButtonLink to={`/activities/${next.activityId}/scan`} icon={<QrCode size={18} />}>
                  扫码考勤
                </ButtonLink>
              )}
            </div>
          </Card>}
        </Section>
      )}

      <Section>
        <nav aria-label="常用" className="grid grid-cols-4 rounded-card border border-hairline bg-surface p-1">
          {QUICK_ACTIONS.map((action) => {
            const Icon = action.icon;
            return (
              <Link
                key={action.to}
                to={action.to}
                className="flex min-h-11 flex-col items-center justify-center gap-1 rounded-control py-2 text-center transition-colors active:bg-surface-2"
              >
                <span className="flex size-7 items-center justify-center text-navy">
                  <Icon size={20} />
                </span>
                <span className="text-xs font-medium text-ink">{action.label}</span>
              </Link>
            );
          })}
        </nav>
      </Section>

      <ManagementEntry />

      <div className="px-4">
        <Card>
          {summary.isPending ? (
            <div className="space-y-3">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-7 w-44" />
              <Skeleton className="h-3 w-56" />
            </div>
          ) : summary.isError ? (
            <div>
              <p className="text-sm font-medium text-ink-2">累计服务时长</p>
              <p className="mt-2 text-sm text-ink-2">暂时无法查看时长，请稍后再试。</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button variant="ghost" size="sm" loading={summary.isFetching} onClick={() => void summary.refetch()}>
                  重试
                </Button>
                <ButtonLink to="/ledger" variant="ghost" size="sm" iconRight={<ChevronRight size={15} />}>
                  查看时长
                </ButtonLink>
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-x-3">
                <div>
                  <p className="text-sm text-ink-2">累计服务时长</p>
                  <p className="tabular wrap-anywhere">
                    <strong className="text-xl font-semibold">{committed == null ? '—' : fmtDecimal(committed)}</strong>
                    <span className="ml-1 text-sm text-ink-2">小时</span>
                  </p>
                </div>
                <ButtonLink to="/ledger" variant="ghost" size="sm" className="px-1 text-navy" iconRight={<ChevronRight size={15} />}>
                  查看时长
                </ButtonLink>
              </div>
              <p className="mt-1 text-sm text-ink-2">
                {inFlight > 0 ? `另有 ${fmtDecimal(inFlight)} 小时在审核中` : '以最新认定结果为准'}
              </p>
              <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t border-hairline pt-2 text-sm text-ink-2">
                <div className="flex gap-1"><dt>参与活动</dt><dd className="tabular text-ink">{summary.data.activityCount} 场</dd></div>
                <div className="flex gap-1"><dt>服务记录</dt><dd className="tabular text-ink">{summary.data.recordCount} 条</dd></div>
                <div className="flex gap-1"><dt>贡献分</dt><dd className="tabular text-ink">{fmtDecimal(asNumber(summary.data.contributionPoints) ?? 0)}</dd></div>
              </dl>
            </>
          )}
        </Card>
      </div>

      <Section
        title="开放报名"
        action={
          <Link to="/activities?tab=available" className="inline-flex min-h-11 min-w-11 items-center justify-center gap-0.5 font-medium text-navy">
            全部
            <ChevronRight size={15} />
          </Link>
        }
      >
        {available.isPending ? (
          <div className="space-y-2.5" aria-hidden>
            <Skeleton className="h-24 rounded-card" />
            <Skeleton className="h-24 rounded-card" />
          </div>
        ) : available.isError && !available.data ? (
          <ErrorState title="开放报名活动暂时加载失败" description="请检查网络后重新加载。" onRetry={() => void available.refetch()} className="py-6" />
        ) : upcoming.length === 0 ? (
          <EmptyState title="暂时没有开放报名的活动" description="有新活动发布后会出现在这里。" className="py-8" />
        ) : (
          <div className="space-y-2.5">
            {upcoming.map((item) => (
              <ActivityCard
                key={item.id}
                id={item.id}
                title={item.title}
                activityTypeCode={item.activityTypeCode}
                startAt={item.startAt}
                endAt={item.endAt}
                location={item.location}
              />
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
