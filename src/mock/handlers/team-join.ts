import type { AppGateStatusDto, AppTeamJoinApplicationDto } from '@/api/generated/app/types';
import { toNullable } from '@/lib/nullable';
import { fail, requireMember, route, type RouteContext, type RouteDef } from '../kit';
import {
  buildTeamJoinGates,
  generalGatesSatisfied,
  TEAM_JOIN_OPEN_CYCLE,
  type TeamJoinCycle,
} from '../seed/people';
import type { MockDb, MockMember, MockTeamJoinApplication } from '../types';

/**
 * 入队申请（队员自助面）。
 *
 * - 查进度：本人最近一条申请（不论状态）+ 门槛实况 + 实时贡献值；无申请 28202。
 * - 发起：仅「未入队志愿者」可发起（28210）；同轮已有进行中的申请 28203。
 * - 改候选：仅本人 + joining 态（28240）；候选须存在、属于本轮开放清单且不超过轮上限。
 *
 * 候选部门的校验顺序与后端一致：DTO 形状（40000）→ 去重后超上限（28242）→ 组织不存在（11001）
 * → 不在开放清单（28242）。MockOrganization 没有状态字段，演示数据里的组织都视为 ACTIVE。
 * 贡献值按后端口径读 db.ledger 的已入账 credited 净额：账本日早于入队年 4-1（北京时间，exclusive）。
 * 账本由结算 / 时长 / 更正域写入后重建（domain/ledger.ts），这里只读。
 */

const VOLUNTEER_GRADE_CODE = 'volunteer';
const VOLUNTEER_ORG_ID = 'org-volunteer';
const CONTRIBUTION_THRESHOLD = 5;
/** DTO 的数组上限：3 项及以上直接 40000。 */
const TARGET_ORGS_MAX = 2;
const ORG_ID_MAX = 64;
const LIVE_STATUS_CODES = ['joining', 'pending_evaluation', 'approved'];

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** 「未入队志愿者」：志愿者级别且只挂在志愿者归口部门；或历史口径（无级别且无部门）。 */
function isUnenrolledVolunteer(member: MockMember): boolean {
  if (member.gradeCode === VOLUNTEER_GRADE_CODE) {
    return member.organizationIds.length === 1 && member.organizationIds[0] === VOLUNTEER_ORG_ID;
  }
  return member.gradeCode === null && member.organizationIds.length === 0;
}

/** 截至入队年 3-31 的已入账贡献分（账本日 exclusive 早于 4-1）。 */
function contributionPoints(db: MockDb, memberId: string, cycleYear: number): number {
  const cutoff = `${cycleYear}-04-01`;
  let total = 0;
  for (const entry of db.ledger) {
    if (entry.memberId !== memberId || entry.ledgerDate >= cutoff) continue;
    total += entry.creditedPointsDelta;
  }
  return round4(total);
}

function toDto(db: MockDb, record: MockTeamJoinApplication): AppTeamJoinApplicationDto {
  const points = contributionPoints(db, record.memberId, record.cycleYear);
  const gates: AppGateStatusDto[] = record.gates.map((gate) => ({
    code: gate.code,
    professional: gate.professional,
    marked: gate.marked,
    passed: toNullable(gate.passed),
    satisfied: gate.satisfied,
    completionDate: toNullable(gate.completionDate),
    extendedUntil: toNullable(gate.extendedUntil),
  }));
  return {
    id: record.id,
    cycleId: record.cycleId,
    cycleName: record.cycleName,
    cycleYear: record.cycleYear,
    statusCode: record.statusCode,
    targetOrganizationIds: [...record.targetOrganizationIds],
    openOrganizationIds: [...record.openOrganizationIds],
    maxTargetOrgs: Math.min(record.maxTargetOrgs, TARGET_ORGS_MAX),
    selectedOrganizationId: toNullable(record.selectedOrganizationId),
    gates,
    generalGatesSatisfied: generalGatesSatisfied(record.gates),
    contributionPoints: String(points),
    contributionSatisfied: points >= CONTRIBUTION_THRESHOLD,
    evaluationNote: toNullable(record.evaluationNote),
    eliminationStage: toNullable(record.eliminationStage),
    createdAt: record.createdAt,
  };
}

