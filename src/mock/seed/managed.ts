import { bj } from '@/lib/format';
import { hash } from '../kit';
import type { MockCollaborator, MockDb } from '../types';

/**
 * 管理端·活动本身的演示数据：责任关系（负责人 / 协办）、政策与模板目录补充、新建控制面。
 * 只写自己负责的集合（collaborators / catalog / controlPlane / counters 的自用前缀），
 * 不改 base 的集合。
 */

/** 演示库里只有 4 个账号；按成员找账号，找不到时用队长账号兜底（仅演示留痕）。 */
function userIdOf(db: MockDb, memberId: string | null): string {
  return db.users.find((user) => user.memberId === memberId)?.id ?? 'u-01';
}

function assignment(
  db: MockDb,
  input: Omit<MockCollaborator, 'assignedByUserId' | 'endedAt' | 'endedByUserId'> & {
    assignedByMemberId: string;
  },
): void {
  const { assignedByMemberId, ...rest } = input;
  db.collaborators.push({
    ...rest,
    endedAt: null,
    endedByUserId: null,
    assignedByUserId: userIdOf(db, assignedByMemberId),
  });
}

function seedResponsibilities(db: MockDb): void {
  const at = (day: number, hour: number, minute = 0) =>
    bj().add(day, 'day').hour(hour).minute(minute).second(0).millisecond(0).toDate().toISOString();

  // 负责人责任行：base 的 ownerMemberId 是「谁是负责人」的事实来源，这里补齐对应的责任记录。
  for (const activity of db.activities) {
    if (!activity.ownerMemberId) continue;
    assignment(db, {
      id: `own-${activity.id}`,
      activityId: activity.id,
      memberId: activity.ownerMemberId,
      responsibilityType: 'owner',
      canManageRegistrations: true,
      canManageAttendance: true,
      status: 'active',
      startedAt: activity.createdAt,
      source: 'publish',
      reason: '活动发布时确立负责人',
      assignedByMemberId: activity.initiatorMemberId ?? activity.ownerMemberId,
    });
  }

  // 在任协办：覆盖进行中、待结算、邀请制与已发布等不同阶段，便于演示权限差异。
  assignment(db, {
    id: 'col-01-01',
    activityId: 'act-01',
    memberId: 'm-13',
    responsibilityType: 'collaborator',
    canManageRegistrations: true,
    canManageAttendance: true,
    status: 'active',
    startedAt: at(-3, 9, 30),
    source: 'delegation',
    reason: '协助现场签到与报名审核',
    assignedByMemberId: 'm-01',
  });
  assignment(db, {
    id: 'col-03-01',
    activityId: 'act-03',
    memberId: 'm-13',
    responsibilityType: 'collaborator',
    canManageRegistrations: true,
    canManageAttendance: false,
    status: 'active',
    startedAt: at(-1, 15, 0),
    source: 'delegation',
    reason: '协助跟进邀请确认',
    assignedByMemberId: 'm-01',
  });
  assignment(db, {
    id: 'col-04-01',
    activityId: 'act-04',
    memberId: 'm-10',
    responsibilityType: 'collaborator',
    canManageRegistrations: false,
    canManageAttendance: true,
    status: 'active',
    startedAt: at(-4, 10, 0),
    source: 'delegation',
    reason: '协助核对考勤',
    assignedByMemberId: 'm-01',
  });
  assignment(db, {
    id: 'col-13-01',
    activityId: 'act-13',
    memberId: 'm-07',
    responsibilityType: 'collaborator',
    canManageRegistrations: true,
    canManageAttendance: false,
    status: 'active',
    startedAt: at(-2, 20, 0),
    source: 'delegation',
    reason: '协助报名审核',
    assignedByMemberId: 'm-02',
  });
  assignment(db, {
    id: 'col-14-01',
    activityId: 'act-14',
    memberId: 'm-10',
    responsibilityType: 'collaborator',
    canManageRegistrations: true,
    canManageAttendance: false,
    status: 'active',
    startedAt: at(-1, 9, 0),
    source: 'delegation',
    reason: '协助报名审核',
    assignedByMemberId: 'm-01',
  });
}

