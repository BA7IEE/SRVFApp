import { Link } from 'react-router-dom';
import {
  Award,
  Bell,
  BookOpen,
  ChevronRight,
  ClipboardCheck,
  FileText,
  IdCard,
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
import { MEMBER_GRADE, MEMBER_STATUS, labelOf, toneOf } from '@/lib/labels';
import { Avatar, Card, List, ListRow, PageHeader, Section, Skeleton, StatusBadge } from '@/ui';
import { useMyAvatar } from './api';
import { useRosterChoices } from './roster-api';

/** 分组入口：图标 + 名称 + 目标路由。 */
const PARTICIPATION_ENTRIES = [
  { to: '/my/registrations', label: '我的报名', hint: '报名状态与审核结果', icon: ClipboardCheck },
  { to: '/ledger', label: '时长与贡献明细', hint: '服务时长与贡献分', icon: BookOpen },
  { to: '/ledger/proof', label: '时长明细', hint: '查看分类时长与记录', icon: ScrollText },
  { to: '/my/certificates', label: '证书', hint: '资质与核验状态', icon: Award },
  { to: '/my/insurances', label: '保险', hint: '自购保单与审核', icon: ShieldCheck },
  { to: '/my/credential', label: '我的签到二维码', hint: '现场出示给负责人扫码', icon: IdCard },
] as const;

const ACCOUNT_ENTRIES = [
  { to: '/me/profile', label: '个人资料', hint: '昵称与队员信息', icon: UserCog },
  { to: '/me/account', label: '账号与安全', hint: '密码、手机号与绑定', icon: ShieldCheck },
  { to: '/me/team-join', label: '入队申请', hint: '申请进度与门槛', icon: UserPlus },
  { to: '/me/settings', label: '设置', hint: '外观与账号设置', icon: Settings },
] as const;

function IdentityCard() {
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
      <Link to="/me/profile" className="block rounded-card focus-visible:outline-none">
        <Card className="flex items-center gap-4 transition-colors active:bg-surface-2">
          {avatar.isPending ? (
            <Skeleton className="size-20 shrink-0 rounded-full" />
          ) : (
            <Avatar src={avatar.data?.accessUrl ?? null} name={name} size="xl" />
          )}
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-xl font-semibold tracking-tight text-ink">{name}</h2>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {grade && (
                <StatusBadge tone={toneOf(MEMBER_GRADE, grade)}>{labelOf(MEMBER_GRADE, grade)}</StatusBadge>
              )}
              {memberStatus && (
                <StatusBadge tone={toneOf(MEMBER_STATUS, memberStatus)}>
                  {labelOf(MEMBER_STATUS, memberStatus)}
                </StatusBadge>
              )}
            </div>
            <dl className="mt-2.5 space-y-1 text-sm">
              <div className="flex gap-2">
                <dt className="shrink-0 text-ink-3">队员编号</dt>
                <dd className="truncate text-ink-2 tabular">{memberNo || '—'}</dd>
              </div>
              {organization && (
                <div className="flex gap-2">
                  <dt className="shrink-0 text-ink-3">所属组织</dt>
                  <dd className="truncate text-ink-2">{organization}</dd>
                </div>
              )}
            </dl>
          </div>
          <ChevronRight aria-hidden size={16} className="shrink-0 text-ink-3" />
        </Card>
      </Link>
    </div>
  );
}

export default function MePage() {
  const capabilities = useCapabilities();
  const roster = useRosterChoices('entry');
  const unread = useUnreadCount();
  const source = useSettings((settings) => settings.source);

  return (
    <div className="space-y-6">
      <PageHeader title="我的" />

      <IdentityCard />

      <Section title="我的参与">
        <List>
          {roster.choices.length > 0 && (
            <ListRow
              to="/my/group-rosters"
              title={roster.title}
              subtitle="按姓名或完整编号查找队员"
              leading={
                <span className="flex size-9 items-center justify-center rounded-[10px] bg-surface-2 text-ink">
                  <Users size={18} />
                </span>
              }
            />
          )}
          {PARTICIPATION_ENTRIES.map((entry) => (
            <ListRow
              key={entry.to}
              to={entry.to}
              title={entry.label}
              subtitle={entry.hint}
              leading={
                <span className="flex size-9 items-center justify-center rounded-[10px] bg-surface-2 text-ink">
                  <entry.icon size={18} />
                </span>
              }
            />
          ))}
        </List>
      </Section>

      <Section title="通知与内容">
        <List>
          <ListRow
            to="/notifications"
            title="通知"
            subtitle="活动提醒和通知"
            leading={
              <span className="flex size-9 items-center justify-center rounded-[10px] bg-surface-2 text-ink">
                <Bell size={18} />
              </span>
            }
            meta={
              unread === 0 ? '全部已读' : unread !== undefined && (
                <span className="font-medium text-brand">{unread} 条未读</span>
              )
            }
          />
          <ListRow
            to="/contents"
            title="内容"
            subtitle="公告、公示与简报"
            leading={
              <span className="flex size-9 items-center justify-center rounded-[10px] bg-surface-2 text-ink">
                <FileText size={18} />
              </span>
            }
          />
        </List>
      </Section>

      <Section title="账号">
        <List>
          {ACCOUNT_ENTRIES.map((entry) => (
            <ListRow
              key={entry.to}
              to={entry.to}
              title={entry.label}
              subtitle={entry.to === '/me/team-join' && source === 'real' ? '申请暂未开放，可查看已有进度' : entry.hint}
              leading={
                <span className="flex size-9 items-center justify-center rounded-[10px] bg-surface-2 text-ink">
                  <entry.icon size={18} />
                </span>
              }
            />
          ))}
        </List>
      </Section>
      {capabilities && !capabilities.managed.canViewManagedActivities && <ManagementRefresh />}
    </div>
  );
}
