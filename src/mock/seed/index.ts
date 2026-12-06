import type { MockDb } from '../types';
import { seedBase } from './base';
import { seedJobs } from './jobs';
import { seedLedger } from './ledger';
import { seedManaged } from './managed';
import { seedManagedPeople } from './managed-people';
import { seedManagedSetup } from './managed-setup';
import { seedOnsite } from './onsite';
import { seedOutcomes } from './outcomes';
import { seedPeople } from './people';
import { seedSettlement } from './settlement';
import { seedTime } from './time';

/** 演示库结构版本：改动记录形状或种子数据时 +1，旧缓存会自动重新播种。 */
export const DB_VERSION = 3;

/**
 * 播种顺序有依赖：base（组织/成员/活动/报名/现场事件）→ 管理端（表单/规则/策略、人员、现场）
 * → 结算 → 时长 → 成果 → 会员内容 → 批任务 → 账本（由结算与时长推导，不手写）。
 * 各域 seed 只往自己负责的集合里写，不要改 base 的集合。
 */
export function createSeed(): MockDb {
  const db: MockDb = {
    version: DB_VERSION,
    seededAt: new Date().toISOString(),
    session: { userId: null, loginAt: null },
    counters: {},
    users: [],
    members: [],
    organizations: [],
    activities: [],
    sessions: [],
    positions: [],
    registrationForms: {},
    qualificationRules: {},
    registrations: [],
    participations: [],
    punchEvents: [],
    invitations: [],
    visitors: [],
    collaborators: [],
    allocationBatches: [],
    qrCredentials: [],
    uploadSessions: [],
    feedback: [],
    settlement: {},
    timeSettlement: {},
    timeCorrections: [],
    outcomes: {},
    policySelections: {},
    onsite: {},
    batchJobs: [],
    notifications: [],
    notificationReads: {},
    contents: [],
    certificates: [],
    insurances: [],
    teamJoin: [],
    ledger: [],
    timeProof: [],
    catalog: { timePolicies: [], contributionPolicies: [], metricSets: [], templateVersions: [], metricDefinitions: {}, metricBindings: [] },
    auth: { refreshTokens: {}, stepUpTokens: {}, bindingTickets: {}, resetCodes: {} },
    opKeys: {},
  };
  seedBase(db);
  seedManaged(db);
  seedManagedSetup(db);
  seedManagedPeople(db);
  seedOnsite(db);
  seedSettlement(db);
  seedTime(db);
  seedOutcomes(db);
  seedPeople(db);
  seedJobs(db);
  seedLedger(db);
  return db;
}