function seedCatalog(db: MockDb): void {
  const longAgo = bj().subtract(400, 'day').startOf('day').toDate().toISOString();
  const family = (id: string, code: string, name: string, categoryCode: string) => ({
    id,
    code,
    name,
    categoryCode,
  });

  db.catalog.templateVersions.push(
    {
      id: 'tv-rescue-v2',
      visibilityCode: 'department',
      code: 'rescue_mission_v2',
      name: '救援行动模板',
      version: 2,
      schemaVersion: 4,
      definitionHash: hash('tv-rescue-v2'),
      statusCode: 'active',
      activityTypeCode: 'rescue_mission',
      family: family('tf-rescue', 'rescue', '救援', 'rescue'),
      effectiveFrom: longAgo,
      effectiveTo: null,
      createdAt: longAgo,
      updatedAt: longAgo,
    },
    {
      id: 'tv-duty-v3',
      visibilityCode: 'internal',
      capacity: 12,
      code: 'wutongshan_duty_v3',
      name: '轮值模板',
      version: 3,
      schemaVersion: 3,
      definitionHash: hash('tv-duty-v3'),
      statusCode: 'active',
      activityTypeCode: 'wutongshan_duty',
      family: family('tf-duty', 'duty_rotation', '轮值', 'duty_rotation'),
      effectiveFrom: longAgo,
      effectiveTo: null,
      createdAt: longAgo,
      updatedAt: longAgo,
    },
  );

  db.catalog.timePolicies.push({
    policyId: 'tp-rescue',
    versionId: 'tp-rescue-v1',
    definitionHash: hash('tp-rescue-v1'),
    policyCode: 'rescue_time',
    policyName: '救援时长政策',
    effectiveFrom: longAgo,
    effectiveUntil: null,
  });
  db.catalog.contributionPolicies.push({
    policyId: 'cp-training',
    versionId: 'cp-training-v1',
    definitionHash: hash('cp-training-v1'),
    evaluatorVersion: 1,
    policyCode: 'training_contribution',
    policyName: '训练贡献政策',
    effectiveFrom: longAgo,
    effectiveUntil: null,
  });

  db.catalog.metricSets.push({
    id: 'ms-rescue',
    code: 'rescue_outcome',
    version: 1,
    schemaVersion: 1,
    definitionHash: hash('ms-rescue'),
    name: '救援行动成果指标集',
  });
  db.catalog.metricDefinitions['ms-rescue'] = [
    {
      key: 'actual_participant_count',
      sortOrder: 0,
      required: true,
      metricDefinitionId: 'md-count',
      definitionHash: hash('md-count'),
      definition: {
        schemaVersion: 1,
        code: 'actual_participant_count',
        version: 1,
        name: '实际参与人数',
        configuration: { kindCode: 'non_negative_integer', unit: '人', minimum: 0, maximum: 100000 },
      },
    },
    {
      key: 'actual_participation_hours',
      sortOrder: 1,
      required: true,
      metricDefinitionId: 'md-hours',
      definitionHash: hash('md-hours'),
      definition: {
        schemaVersion: 1,
        code: 'actual_participation_hours',
        version: 1,
        name: '实际参与时长',
        configuration: {
          kindCode: 'non_negative_decimal',
          unit: '小时',
          scale: 2,
          minimum: '0',
          maximum: '100000',
        },
      },
    },
    {
      key: 'rescue_completed',
      sortOrder: 2,
      required: false,
      metricDefinitionId: 'md-rescue-completed',
      definitionHash: hash('md-rescue-completed'),
      definition: {
        schemaVersion: 1,
        code: 'rescue_completed',
        version: 1,
        name: '任务是否完成',
        configuration: { kindCode: 'boolean', unit: null },
      },
    },
  ];
}

export function seedManaged(db: MockDb): void {
  seedResponsibilities(db);
  seedCatalog(db);
  // 新建控制面：演示库默认开放；需要演示「暂未开放 / 试点」时改这里的取值即可。
  db.controlPlane = { mode: 'active', creationAvailability: 'enabled' };
  // 自用 ID 前缀的计数器：新建活动与发布审核从演示数据之后继续编号。
  db.counters.act = Math.max(db.counters.act ?? 0, db.activities.length);
  db.counters.pr = Math.max(db.counters.pr ?? 0, 50);
}
