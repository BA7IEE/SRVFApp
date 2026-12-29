import { EffectiveAction } from '@/features/manage/EffectiveAction';
import { Link } from 'react-router-dom';
import {
  Award,
  Bell,
  BookOpen,
  ChevronRight,
  ClipboardCheck,
  FileText,
  QrCode,
  ScrollText,
  Settings,
  ShieldCheck,
  UserCog,
  UserPlus,
  Users,
} from 'lucide-react';
import { ManagementRefresh } from '@/features/manage/ManagementRefresh';
import { useCapabilities, useMe } from '@/auth/session';
import { useSettings } from '@/api/settings';
import { useUnreadCount } from '@/app/AppLayout';
import { asText } from '@/lib/nullable';
import { MEMBER_GRADE, MEMBER_STATUS, labelOf } from '@/lib/labels';
import { Avatar, List, ListRow, PageHeader, Section, Skeleton } from '@/ui';
import { useMyAvatar } from './api';
import { useRosterChoices } from './roster-api';

const SERVICE_ENTRIES = [
  { to: '/my/registrations', label: '我的报名', hint: '报名状态与审核结果', icon: ClipboardCheck, tone: 'bg-brand-tint text-navy' },
  { to: '/ledger', label: '时长与贡献明细', hint: '查入账记录和审核进度', icon: BookOpen, tone: 'bg-info-tint text-info-ink' },
  { to: '/ledger/proof', label: '时长明细', hint: '按日期查分类和时长', icon: ScrollText, tone: 'bg-info-tint text-info-ink' },
  { to: '/my/certificates', label: '证书', hint: '资质与核验状态', icon: Award, tone: 'bg-gold-tint text-gold-ink' },
  { to: '/my/insurances', label: '保险', hint: '自购保单与审核', icon: ShieldCheck, tone: 'bg-ok-tint text-ok-ink' },
] as const;

const ACCOUNT_ENTRIES = [
  { to: '/me/profile', label: '个人资料', hint: '昵称与队员档案信息', icon: UserCog, tone: 'bg-brand-tint text-navy' },
  { to: '/me/account', label: '账号与安全', hint: '密码、手机号与企微绑定', icon: ShieldCheck, tone: 'bg-ok-tint text-ok-ink' },
  { to: '/me/team-join', label: '入队申请', hint: '申请进度与门槛清单', icon: UserPlus, tone: 'bg-gold-tint text-gold-ink' },
  { to: '/me/settings', label: '设置', hint: '深浅色外观与退出登录', icon: Settings, tone: 'bg-surface-2 text-ink-2' },
] as const;

function IdentityHeroCard() {
  const me = useMe();
  const avatar = useMyAvatar(!!me);
  const name = asText(me?.realName) || asText(me?.nickname) || me?.username || '';
  const realName = asText(me?.realName);
  const memberLabel = asText(me?.memberLabel) ?? '';
  const grade = asText(me?.gradeCode);
  const memberNo = asText(me?.memberNo);
  const memberStatus = me?.memberStatus ?? null;
  // App 契约里没有「所属组织」字段：只有 memberLabel。演示数据的 label 是「姓名 · 组织」，
  // 真实后端是「编号 · 姓名(外号)」——只有前者能安全拆出组织名，拆不出就不显示这一行。
  const organization =
    realName && memberLabel.startsWith(`${realName} · `) ? memberLabel.slice(realName.length + 3) : null;

  return (
    <div className="px-4">
      <div className="srvf-hero-surface overflow-hidden rounded-[22px] text-white">
        <Link
          to="/me/profile"
          className="flex items-center gap-3.5 px-5 pt-5 pb-4 transition-colors active:bg-white/8"
        >
          {avatar.isPending ? (
            <Skeleton className="size-15 shrink-0 rounded-full bg-white/20" />
          ) : (
            <Avatar src={avatar.data?.accessUrl ?? null} name={name} size="lg" tone="inverse" />
          )}
          <div className="min-w-0 flex-1">
            <h2 className="wrap-anywhere text-xl font-bold tracking-tight text-white">{name}</h2>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {grade && (
                <span className="inline-flex h-5 items-center rounded-full bg-[#f5cf6e]/22 px-2.5 text-xs font-semibold text-[#fbe096] ring-1 ring-[#f5cf6e]/40">
                  {labelOf(MEMBER_GRADE, grade)}
                </span>
              )}
              {memberStatus && (
                <span className="inline-flex h-5 items-center rounded-full bg-white/15 px-2.5 text-xs font-medium text-white/90">
                  {labelOf(MEMBER_STATUS, memberStatus)}
                </span>
              )}
            </div>
          </div>
          <ChevronRight aria-hidden size={18} className="shrink-0 text-white/65" />
        </Link>

        {/* 队员编号与所属组织（保持编号完整不截断） */}
        <dl className="mx-5 space-y-1 border-t border-white/15 py-3 text-sm">
          <div className="flex gap-2">
            <dt className="shrink-0 text-white/70">队员编号</dt>
            <dd className="min-w-0 wrap-anywhere font-medium text-white tabular">{memberNo || '—'}</dd>
          </div>
          {organization && (
            <div className="flex gap-2">
              <dt className="shrink-0 text-white/70">所属组织</dt>
              <dd className="min-w-0 wrap-anywhere font-medium text-white/92">{organization}</dd>
            </div>
          )}
        </dl>

        {/* 高频现场亮码入口：直接嵌入队员证卡片底部，一键可达 */}
        <div className="bg-black/15 px-4 py-2.5">
          <Link
            to="/my/credential"
            className="flex min-h-11 items-center justify-between gap-3 rounded-[14px] bg-white/14 px-3.5 py-2 text-sm font-semibold text-white backdrop-blur-xs transition-colors active:bg-white/24"
          >
            <span className="flex items-center gap-2.5">
              <QrCode size={18} aria-hidden className="shrink-0 text-[#fbe096]" />
              <span>我的签到二维码</span>
            </span>
            <span className="flex items-center gap-1 text-xs font-normal text-white/80">
              现场出示
              <ChevronRight size={15} aria-hidden />
            </span>
          </Link>
        </div>
      </div>
    </div>
  );
}

