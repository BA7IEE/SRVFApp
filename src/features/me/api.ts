import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { qk } from '@/api/query';
import type { Dict } from '@/lib/labels';

/**
 * 「我的」域的查询键与读取 hook。
 *
 * 键统一以 ['me', ...] 开头：invalidate qk.me（['me']）会一并失效本域的全部查询。
 * 资料页复用跨 feature 的 qk.profile（['me', 'profile']）。
 */
export const meKeys = {
  account: ['me', 'account'] as const,
  avatar: ['me', 'avatar'] as const,
  wechat: ['me', 'wechat'] as const,
  wecom: ['me', 'wecom'] as const,
  teamJoin: ['me', 'team-join'] as const,
};

/** 后端契约版本（src/api/generated/* 的头部声明；生成器没有把它导出成值）。 */
export const CONTRACT_VERSION = '0.72.0';

/**
 * 企业微信授权跳转会整页刷新，state 本身看不出是「登录」还是「本人换绑」：
 * 发起方在跳转前把意图写进 sessionStorage，回调页读一次就删。
 */
export const WECOM_INTENT_KEY = 'srvf.wecom.intent';
export const WECOM_INTENT_BIND_SELF = 'bind-self';
/** 登录时发现企业微信身份未绑定账号：重新授权一次，这次要拿绑定票据。 */
export const WECOM_INTENT_BIND = 'bind';

export function useMyProfile(enabled = true) {
  return useQuery({
    queryKey: qk.profile,
    queryFn: async () => (await api.app.AppMeControllerGetMyProfile()).data,
    enabled,
  });
}

export function useMyAccount(enabled = true) {
  return useQuery({
    queryKey: meKeys.account,
    queryFn: async () => (await api.app.AppMeControllerGetMeAccount()).data,
    enabled,
  });
}

/** 头像的签名地址短 TTL，过期后重新拉取即可。 */
export function useMyAvatar(enabled = true) {
  return useQuery({
    queryKey: meKeys.avatar,
    queryFn: async () => (await api.app.AppMeControllerGetMyAvatar()).data,
    enabled,
  });
}

export function useMyWechat(enabled = true) {
  return useQuery({
    queryKey: meKeys.wechat,
    queryFn: async () => (await api.app.AppMeControllerGetMyWechat()).data,
    enabled,
  });
}

export function useMyWecom(enabled = true) {
  return useQuery({
    queryKey: meKeys.wecom,
    queryFn: async () => (await api.app.AppMeControllerGetMyWecom()).data,
    enabled,
  });
}

/** 本人当前入队进度；没有申请时后端返 28202（404），由页面识别成空状态。 */
export function useTeamJoinApplication(enabled = true) {
  return useQuery({
    queryKey: meKeys.teamJoin,
    queryFn: async () => (await api.app.TeamJoinApplicationsAppControllerCurrent()).data,
    enabled,
    retry: false,
  });
}

// ───────────────────────── 入队申请字典 ─────────────────────────

export const TEAM_JOIN_STATUS: Dict = {
  joining: { label: '考核中', tone: 'navy' },
  pending_evaluation: { label: '待综合评估', tone: 'warn' },
  approved: { label: '评估通过', tone: 'ok' },
  joined: { label: '已入队', tone: 'ok' },
  rejected: { label: '未通过', tone: 'danger' },
};

export const TEAM_JOIN_ELIMINATION: Dict = {
  evaluation: { label: '综合评估未通过', tone: 'danger' },
  'gate-timeout': { label: '门槛超期', tone: 'warn' },
  'already-enrolled': { label: '已由另一条申请入队', tone: 'neutral' },
};

export const TEAM_JOIN_GATE: Dict = {
  fitness: { label: '基础体能' },
  'first-aid-training': { label: '初级救援培训' },
  military: { label: '军训（2 天 2 夜）' },
  psych: { label: '心理测试' },
  interview: { label: '部门面试' },
  'dept-assessment': { label: '部门考核' },
  'entry-exam': { label: '入队普考' },
  'intermediate-outdoor': { label: '中级户外资质' },
  'team-water': { label: '水域救援队考核' },
  'team-urban': { label: '城市搜救队考核' },
  'team-mountain': { label: '山地救援队考核' },
  'team-high': { label: '高空救援队考核' },
};

/** 门槛的有效期口径（后端 team-join.constants.ts 的 GATE_VALIDITY）。 */
export const TEAM_JOIN_GATE_VALIDITY: Record<string, string> = {
  fitness: '本轮有效',
  'first-aid-training': '3 年内有效',
  military: '2 年内有效',
  psych: '本轮有效',
  interview: '本轮有效',
  'dept-assessment': '本轮有效，可延期',
  'entry-exam': '本轮有效',
  'intermediate-outdoor': '长期有效',
  'team-water': '本轮有效',
  'team-urban': '本轮有效',
  'team-mountain': '本轮有效',
  'team-high': '本轮有效',
};

/** 贡献分门槛（后端 CONTRIBUTION_THRESHOLD）。 */
export const TEAM_JOIN_CONTRIBUTION_THRESHOLD = 5;

/**
 * 入队候选部门目录（前端交付同步）。
 *
 * 后端不提供「发起申请前」的轮次查询（docs/handoff/miniapp.md：首提交流程的部门数据来源沿现有产品配置 /
 * 前端交付同步），发起申请时只能由前端给出可选项；已有申请后以接口回显的 openOrganizationIds 为准。
 * 真实环境上线前需要把这里的 id 换成真实组织 id。
 */
export const TEAM_JOIN_ORGANIZATIONS: readonly { id: string; name: string }[] = [
  { id: 'org-mountain', name: '山地专业救援队' },
  { id: 'org-water', name: '水域专业救援队' },
  { id: 'org-city', name: '城市专业救援队' },
  { id: 'org-support', name: '救援保障队' },
  { id: 'org-training', name: '培训部' },
];

/** 目录里查不到时原样回显 id，不吞掉信息。 */
export function organizationName(id: string): string {
  return TEAM_JOIN_ORGANIZATIONS.find((organization) => organization.id === id)?.name ?? '组织名称暂不可用';
}
