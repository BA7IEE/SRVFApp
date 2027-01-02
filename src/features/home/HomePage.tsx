import { ManagementEntry } from '@/features/manage/ActivityEntry';
import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useParticipationSummary } from '@/features/ledger/api';
import {
  Award,
  Bell,
  ChevronRight,
  ClipboardCheck,
  QrCode,
  ScrollText,
  ShieldCheck,
  Sparkles,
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
  Section,
  Skeleton,
  StatusBadge,
} from '@/ui';
import { useAvailableActivities, useMyActivities } from '@/features/activities/api';
import { ActivityFacts } from '@/features/activities/components/ActivityFacts';
import { ActivityCard, PhaseBadge, phaseOf } from '@/features/activities/components/ActivityCard';

const QUICK_ACTIONS = [
  { to: '/my/registrations', label: '我的报名', icon: ClipboardCheck, tone: 'bg-brand-tint text-navy' },
  { to: '/ledger/proof', label: '时长明细', icon: ScrollText, tone: 'bg-info-tint text-info-ink' },
  { to: '/my/certificates', label: '证书', icon: Award, tone: 'bg-gold-tint text-gold-ink' },
  { to: '/my/insurances', label: '保险', icon: ShieldCheck, tone: 'bg-ok-tint text-ok-ink' },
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
  const totals = summary.data?.ledgerTotals;
  const committed = asNumber(summary.data?.totalServiceHours);
  const inFlight = asNumber(totals?.inFlightServiceHours) ?? 0;
  const nextPhase = next ? phaseOf(next.startAt, next.endAt) : null;
  const nextOngoing = nextPhase === 'ongoing';
  const upcoming = available.data?.pages[0]?.items.slice(0, 3) ?? [];

  return (
    <div className="space-y-5 animate-rise">
      {/* 队员顶部问候与高频工具栏：一键亮码 + 消息通知 */}
      <header className="flex items-center justify-between gap-3 px-4 pt-[calc(1rem+var(--safe-top))] pb-0.5">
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
        <div className="flex shrink-0 items-center gap-2">
          <IconButton
            label="出示签到二维码"
            size="sm"
            tone="surface"
            onClick={() => navigate('/my/credential')}
          >
            <QrCode size={19} className="text-navy" />
          </IconButton>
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
        </div>
      </header>

      {mine.isError && !mine.data && (
        <Section title="我的活动">
          <Card>
            <ErrorState
              title="我的活动暂时加载失败"
              description="请重新加载，或稍后到活动列表查看。"
              onRetry={() => void mine.refetch()}
              className="py-5"
            />
          </Card>
        </Section>
      )}

      {/* 此刻焦点任务：进行中采用高可视值勤卡，一眼锁定扫码考勤 */}
      {(next || mine.hasNextPage) && (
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
          {!next ? (
            <Card variant="tinted" className="text-sm text-ink-2">
              还有其他活动，点“全部”查看。
            </Card>
          ) : (
            <Card variant={nextOngoing ? 'live' : 'default'} className="relative overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <PhaseBadge startAt={next.startAt} endAt={next.endAt} />
                  {nextPhase === 'upcoming' && (
                    <span className="text-xs font-medium text-navy">{fmtRelative(next.startAt)}开始</span>
                  )}
                  {nextOngoing && <span className="text-xs font-semibold text-danger-ink">现场值勤中</span>}
                </div>
              </div>

              <h3 className="mt-2.5 text-lg font-bold leading-snug tracking-tight text-ink wrap-anywhere">
                {next.title}
              </h3>

              <div className="mt-2.5">
                <ActivityFacts startAt={next.startAt} endAt={next.endAt} location={next.location} />
              </div>

              {mine.hasNextPage && (
                <p className="mt-2.5 rounded-control bg-surface-2 px-3 py-1.5 text-xs text-ink-2">
                  还有其他活动，点“全部”查看。
                </p>
              )}

              <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-3">
                <ButtonLink
                  to={`/activities/${next.activityId}`}
                  variant="ghost"
                  size="sm"
                  className="px-2 text-navy"
                  iconRight={<ChevronRight size={16} />}
                >
                  活动详情
                </ButtonLink>
                {nextOngoing && (
                  <ButtonLink
                    to={`/activities/${next.activityId}/scan`}
                    variant="primary"
                    size="md"
                    icon={<QrCode size={18} />}
                  >
                    扫码考勤
                  </ButtonLink>
                )}
              </div>
            </Card>
          )}
        </Section>
      )}

      {/* 高频快捷入口：四宫格轻质感图标坞 */}
      <Section>
        <nav
          aria-label="常用"
          className="grid grid-cols-4 gap-1 rounded-card border border-hairline bg-surface p-2 shadow-card"
        >
          {QUICK_ACTIONS.map((action) => {
            const Icon = action.icon;
            return (
              <Link
                key={action.to}
                to={action.to}
                className="flex min-h-11 flex-col items-center justify-center gap-1.5 rounded-[14px] py-2 text-center transition-all duration-150 active:scale-95 active:bg-surface-2"
              >
                <span className={`flex size-10 items-center justify-center rounded-[13px] ${action.tone}`}>
                  <Icon size={20} strokeWidth={2} />
                </span>
                <span className="text-xs font-medium text-ink">{action.label}</span>
              </Link>
            );
          })}
        </nav>
      </Section>

      {/* 负责人与协办专属快捷入口 */}
      <ManagementEntry />

      {/* 荣誉服务时长汇总卡（SRVF 盾标深蓝英雄表面） */}
      <div className="px-4">
        {summary.isPending ? (
          <Card>
            <div className="space-y-3">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-9 w-40" />
              <Skeleton className="h-12 w-full rounded-[12px]" />
            </div>
          </Card>
        ) : summary.isError ? (
          <Card>
            <p className="text-sm font-semibold text-ink-2">累计服务时长</p>
            <p className="mt-1.5 text-sm text-ink-2">暂时无法查看时长，请稍后再试。</p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                loading={summary.isFetching}
                onClick={() => void summary.refetch()}
              >
                重试
              </Button>
              <ButtonLink
                to="/ledger"
                variant="ghost"
                size="sm"
                className="text-navy"
                iconRight={<ChevronRight size={15} />}
              >
                查看时长
              </ButtonLink>
            </div>
          </Card>
        ) : (
          <Card variant="hero" className="relative overflow-hidden">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="flex items-center gap-1.5 text-xs font-medium text-white/75">
                  <Sparkles size={13} aria-hidden className="text-gold" />
                  累计服务时长
                </p>
                <p className="mt-1.5 flex items-baseline gap-1.5 tabular wrap-anywhere">
                  <strong className="text-3xl font-bold tracking-tight text-white">
                    {committed == null ? '—' : fmtDecimal(committed)}
                  </strong>
                  <span className="text-sm font-medium text-white/80">小时</span>
                </p>
              </div>
              <Link
                to="/ledger"
                className="inline-flex min-h-11 shrink-0 items-center gap-0.5 rounded-full bg-white/14 px-3 text-xs font-semibold text-white backdrop-blur-xs transition-colors active:bg-white/24"
              >
                查看时长
                <ChevronRight size={14} />
              </Link>
            </div>

            <p className="mt-1.5 text-xs text-white/78">
              {inFlight > 0 ? `另有 ${fmtDecimal(inFlight)} 小时在审核中` : '以最新认定结果为准'}
            </p>

            <dl className="mt-3.5 grid grid-cols-3 divide-x divide-white/15 rounded-[14px] bg-white/10 py-2.5 text-center backdrop-blur-xs">
              <div className="px-2">
                <dt className="text-[11px] text-white/70">参与活动</dt>
                <dd className="mt-0.5 text-base font-bold text-white tabular">
                  {summary.data.activityCount} 场
                </dd>
              </div>
              <div className="px-2">
                <dt className="text-[11px] text-white/70">服务记录</dt>
                <dd className="mt-0.5 text-base font-bold text-white tabular">
                  {summary.data.recordCount} 条
                </dd>
              </div>
              <div className="px-2">
                <dt className="text-[11px] text-white/70">贡献分</dt>
                <dd className="mt-0.5 text-base font-bold text-white tabular">
                  {fmtDecimal(asNumber(summary.data.contributionPoints) ?? 0)}
                </dd>
              </div>
            </dl>
          </Card>
        )}
      </div>

      {/* 开放报名活动列表 */}
      <Section
        title="开放报名"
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
          <div className="space-y-3" aria-hidden>
            <Skeleton className="h-28 rounded-card" />
            <Skeleton className="h-28 rounded-card" />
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
              className="py-6"
            />
          </Card>
        ) : (
          <div className="space-y-3">
            {upcoming.map((item) => (
              <ActivityCard
                key={item.id}
                id={item.id}
                title={item.title}
                activityTypeCode={item.activityTypeCode}
                startAt={item.startAt}
                endAt={item.endAt}
                location={item.location}
                organizationName={item.organizationName}
                coverImageUrl={asText(item.coverImageUrl)}
              />
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