export default function MePage() {
  const capabilities = useCapabilities();
  const roster = useRosterChoices('entry');
  const unread = useUnreadCount();
  const source = useSettings((settings) => settings.source);

  return (
    <div className="space-y-5 animate-rise">
      <PageHeader title="我的" className="pb-0" />

      <IdentityHeroCard />

      <Section title="通知与动态">
        <List>
          <ListRow
            to="/notifications"
            title="通知"
            subtitle="活动提醒和通知"
            leading={
              <span className="flex size-9 items-center justify-center rounded-[11px] bg-danger-tint text-danger">
                <Bell size={18} />
              </span>
            }
            meta={
              unread === 0 ? (
                <span className="text-xs text-ink-3">全部已读</span>
              ) : (
                unread !== undefined && (
                  <span className="inline-flex h-6 items-center rounded-full bg-danger px-2 text-xs font-bold text-white tabular">
                    {unread} 条未读
                  </span>
                )
              )
            }
          />
          <ListRow
            to="/contents"
            title="内容"
            subtitle="队内公告、公示与行动简报"
            leading={
              <span className="flex size-9 items-center justify-center rounded-[11px] bg-brand-tint text-navy">
                <FileText size={18} />
              </span>
            }
          />
        </List>
      </Section>

      <Section title="我的服务与资质">
        <List>
          {roster.choices.length > 0 && (
            <ListRow
              to="/my/group-rosters"
              title={roster.title}
              subtitle="按姓名或完整编号查找队员"
              leading={
                <span className="flex size-9 items-center justify-center rounded-[11px] bg-brand-tint text-navy">
                  <Users size={18} />
                </span>
              }
            />
          )}
          {SERVICE_ENTRIES.map((entry) => (
            <ListRow
              key={entry.to}
              to={entry.to}
              title={entry.label}
              subtitle={entry.hint}
              leading={
                <span className={`flex size-9 items-center justify-center rounded-[11px] ${entry.tone}`}>
                  <entry.icon size={18} />
                </span>
              }
            />
          ))}
        </List>
      </Section>

      <Section title="账号与设置">
        <List>
          {ACCOUNT_ENTRIES.map((entry) => (
            <ListRow
              key={entry.to}
              to={entry.to}
              title={entry.label}
              subtitle={
                entry.to === '/me/team-join' && source === 'real' ? '申请暂未开放，可查看已有进度' : entry.hint
              }
              leading={
                <span className={`flex size-9 items-center justify-center rounded-[11px] ${entry.tone}`}>
                  <entry.icon size={18} />
                </span>
              }
            />
          ))}
        </List>
      </Section>

      {capabilities && !capabilities.managed.canViewManagedActivities && <EffectiveAction />}
      {capabilities && !capabilities.managed.canViewManagedActivities && <ManagementRefresh />}
    </div>
  );
}
