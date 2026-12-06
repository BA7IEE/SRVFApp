import type { MockDb, MockTeamJoinApplication, MockTeamJoinGate } from '../types';

/**
 * 会员内容域种子：通知、内容、证书、保险、入队申请。
 *
 * 本文件只写 db.teamJoin（入队申请演示数据）；通知 / 内容 / 证书 / 保险由账本域的 seed 负责。
 *
 * MockDb 没有「入队轮」表，所以开放轮的配置由本文件的常量给出，handler 校验候选部门时读它；
 * 每条申请记录里存一份轮次快照，投影时按记录回显（与后端「按申请所属轮次回显」一致）。
 */

/** 开放入队轮的配置（MockDb 没有轮次表，由本域常量给出；申请记录里存快照）。 */
export interface TeamJoinCycle {
  cycleId: string;
  cycleName: string;
  cycleYear: number;
  /** 本轮开放申请的部门；空数组表示全部 ACTIVE 部门。 */
  openOrganizationIds: string[];
  maxTargetOrgs: number;
}

/** 演示用的开放入队轮。 */
export const TEAM_JOIN_OPEN_CYCLE: TeamJoinCycle = {
  cycleId: 'tjc-2026',
  cycleName: '2026 年度入队',
  cycleYear: 2026,
  openOrganizationIds: ['org-mountain', 'org-water', 'org-city', 'org-support', 'org-training'],
  maxTargetOrgs: 2,
};

/** 8 项通用门槛（计入 generalGatesSatisfied）。 */
export const GENERAL_GATE_CODES = [
  'fitness',
  'first-aid-training',
  'military',
  'psych',
  'interview',
  'dept-assessment',
  'entry-exam',
  'intermediate-outdoor',
] as const;

/** 4 项专业队门槛（选了对应专业队才要求，不计入通用 8 项）。 */
export const PROFESSIONAL_GATE_CODES = ['team-water', 'team-urban', 'team-mountain', 'team-high'] as const;

export interface DemoGateMark {
  passed: boolean;
  /** 实际完成日（ISO）。 */
  completionDate: string;
  /** 延长期（仅部门考核可设）。 */
  extendedUntil?: string;
}

/**
 * 生成 12 项门槛实况。未标记的门槛 marked=false / passed=null / satisfied=false。
 * 演示记录里的 satisfied 直接按「已通过且在有效期内」写死（完成日都落在有效期内）。
 */
export function buildTeamJoinGates(marks: Partial<Record<string, DemoGateMark>> = {}): MockTeamJoinGate[] {
  const professional = new Set<string>(PROFESSIONAL_GATE_CODES);
  return [...GENERAL_GATE_CODES, ...PROFESSIONAL_GATE_CODES].map((code) => {
    const mark = marks[code];
    return {
      code,
      professional: professional.has(code),
      marked: !!mark,
      passed: mark ? mark.passed : null,
      satisfied: !!mark && mark.passed,
      completionDate: mark?.completionDate ?? null,
      extendedUntil: mark?.extendedUntil ?? null,
    };
  });
}

/** 通用 8 项是否全部满足（贡献分另算）。 */
export function generalGatesSatisfied(gates: MockTeamJoinGate[]): boolean {
  return gates.filter((gate) => !gate.professional).every((gate) => gate.satisfied);
}

export function seedPeople(db: MockDb): void {
  // 周沫（m-03，志愿者）上一轮的申请：已结束，方便演示「当前申请 + 发起新一轮」。
  const gates = buildTeamJoinGates({
    fitness: { passed: true, completionDate: '2025-03-08T00:00:00.000Z' },
    'first-aid-training': { passed: true, completionDate: '2025-03-08T00:00:00.000Z' },
    military: { passed: true, completionDate: '2025-03-15T00:00:00.000Z' },
    psych: { passed: true, completionDate: '2025-03-15T00:00:00.000Z' },
    interview: { passed: true, completionDate: '2025-03-22T00:00:00.000Z' },
    'entry-exam': { passed: false, completionDate: '2025-03-22T00:00:00.000Z' },
  });
  const application: MockTeamJoinApplication = {
    id: 'tja-2025-0001',
    memberId: 'm-03',
    cycleId: 'tjc-2025',
    cycleName: '2025 年度入队',
    cycleYear: 2025,
    statusCode: 'rejected',
    targetOrganizationIds: ['org-city'],
    openOrganizationIds: [...TEAM_JOIN_OPEN_CYCLE.openOrganizationIds],
    maxTargetOrgs: TEAM_JOIN_OPEN_CYCLE.maxTargetOrgs,
    selectedOrganizationId: null,
    gates,
    generalGatesSatisfied: generalGatesSatisfied(gates),
    contributionPoints: '0',
    contributionSatisfied: false,
    evaluationNote: '综合评估未通过：入队普考未达标，补齐后可在本轮重新申请。',
    eliminationStage: 'evaluation',
    createdAt: '2025-03-01T02:00:00.000Z',
  };
  db.teamJoin.push(application);
}