function validateTargets(ctx: RouteContext, cycle: TeamJoinCycle): string[] {
  const raw = ctx.body.targetOrganizationIds;
  if (!Array.isArray(raw) || raw.length === 0) throw fail.badRequest('至少选择一个目标部门');
  if (raw.length > TARGET_ORGS_MAX) throw fail.badRequest(`目标部门最多选择 ${TARGET_ORGS_MAX} 个`);
  if (raw.some((value) => typeof value !== 'string' || value.length === 0 || value.length > ORG_ID_MAX)) {
    throw fail.badRequest('目标部门参数不正确');
  }
  const unique = [...new Set(raw as string[])];
  if (unique.length > Math.min(cycle.maxTargetOrgs, TARGET_ORGS_MAX)) {
    throw fail.conflict('选定部门不在候选范围，或专业队考核未通过，无法入队', 28242);
  }
  if (unique.some((id) => !ctx.db.organizations.some((organization) => organization.id === id))) {
    throw fail.notFound('组织节点不存在', 11001);
  }
  if (cycle.openOrganizationIds.length > 0 && unique.some((id) => !cycle.openOrganizationIds.includes(id))) {
    throw fail.conflict('选定部门不在候选范围，或专业队考核未通过，无法入队', 28242);
  }
  return unique;
}

export const teamJoinRoutes: RouteDef[] = [
  route('GET', '/api/app/v1/me/team-join/applications/current', (ctx) => {
    const member = requireMember(ctx);
    const record = ctx.db.teamJoin
      .filter((application) => application.memberId === member.id)
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))[0];
    if (!record) throw fail.notFound('入队申请不存在', 28202);
    return toDto(ctx.db, record);
  }),

  route('POST', '/api/app/v1/me/team-join/applications', (ctx) => {
    const member = requireMember(ctx);
    if (!isUnenrolledVolunteer(member)) throw fail.conflict('你已在队（已有部门/级别），无需再次入队', 28210);
    const targets = validateTargets(ctx, TEAM_JOIN_OPEN_CYCLE);
    const duplicate = ctx.db.teamJoin.some(
      (application) =>
        application.memberId === member.id &&
        application.cycleId === TEAM_JOIN_OPEN_CYCLE.cycleId &&
        LIVE_STATUS_CODES.includes(application.statusCode),
    );
    if (duplicate) throw fail.conflict('本轮你已发起入队申请，请勿重复发起', 28203);

    const gates = buildTeamJoinGates();
    const record: MockTeamJoinApplication = {
      id: ctx.id('tja'),
      memberId: member.id,
      cycleId: TEAM_JOIN_OPEN_CYCLE.cycleId,
      cycleName: TEAM_JOIN_OPEN_CYCLE.cycleName,
      cycleYear: TEAM_JOIN_OPEN_CYCLE.cycleYear,
      statusCode: 'joining',
      targetOrganizationIds: targets,
      openOrganizationIds: [...TEAM_JOIN_OPEN_CYCLE.openOrganizationIds],
      maxTargetOrgs: TEAM_JOIN_OPEN_CYCLE.maxTargetOrgs,
      selectedOrganizationId: null,
      gates,
      generalGatesSatisfied: generalGatesSatisfied(gates),
      contributionPoints: '0',
      contributionSatisfied: false,
      evaluationNote: null,
      eliminationStage: null,
      createdAt: ctx.now.toISOString(),
    };
    ctx.db.teamJoin.push(record);
    return toDto(ctx.db, record);
  }),

  route('PATCH', '/api/app/v1/me/team-join/applications/:id/targets', (ctx) => {
    const member = requireMember(ctx);
    // 他人 / 不存在统一 404，防侧信道。
    const record = ctx.db.teamJoin.find(
      (application) => application.id === ctx.params.id && application.memberId === member.id,
    );
    if (!record) throw fail.notFound('入队申请不存在', 28202);
    if (record.statusCode !== 'joining') throw fail.conflict('该入队申请当前状态不允许此操作', 28240);
    // 候选按申请所属的那一轮校验（与后端 lockedRow.cycle 一致）。
    record.targetOrganizationIds = validateTargets(ctx, {
      cycleId: record.cycleId,
      cycleName: record.cycleName,
      cycleYear: record.cycleYear,
      openOrganizationIds: record.openOrganizationIds,
      maxTargetOrgs: record.maxTargetOrgs,
    });
    return toDto(ctx.db, record);
  }),
];
