import { bj } from '@/lib/format';
import { hash, mockToken } from '../kit';
import type {
  MockActivity,
  MockDb,
  MockMember,
  MockParticipation,
  MockPosition,
  MockPunchEvent,
  MockQrCredential,
  MockRegistration,
  MockRegistrationForm,
  MockSession,
  MockUser,
  PunchEventType,
  RegistrationStatus,
} from '../types';
import { DEMO_PASSWORD } from '../demo';

/** 所有演示账号的统一口令（定义在 demo.ts，页面也直接从那里取）。 */
export { DEMO_PASSWORD };

type ActivityInput = Partial<MockActivity> &
  Pick<
    MockActivity,
    | 'id'
    | 'code'
    | 'title'
    | 'activityTypeCode'
    | 'organizationId'
    | 'statusCode'
    | 'startAt'
    | 'endAt'
    | 'location'
    | 'initiatorMemberId'
    | 'ownerMemberId'
  >;

function addActivity(db: MockDb, input: ActivityInput): MockActivity {
  const activity: MockActivity = {
    description: null,
    allocationModeCode: 'first_come',
    capacity: null,
    genderRequirementCode: null,
    registrationDeadline: null,
    registrationNotes: null,
    isPublicRegistration: true,
    registrationModeCode: 'open_apply',
    visibilityCode: 'internal',
    requiresInsurance: false,
    defaultLocationRequired: true,
    defaultCheckInRadiusMeters: 200,
    archiveWaitingDays: 30,
    coverImageUrl: null,
    galleryImageUrls: [],
    workflowRevision: 1,
    origin: 'legacy',
    templateVersionId: null,
    publishReview: null,
    closureStatus: 'published',
    nextAction: null,
    archivedFromStatusCode: null,
    createdAt: bj().subtract(40, 'day').hour(10).toDate().toISOString(),
    updatedAt: bj().subtract(2, 'day').hour(10).toDate().toISOString(),
    deletedAt: null,
    ...input,
  };
  db.activities.push(activity);
  return activity;
}

interface SessionInput {
  longitude?: number;
  latitude?: number;
  id: string;
  activityId: string;
  code: string;
  name: string;
  startAt: string;
  endAt: string;
  locationText: string;
  sortOrder: number;
  checkInOpenAt?: string;
  checkInCloseAt?: string;
  checkOutOpenAt?: string;
  checkOutCloseAt?: string;
  capacity?: number | null;
  radiusMeters?: number | null;
  meetingPoint?: string | null;
}

function addSession(db: MockDb, input: SessionInput): MockSession {
  const shift = (iso: string, minutes: number) => new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();
  const session: MockSession = {
    meetingPoint: null,
    executionPoint: null,
    evacuationPoint: null,
    capacity: null,
    checkInOpenAt: shift(input.startAt, -30),
    checkInCloseAt: shift(input.startAt, 45),
    checkOutOpenAt: shift(input.endAt, -30),
    checkOutCloseAt: shift(input.endAt, 30),
    preparationStartAt: null,
    locationRequired: true,
    radiusMeters: 200,
    locationPolicySourceCode: 'session',
    accuracyWarningMeters: 50,
    lateGraceMinutes: 10,
    earlyLeaveThresholdMinutes: 30,
    statusCode: 'scheduled',
    workflowRevision: 1,
    createdAt: bj().subtract(30, 'day').toDate().toISOString(),
    updatedAt: bj().subtract(3, 'day').toDate().toISOString(),
    deletedAt: null,
    ...input,
  };
  db.sessions.push(session);
  return session;
}

interface PositionInput {
  id: string;
  activityId: string;
  sessionId: string | null;
  code: string;
  name: string;
  attendanceRoleCode: string;
  capacity: number | null;
  sortOrder: number;
  description?: string | null;
  equipmentNotes?: string | null;
}

function addPosition(db: MockDb, input: PositionInput): MockPosition {
  const position: MockPosition = {
    startAt: null,
    endAt: null,
    genderRequirementCode: null,
    locationRequired: null,
    radiusMeters: null,
    leaderMemberId: null,
    description: null,
    equipmentNotes: null,
    createdAt: bj().subtract(30, 'day').toDate().toISOString(),
    updatedAt: bj().subtract(3, 'day').toDate().toISOString(),
    deletedAt: null,
    ...input,
  };
  db.positions.push(position);
  return position;
}

interface RegistrationInput {
  id: string;
  activityId: string;
  memberId: string;
  status: RegistrationStatus;
  registeredAt: string;
  reviewedAt?: string | null;
  reviewNote?: string | null;
  cancelledAt?: string | null;
  cancelReason?: string | null;
  waitlistPosition?: number | null;
  placements?: { sessionId: string; positionId: string | null; role: string }[];
  preferences?: { sessionId: string; positionIds: string[] }[];
  answers?: { fieldCode: string; value?: unknown; uploadSessionId?: string }[];
  formVersion?: number | null;
  sourceCode?: MockRegistration['sourceCode'];
}

function addRegistration(db: MockDb, input: RegistrationInput): MockRegistration {
  const { placements, status, ...rest } = input;
  const registration: MockRegistration = {
    waitlistPosition: null,
    reviewedAt: null,
    reviewNote: null,
    cancelledAt: null,
    cancelReason: null,
    extras: null,
    formVersion: null,
    answers: [],
    preferences: [],
    sessionId: placements?.[0]?.sessionId ?? null,
    positionId: placements?.[0]?.positionId ?? null,
    sourceCode: 'self',
    revision: 1,
    revisionId: '',
    createdAt: input.registeredAt,
    updatedAt: input.reviewedAt ?? input.registeredAt,
    deletedAt: null,
    ...rest,
    statusCode: status,
  };
  registration.revisionId = `${registration.id}-r${registration.revision}`;
  db.registrations.push(registration);
  if (registration.statusCode === 'pass') {
    for (const placement of placements ?? []) {
      const participation: MockParticipation = {
        id: `pi-${registration.id}-${placement.sessionId}`,
        activityId: registration.activityId,
        sessionId: placement.sessionId,
        memberId: registration.memberId,
        registrationId: registration.id,
        positionId: placement.positionId,
        attendanceRoleCode: placement.role,
        statusCode: 'active',
        revision: 1,
        createdAt: registration.reviewedAt ?? registration.registeredAt,
      };
      db.participations.push(participation);
    }
  }
  return registration;
}

interface PunchInput {
  id?: string;
  activityId: string;
  sessionId: string;
  memberId: string;
  type: PunchEventType;
  at: string;
  distance?: number | null;
  accuracy?: number | null;
  geoVerified?: boolean;
  lowAccuracy?: boolean;
  reason?: string | null;
  targetEventId?: string | null;
  source?: MockPunchEvent['sourceCode'];
}

function addPunch(db: MockDb, input: PunchInput): MockPunchEvent {
  const participation = db.participations.find(
    (p) => p.activityId === input.activityId && p.sessionId === input.sessionId && p.memberId === input.memberId,
  );
  if (!participation) throw new Error(`seed: 缺少参与身份 ${input.activityId}/${input.sessionId}/${input.memberId}`);
  const event: MockPunchEvent = {
    id: input.id ?? `pe-${db.punchEvents.length + 1}`,
    activityId: input.activityId,
    sessionId: input.sessionId,
    participationIdentityId: participation.id,
    memberId: input.memberId,
    eventTypeCode: input.type,
    occurredAt: input.at,
    eventKey: `seed-${db.punchEvents.length + 1}`,
    sourceCode: input.source ?? 'self',
    longitude: 114.05 + (db.punchEvents.length % 17) * 0.0007,
    latitude: 22.55 + (db.punchEvents.length % 13) * 0.0006,
    accuracy: input.accuracy ?? 12,
    distanceMeters: input.distance ?? 18 + (db.punchEvents.length % 9) * 7,
    geoVerified: input.geoVerified ?? true,
    lowAccuracy: input.lowAccuracy ?? false,
    reason: input.reason ?? null,
    targetEventId: input.targetEventId ?? null,
  };
  db.punchEvents.push(event);
  return event;
}

function addQr(db: MockDb, input: Omit<MockQrCredential, 'token' | 'credentialVersion' | 'statusCode' | 'revokedAt'> & { credentialVersion?: number }): MockQrCredential {
  const credential: MockQrCredential = {
    credentialVersion: 1,
    statusCode: 'active',
    revokedAt: null,
    ...input,
    token: '',
  };
  credential.token = mockToken({
    v: 1,
    credentialId: credential.credentialId,
    activityId: credential.activityId,
    sessionId: credential.sessionId,
    actionCode: credential.actionCode,
    credentialVersion: credential.credentialVersion,
    validFrom: credential.validFrom,
    validUntil: credential.validUntil,
  });
  db.qrCredentials.push(credential);
  return credential;
}

const FORMAL = ['level-1', 'level-2', 'level-3', 'level-4', 'level-5', 'level-6', 'level-7'];

function rule(
  sortOrder: number,
  input: Partial<MockDb['qualificationRules'][string][number]['rules'][number]> &
    Pick<MockDb['qualificationRules'][string][number]['rules'][number], 'ruleTypeCode' | 'enforcementCode' | 'operator' | 'message'>,
) {
  return { warnScore: null, sortOrder, ...input };
}

/** 基础数据：组织、成员、账号、活动、场次、岗位、报名、参与身份、现场事件。 */
export function seedBase(db: MockDb): void {
  const now = Date.now();
  const rel = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  const at = (day: number, hour: number, minute = 0) =>
    bj().add(day, 'day').hour(hour).minute(minute).second(0).millisecond(0).toDate().toISOString();

  // ───────── 组织 ─────────
  db.organizations.push(
    { id: 'org-hq', name: '深圳公益救援队', pathLabel: '深圳公益救援队', nodeTypeCode: 'headquarters', parentId: null },
    { id: 'org-mountain', name: '南山区救援队', pathLabel: '深圳公益救援队 / 南山区救援队', nodeTypeCode: 'professional-mountain', parentId: 'org-hq' },
    { id: 'org-water', name: '福田区救援队', pathLabel: '深圳公益救援队 / 福田区救援队', nodeTypeCode: 'professional-water', parentId: 'org-hq' },
    { id: 'org-city', name: '罗湖区救援队', pathLabel: '深圳公益救援队 / 罗湖区救援队', nodeTypeCode: 'professional-urban', parentId: 'org-hq' },
    { id: 'org-support', name: '福田区救援保障队', pathLabel: '深圳公益救援队 / 福田区救援保障队', nodeTypeCode: 'rescue-team', parentId: 'org-hq' },
    { id: 'org-training', name: '培训部', pathLabel: '深圳公益救援队 / 职能部门 / 培训部', nodeTypeCode: 'functional-dept', parentId: 'org-hq' },
    { id: 'org-volunteer', name: '志愿者', pathLabel: '深圳公益救援队 / 志愿者', nodeTypeCode: 'volunteer', parentId: 'org-hq' },
  );

  // ───────── 成员 ─────────
  const member = (
    id: string,
    memberNo: string,
    realName: string,
    nickname: string | null,
    gender: 'male' | 'female',
    gradeCode: string | null,
    primaryOrganizationId: string,
    birthDate: string,
    joinedAt: string,
    organizationIds?: string[],
  ): MockMember => ({
    id,
    memberNo,
    realName,
    nickname,
    gender,
    gradeCode,
    status: 'ACTIVE',
    organizationIds: organizationIds ?? [primaryOrganizationId],
    primaryOrganizationId,
    birthDate,
    joinedAt,
  });
  db.members.push(
    member('m-01', 'SRVF-2019-0107', '陈岚', '岚', 'female', 'level-5', 'org-city', '1988-04-12', '2019-03-02', ['org-city', 'org-training']),
    member('m-02', 'SRVF-2021-0312', '林海', '海哥', 'male', 'level-3', 'org-mountain', '1993-09-20', '2021-05-15'),
    member('m-03', 'SRVF-2026-0903', '周沫', null, 'female', 'volunteer', 'org-volunteer', '1999-01-08', '2026-09-03'),
    member('m-04', 'SRVF-2020-0218', '赵芸', null, 'female', 'level-4', 'org-water', '1991-06-30', '2020-07-11'),
    member('m-05', 'SRVF-2022-0405', '孙博', '阿博', 'male', 'level-2', 'org-city', '1996-11-03', '2022-09-01'),
    member('m-06', 'SRVF-2024-0611', '吴倩', null, 'female', 'level-1', 'org-city', '1998-02-17', '2024-06-11'),
    member('m-07', 'SRVF-2017-0923', '郑宇', '老郑', 'male', 'level-6', 'org-mountain', '1985-12-09', '2017-09-23'),
    member('m-08', 'SRVF-2021-0714', '何静', null, 'female', 'level-3', 'org-support', '1994-08-25', '2021-10-01'),
    member('m-09', 'SRVF-2023-0302', '许明', null, 'male', 'level-2', 'org-support', '1997-05-14', '2023-03-02'),
    member('m-10', 'SRVF-2020-1120', '唐宁', '宁姐', 'female', 'level-4', 'org-training', '1990-03-21', '2020-11-20', ['org-training', 'org-city']),
    member('m-11', 'SRVF-2024-0905', '郭威', null, 'male', 'level-1', 'org-water', '2000-07-07', '2024-09-05'),
    member('m-12', 'SRVF-2023-0519', '罗艺', null, 'female', 'level-2', 'org-city', '1995-10-30', '2023-05-19'),
    member('m-13', 'SRVF-2022-0128', '方舟', '舟', 'male', 'level-3', 'org-mountain', '1992-01-16', '2022-01-28'),
    member('m-14', 'SRVF-2015-0601', '邓黎', null, 'male', 'level-7', 'org-hq', '1982-09-02', '2015-06-01'),
    member('m-15', 'SRVF-2023-0812', '韩雪', null, 'female', 'level-2', 'org-city', '1996-04-04', '2023-08-12'),
    member('m-16', 'SRVF-2025-0203', '曹阳', null, 'male', 'level-1', 'org-mountain', '1999-12-22', '2025-02-03'),
    member('m-17', 'SRVF-2022-0617', '彭程', null, 'male', 'level-3', 'org-water', '1993-03-11', '2022-06-17'),
    member('m-18', 'SRVF-2024-0318', '蒋雯', null, 'female', 'level-2', 'org-support', '1997-09-09', '2024-03-18'),
    member('m-19', 'SRVF-2025-0421', '卢毅', null, 'male', 'level-1', 'org-city', '2001-02-28', '2025-04-21'),
    member('m-20', 'SRVF-2023-1007', '白露', null, 'female', 'level-2', 'org-training', '1995-06-18', '2023-10-07'),
    member('m-21', 'SRVF-2024-1122', '沈括', null, 'male', 'level-2', 'org-support', '1996-01-25', '2024-11-22'),
    member('m-22', 'SRVF-2025-0609', '顾盼', null, 'female', 'level-1', 'org-city', '2000-04-17', '2025-06-09'),
    member('m-23', 'SRVF-2022-0915', '邵华', null, 'male', 'level-3', 'org-water', '1991-11-11', '2022-09-15'),
    member('m-24', 'SRVF-2025-0718', '温言', null, 'female', 'level-1', 'org-mountain', '1999-08-03', '2025-07-18'),
  );

  // ───────── 账号 ─────────
  const user = (
    id: string,
    username: string,
    memberId: string | null,
    nickname: string | null,
    phone: string | null,
    role: MockUser['role'] = 'USER',
  ): MockUser => ({
    id,
    username,
    password: DEMO_PASSWORD,
    role,
    status: 'ACTIVE',
    nickname,
    phone,
    phoneVerifiedAt: phone ? at(-200, 10) : null,
    email: `${username}@srvf.example`,
    avatarUrl: null,
    memberId,
    wechatOpenid: null,
    wecomUserId: null,
    wecomBoundAt: null,
    createdAt: at(-400, 10),
    lastLoginAt: at(-1, 20, 15),
  });
  db.users.push(
    { ...user('u-01', 'chenlan', 'm-01', '岚', '13800000001'), wecomUserId: 'wm_chenlan', wecomBoundAt: at(-180, 9) },
    { ...user('u-02', 'linhai', 'm-02', '海哥', '13800000002'), wechatOpenid: 'wx_linhai' },
    user('u-03', 'zhoumo', 'm-03', null, '13800000003'),
    user('u-09', 'admin', null, '系统管理员', '13800000009', 'SUPER_ADMIN'),
  );

  // ═══════════════════════════════════════════════════════════════
  // act-01 梧桐山夜巡备勤 —— 进行中，可签到/签退
  // ═══════════════════════════════════════════════════════════════
  addActivity(db, {
    id: 'act-01',
    code: 'A-2026-1201',
    title: '梧桐山夜巡备勤',
    description:
      '夜间山地巡线与应急备勤。集结后按小组沿既定路线巡查，异常情况即时上报前指。\n\n请自备头灯、饮用水与保暖层，集合点提供装备检查。',
    activityTypeCode: 'wutongshan_duty',
    organizationId: 'org-mountain',
    statusCode: 'published',
    startAt: rel(-100),
    endAt: rel(600),
    location: '梧桐山北门广场',
    capacity: 22,
    registrationDeadline: rel(-180),
    registrationNotes: '报名截止后不再接受补录，现场临时参加由负责人登记。',
    requiresInsurance: true,
    initiatorMemberId: 'm-07',
    ownerMemberId: 'm-01',
    closureStatus: 'published',
    nextAction: '活动进行中',
    origin: 'professional',
  });
  addSession(db, {
    id: 's-01a',
    activityId: 'act-01',
    code: 'S1',
    name: '集结签到',
    startAt: rel(-110),
    endAt: rel(240),
    locationText: '梧桐山北门广场',
    sortOrder: 0,
    checkInOpenAt: rel(-120),
    checkInCloseAt: rel(120),
    checkOutOpenAt: rel(-60),
    checkOutCloseAt: rel(270),
    meetingPoint: '北门广场东侧旗杆下',
  });
  addSession(db, {
    id: 's-01b',
    activityId: 'act-01',
    code: 'S2',
    name: '巡线值守',
    startAt: rel(-40),
    endAt: rel(600),
    locationText: '泰山涧步道',
    sortOrder: 1,
    checkInOpenAt: rel(-60),
    checkInCloseAt: rel(300),
    checkOutOpenAt: rel(-30),
    checkOutCloseAt: rel(630),
    radiusMeters: 300,
  });
  addPosition(db, { id: 'pos-01a-member', activityId: 'act-01', sessionId: 's-01a', code: 'member', name: '巡线队员', attendanceRoleCode: 'member', capacity: 16, sortOrder: 0, equipmentNotes: '头灯、登山杖、对讲机' });
  addPosition(db, { id: 'pos-01a-front', activityId: 'act-01', sessionId: 's-01a', code: 'front_command', name: '前指', attendanceRoleCode: 'front_command', capacity: 2, sortOrder: 1 });
  addPosition(db, { id: 'pos-01a-info', activityId: 'act-01', sessionId: 's-01a', code: 'info', name: '信息员', attendanceRoleCode: 'info', capacity: 3, sortOrder: 2 });
  addPosition(db, { id: 'pos-01b-member', activityId: 'act-01', sessionId: 's-01b', code: 'member', name: '巡线队员', attendanceRoleCode: 'member', capacity: 12, sortOrder: 0 });
  addPosition(db, { id: 'pos-01b-front', activityId: 'act-01', sessionId: 's-01b', code: 'front_command', name: '前指', attendanceRoleCode: 'front_command', capacity: 1, sortOrder: 1 });
  db.qualificationRules['act-01'] = [
    {
      scope: { sessionId: null, positionId: null },
      version: 1,
      rules: [
        rule(0, { ruleTypeCode: 'insurance', enforcementCode: 'block', operator: 'covers_activity', message: '本活动要求有效保险（覆盖活动日期）' }),
        rule(1, { ruleTypeCode: 'grade', enforcementCode: 'block', operator: 'in', codes: FORMAL, message: '仅限正式队员参加' }),
      ],
    },
  ];

  const a1Pass: [string, string, string[]][] = [
    ['m-01', 'pos-01a-front', ['s-01a']],
    ['m-02', 'pos-01a-member', ['s-01a', 's-01b']],
    ['m-04', 'pos-01a-member', ['s-01a']],
    ['m-05', 'pos-01a-member', ['s-01a']],
    ['m-06', 'pos-01a-member', ['s-01a', 's-01b']],
    ['m-07', 'pos-01a-front', ['s-01a', 's-01b']],
    ['m-08', 'pos-01a-info', ['s-01a']],
    ['m-09', 'pos-01a-member', ['s-01a']],
    ['m-10', 'pos-01a-member', ['s-01a']],
    ['m-11', 'pos-01a-member', ['s-01a', 's-01b']],
    ['m-12', 'pos-01a-member', ['s-01a']],
    ['m-13', 'pos-01a-member', ['s-01a']],
  ];
  a1Pass.forEach(([memberId, positionId, sessionIds], index) => {
    addRegistration(db, {
      id: `r-01-${String(index + 1).padStart(3, '0')}`,
      activityId: 'act-01',
      memberId,
      status: 'pass',
      registeredAt: rel(-60 * 30 + index * 7),
      reviewedAt: rel(-60 * 26 + index * 5),
      preferences: sessionIds.map((sessionId) => ({ sessionId, positionIds: [positionId] })),
      placements: sessionIds.map((sessionId) => ({
        sessionId,
        positionId: sessionId === 's-01a' ? positionId : sessionId === 's-01b' ? 'pos-01b-member' : positionId,
        role: sessionId === 's-01a' && positionId === 'pos-01a-front' ? 'front_command' : sessionId === 's-01a' && positionId === 'pos-01a-info' ? 'info' : 'member',
      })),
    });
  });
  addRegistration(db, { id: 'r-01-101', activityId: 'act-01', memberId: 'm-14', status: 'pending', registeredAt: rel(-40) });
  addRegistration(db, { id: 'r-01-102', activityId: 'act-01', memberId: 'm-16', status: 'pending', registeredAt: rel(-25) });
  addRegistration(db, { id: 'r-01-103', activityId: 'act-01', memberId: 'm-19', status: 'waitlisted', registeredAt: rel(-20), waitlistPosition: 1, preferences: [{ sessionId: 's-01a', positionIds: ['pos-01a-member'] }] });
  addRegistration(db, { id: 'r-01-104', activityId: 'act-01', memberId: 'm-15', status: 'cancelled', registeredAt: rel(-60 * 28), cancelledAt: rel(-60 * 20), cancelReason: '临时出差' });

  // 现场事件：林海（m-02）尚未签到，留给演示；其余按真实节奏分布。
  addPunch(db, { activityId: 'act-01', sessionId: 's-01a', memberId: 'm-01', type: 'check_in', at: rel(-108), distance: 12 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01a', memberId: 'm-01', type: 'check_out', at: rel(-15), distance: 9 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01a', memberId: 'm-04', type: 'check_in', at: rel(-95), distance: 34 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01a', memberId: 'm-04', type: 'check_out', at: rel(-20), distance: 41 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01a', memberId: 'm-05', type: 'check_in', at: rel(-100), distance: 27 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01a', memberId: 'm-06', type: 'check_in', at: rel(-90), distance: 55 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01a', memberId: 'm-06', type: 'check_out', at: rel(-10), distance: 48 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01b', memberId: 'm-06', type: 'check_in', at: rel(-35), distance: 63 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01a', memberId: 'm-07', type: 'check_in', at: rel(-105), distance: 8 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01a', memberId: 'm-07', type: 'check_out', at: rel(-30), distance: 11 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01b', memberId: 'm-07', type: 'check_in', at: rel(-28), distance: 15 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01a', memberId: 'm-08', type: 'check_in', at: rel(-80), distance: 22 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01a', memberId: 'm-09', type: 'check_in', at: rel(-70), distance: 76, accuracy: 68, lowAccuracy: true });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01a', memberId: 'm-09', type: 'check_out', at: rel(-5), distance: 31 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01a', memberId: 'm-10', type: 'check_in', at: rel(-60), distance: 19 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01b', memberId: 'm-11', type: 'check_in', at: rel(-30), distance: 44 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01a', memberId: 'm-12', type: 'check_in', at: rel(-50), distance: 29 });
  addPunch(db, { activityId: 'act-01', sessionId: 's-01a', memberId: 'm-13', type: 'check_in', at: rel(-48), distance: 118, geoVerified: false });

  addQr(db, { credentialId: 'qr-01a-in', activityId: 'act-01', sessionId: 's-01a', actionCode: 'check_in', validFrom: rel(-120), validUntil: rel(120), issuedAt: rel(-130) });
  addQr(db, { credentialId: 'qr-01a-out', activityId: 'act-01', sessionId: 's-01a', actionCode: 'check_out', validFrom: rel(-60), validUntil: rel(270), issuedAt: rel(-130) });
  addQr(db, { credentialId: 'qr-01b-in', activityId: 'act-01', sessionId: 's-01b', actionCode: 'check_in', validFrom: rel(-60), validUntil: rel(300), issuedAt: rel(-130) });
  addQr(db, { credentialId: 'qr-01b-out', activityId: 'act-01', sessionId: 's-01b', actionCode: 'check_out', validFrom: rel(-30), validUntil: rel(630), issuedAt: rel(-130) });

  // ═══════════════════════════════════════════════════════════════
  // act-02 深圳马拉松赛事保障 —— 3 天后，公开报名中（动态报名表 + 附件）
  // ═══════════════════════════════════════════════════════════════
  addActivity(db, {
    id: 'act-02',
    locationLongitude: 114.058,
    locationLatitude: 22.541,
    code: 'A-2026-1202',
    title: '2026 深圳马拉松赛事保障',
    description:
      '赛事起终点医疗与秩序保障。分起点、终点两个场次，队员按岗位分工协作。\n\n所有岗位需持有有效保险，赛前一天 19:00 线上说明会。',
    activityTypeCode: 'event_support',
    organizationId: 'org-support',
    statusCode: 'published',
    startAt: at(3, 6, 0),
    endAt: at(3, 17, 0),
    location: '市民中心广场 / 深圳湾体育中心',
    capacity: 48,
    registrationDeadline: at(2, 18, 0),
    registrationNotes: '报名时须上传保险单照片；审核通过后不得随意取消。',
    requiresInsurance: true,
    initiatorMemberId: 'm-01',
    ownerMemberId: 'm-01',
    origin: 'professional',
    nextAction: '审核报名',
  });
  addSession(db, { id: 's-02a', longitude: 114.058, latitude: 22.541, activityId: 'act-02', code: 'S1', name: '起点保障', startAt: at(3, 6, 0), endAt: at(3, 12, 0), locationText: '市民中心广场', sortOrder: 0, checkInOpenAt: at(3, 5, 30), checkInCloseAt: at(3, 7, 0), checkOutOpenAt: at(3, 11, 30), checkOutCloseAt: at(3, 12, 30), capacity: 26, meetingPoint: '市民中心广场东侧保障点' });
  addSession(db, { id: 's-02b', longitude: 113.948, latitude: 22.515, activityId: 'act-02', code: 'S2', name: '终点保障', startAt: at(3, 11, 0), endAt: at(3, 17, 0), locationText: '深圳湾体育中心', sortOrder: 1, checkInOpenAt: at(3, 10, 30), checkInCloseAt: at(3, 12, 0), checkOutOpenAt: at(3, 16, 30), checkOutCloseAt: at(3, 17, 30), capacity: 22, radiusMeters: 250 });
  addPosition(db, { id: 'pos-02a-member', activityId: 'act-02', sessionId: 's-02a', code: 'member', name: '保障队员', attendanceRoleCode: 'member', capacity: 20, sortOrder: 0, description: '赛道秩序维护与选手引导', equipmentNotes: '对讲机、警示背心' });
  addPosition(db, { id: 'pos-02a-front', activityId: 'act-02', sessionId: 's-02a', code: 'front_command', name: '前指', attendanceRoleCode: 'front_command', capacity: 2, sortOrder: 1 });
  addPosition(db, { id: 'pos-02a-info', activityId: 'act-02', sessionId: 's-02a', code: 'info', name: '信息员', attendanceRoleCode: 'info', capacity: 3, sortOrder: 2 });
  addPosition(db, { id: 'pos-02a-back', activityId: 'act-02', sessionId: 's-02a', code: 'back_command', name: '后指', attendanceRoleCode: 'back_command', capacity: 1, sortOrder: 3 });
  addPosition(db, { id: 'pos-02b-member', activityId: 'act-02', sessionId: 's-02b', code: 'member', name: '保障队员', attendanceRoleCode: 'member', capacity: 18, sortOrder: 0 });
  addPosition(db, { id: 'pos-02b-front', activityId: 'act-02', sessionId: 's-02b', code: 'front_command', name: '前指', attendanceRoleCode: 'front_command', capacity: 2, sortOrder: 1 });
  addPosition(db, { id: 'pos-02b-info', activityId: 'act-02', sessionId: 's-02b', code: 'info', name: '信息员', attendanceRoleCode: 'info', capacity: 2, sortOrder: 2 });

  const form02: MockRegistrationForm = {
    version: 3,
    fields: [
      { fieldCode: 'tshirt_size', typeCode: 'single_choice', label: '装备尺码', helpText: '用于配发赛事保障背心', required: true, visibilityCode: 'self_and_registration_staff', exportable: true, sortOrder: 0, minValue: null, maxValue: null, minLength: null, maxLength: null, maxSelections: null, options: [{ value: 's', label: 'S' }, { value: 'm', label: 'M' }, { value: 'l', label: 'L' }, { value: 'xl', label: 'XL' }, { value: 'xxl', label: 'XXL' }], governance: { purposeCode: 'equipment_clothing', dataClassCode: 'ordinary', retentionPolicyCode: 'activity_lifecycle', maskingPolicyCode: 'none', prefillSourceCode: null } },
      { fieldCode: 'transport', typeCode: 'single_choice', label: '到场方式', helpText: '便于安排集合与停车', required: true, visibilityCode: 'self_and_registration_staff', exportable: true, sortOrder: 1, minValue: null, maxValue: null, minLength: null, maxLength: null, maxSelections: null, options: [{ value: 'public', label: '公共交通' }, { value: 'car', label: '自驾' }, { value: 'team_bus', label: '队车' }], governance: { purposeCode: 'transport_logistics', dataClassCode: 'ordinary', retentionPolicyCode: 'activity_lifecycle', maskingPolicyCode: 'none', prefillSourceCode: null } },
      { fieldCode: 'dietary', typeCode: 'multi_choice', label: '餐饮需求', helpText: '可多选，没有特殊需求可不选', required: false, visibilityCode: 'self_and_registration_staff', exportable: true, sortOrder: 2, minValue: null, maxValue: null, minLength: null, maxLength: null, maxSelections: 3, options: [{ value: 'vegetarian', label: '素食' }, { value: 'halal', label: '清真' }, { value: 'low_sugar', label: '低糖' }], governance: { purposeCode: 'dietary_accommodation', dataClassCode: 'ordinary', retentionPolicyCode: 'activity_lifecycle', maskingPolicyCode: 'none', prefillSourceCode: null } },
      { fieldCode: 'insurance_policy', typeCode: 'file', label: '保险单照片', helpText: '须覆盖活动当日；仅报名工作人员与本人可见', required: true, visibilityCode: 'self_and_registration_staff', exportable: false, sortOrder: 3, minValue: null, maxValue: null, minLength: null, maxLength: null, maxSelections: null, options: null, governance: { purposeCode: 'file_confirmation', dataClassCode: 'sensitive', retentionPolicyCode: 'activity_lifecycle', maskingPolicyCode: 'none', prefillSourceCode: null } },
      { fieldCode: 'note', typeCode: 'long_text', label: '补充说明', helpText: '如伤病史、随行装备等', required: false, visibilityCode: 'self_and_owner', exportable: false, sortOrder: 4, minValue: null, maxValue: null, minLength: null, maxLength: 300, maxSelections: null, options: null, governance: { purposeCode: 'activity_specific_note', dataClassCode: 'ordinary', retentionPolicyCode: 'activity_lifecycle', maskingPolicyCode: 'none', prefillSourceCode: null } },
      { fieldCode: 'confirm_rules', typeCode: 'confirmation', label: '我已阅读活动须知并确认按时到场', helpText: null, required: true, visibilityCode: 'self_and_registration_staff', exportable: false, sortOrder: 5, minValue: null, maxValue: null, minLength: null, maxLength: null, maxSelections: null, options: null },
    ],
  };
  db.registrationForms['act-02'] = form02;
  db.qualificationRules['act-02'] = [
    {
      scope: { sessionId: null, positionId: null },
      version: 2,
      rules: [
        rule(0, { ruleTypeCode: 'insurance', enforcementCode: 'block', operator: 'covers_activity', message: '须上传覆盖活动当日的有效保险' }),
        rule(1, { ruleTypeCode: 'grade', enforcementCode: 'block', operator: 'in', codes: FORMAL, message: '仅限正式队员参加' }),
        rule(2, { ruleTypeCode: 'certificate', enforcementCode: 'warn', operator: 'has_any', standardIds: ['std-first-aid'], message: '建议持有救护员证', warnScore: 1 }),
      ],
    },
  ];
  db.collaborators.push({
    id: 'col-02-01',
    activityId: 'act-02',
    memberId: 'm-02',
    responsibilityType: 'collaborator',
    canManageRegistrations: true,
    canManageAttendance: false,
    status: 'active',
    startedAt: at(-6, 10),
    endedAt: null,
    assignedByUserId: 'u-01',
    endedByUserId: null,
    source: 'app',
    reason: '协助报名审核',
  });

  const a2Pass = ['m-01', 'm-04', 'm-05', 'm-06', 'm-07', 'm-08', 'm-10', 'm-11', 'm-12', 'm-13', 'm-14', 'm-15', 'm-17', 'm-20'];
  a2Pass.forEach((memberId, index) => {
    const sessionId = index % 3 === 2 ? 's-02b' : 's-02a';
    const positionId = sessionId === 's-02a' ? (index % 5 === 1 ? 'pos-02a-info' : 'pos-02a-member') : 'pos-02b-member';
    addRegistration(db, {
      id: `r-02-${String(index + 1).padStart(3, '0')}`,
      activityId: 'act-02',
      memberId,
      status: 'pass',
      registeredAt: at(-5, 20, index * 3),
      reviewedAt: at(-4, 9, index * 4),
      formVersion: 3,
      answers: [
        { fieldCode: 'tshirt_size', value: ['m', 'l', 'xl', 's', 'xxl'][index % 5] },
        { fieldCode: 'transport', value: ['public', 'car', 'team_bus'][index % 3] },
        { fieldCode: 'confirm_rules', value: true },
      ],
      preferences: [{ sessionId, positionIds: [positionId] }],
      placements: [{ sessionId, positionId, role: positionId.includes('info') ? 'info' : 'member' }],
    });
  });
  const a2Pending = ['m-16', 'm-18', 'm-19', 'm-21'];
  a2Pending.forEach((memberId, index) => {
    addRegistration(db, {
      id: `r-02-1${String(index + 1).padStart(2, '0')}`,
      activityId: 'act-02',
      memberId,
      status: 'pending',
      registeredAt: at(-1, 10 + index, 12),
      formVersion: 3,
      answers: [
        { fieldCode: 'tshirt_size', value: ['l', 'm', 'xl', 's'][index] },
        { fieldCode: 'transport', value: ['public', 'team_bus', 'car', 'public'][index] },
        { fieldCode: 'insurance_policy', uploadSessionId: `seed-upload-${index + 1}` },
        { fieldCode: 'confirm_rules', value: true },
      ],
      preferences: [{ sessionId: index % 2 === 0 ? 's-02a' : 's-02b', positionIds: [index % 2 === 0 ? 'pos-02a-member' : 'pos-02b-member'] }],
    });
  });
  addRegistration(db, { id: 'r-02-201', activityId: 'act-02', memberId: 'm-22', status: 'waitlisted', registeredAt: at(-1, 21, 5), waitlistPosition: 1, preferences: [{ sessionId: 's-02a', positionIds: ['pos-02a-member'] }] });
  addRegistration(db, { id: 'r-02-202', activityId: 'act-02', memberId: 'm-23', status: 'waitlisted', registeredAt: at(-1, 21, 40), waitlistPosition: 2, preferences: [{ sessionId: 's-02a', positionIds: ['pos-02a-member'] }] });
  addRegistration(db, { id: 'r-02-203', activityId: 'act-02', memberId: 'm-24', status: 'reject', registeredAt: at(-3, 12), reviewedAt: at(-2, 16), reviewNote: '保险单未覆盖活动当日，请更换后重新报名' });
  addRegistration(db, { id: 'r-02-204', activityId: 'act-02', memberId: 'm-09', status: 'cancelled', registeredAt: at(-4, 12), cancelledAt: at(-3, 9), cancelReason: '与值班冲突' });

  // ═══════════════════════════════════════════════════════════════
  // act-03 山地救援技术交流 —— 邀请制，林海有待处理邀请
  // ═══════════════════════════════════════════════════════════════
  addActivity(db, {
    id: 'act-03',
    code: 'A-2026-1203',
    title: '山地救援技术交流（邀请制）',
    description: '围绕绳索系统与担架转运的专题研讨，名额有限，由负责人定向邀请。',
    activityTypeCode: 'key_meeting',
    organizationId: 'org-mountain',
    statusCode: 'published',
    startAt: at(6, 14, 0),
    endAt: at(6, 18, 0),
    location: '队部三楼训练室',
    capacity: 14,
    isPublicRegistration: false,
    registrationModeCode: 'invitation_only',
    visibilityCode: 'invitation',
    initiatorMemberId: 'm-07',
    ownerMemberId: 'm-01',
    nextAction: '等待受邀人确认',
  });
  addSession(db, { id: 's-03a', activityId: 'act-03', code: 'S1', name: '技术研讨', startAt: at(6, 14, 0), endAt: at(6, 18, 0), locationText: '队部三楼训练室', sortOrder: 0, radiusMeters: 150 });
  addPosition(db, { id: 'pos-03a-member', activityId: 'act-03', sessionId: 's-03a', code: 'member', name: '参会队员', attendanceRoleCode: 'member', capacity: 12, sortOrder: 0 });
  addPosition(db, { id: 'pos-03a-instructor', activityId: 'act-03', sessionId: 's-03a', code: 'instructor', name: '主讲', attendanceRoleCode: 'instructor', capacity: 2, sortOrder: 1 });
  db.qualificationRules['act-03'] = [
    { scope: { sessionId: null, positionId: null }, version: 1, rules: [rule(0, { ruleTypeCode: 'grade', enforcementCode: 'block', operator: 'in', codes: ['level-3', 'level-4', 'level-5', 'level-6', 'level-7'], message: '需正式队员 3 级及以上' })] },
  ];
  db.invitations.push(
    { invitationId: 'inv-03-01', activityId: 'act-03', memberId: 'm-02', sessionId: null, positionId: null, scope: 'activity', status: 'pending', expiresAt: at(5, 18, 0), respondedAt: null, revokedAt: null, createdAt: at(-1, 15, 20) },
    { invitationId: 'inv-03-02', activityId: 'act-03', memberId: 'm-07', sessionId: null, positionId: null, scope: 'activity', status: 'accepted', expiresAt: at(5, 18, 0), respondedAt: at(-1, 18, 2), revokedAt: null, createdAt: at(-1, 15, 10) },
    { invitationId: 'inv-03-03', activityId: 'act-03', memberId: 'm-13', sessionId: null, positionId: null, scope: 'activity', status: 'declined', expiresAt: at(5, 18, 0), respondedAt: at(-1, 19, 40), revokedAt: null, createdAt: at(-1, 15, 12) },
  );
  addRegistration(db, { id: 'r-03-001', activityId: 'act-03', memberId: 'm-07', status: 'pass', registeredAt: at(-1, 18, 2), reviewedAt: at(-1, 18, 2), sourceCode: 'invitation', preferences: [{ sessionId: 's-03a', positionIds: ['pos-03a-instructor'] }], placements: [{ sessionId: 's-03a', positionId: 'pos-03a-instructor', role: 'instructor' }] });
  addRegistration(db, { id: 'r-03-002', activityId: 'act-03', memberId: 'm-01', status: 'pass', registeredAt: at(-1, 16, 0), reviewedAt: at(-1, 16, 0), preferences: [{ sessionId: 's-03a', positionIds: ['pos-03a-member'] }], placements: [{ sessionId: 's-03a', positionId: 'pos-03a-member', role: 'member' }] });

  // ═══════════════════════════════════════════════════════════════
  // act-04 城市搜救队季度训练 —— 2 天前结束，结算草稿 + 时长认定缺口
  // ═══════════════════════════════════════════════════════════════
  addActivity(db, {
    id: 'act-04',
    code: 'A-2026-1128',
    title: '城市搜救队季度训练',
    description: '季度集中训练：上午理论、下午实操，含废墟搜索与伤员转运。',
    activityTypeCode: 'team_training',
    organizationId: 'org-city',
    statusCode: 'published',
    startAt: at(-2, 9, 0),
    endAt: at(-2, 17, 30),
    location: '龙岗训练基地',
    capacity: 32,
    registrationDeadline: at(-3, 18, 0),
    requiresInsurance: true,
    initiatorMemberId: 'm-01',
    ownerMemberId: 'm-01',
    closureStatus: 'published',
    nextAction: '处理活动结算',
    origin: 'professional',
  });
  addSession(db, { id: 's-04a', activityId: 'act-04', code: 'S1', name: '理论课', startAt: at(-2, 9, 0), endAt: at(-2, 12, 0), locationText: '龙岗训练基地 A 教室', sortOrder: 0, checkInOpenAt: at(-2, 8, 30), checkInCloseAt: at(-2, 9, 30), checkOutOpenAt: at(-2, 11, 30), checkOutCloseAt: at(-2, 12, 30), capacity: 30 });
  addSession(db, { id: 's-04b', activityId: 'act-04', code: 'S2', name: '实操课', startAt: at(-2, 13, 30), endAt: at(-2, 17, 30), locationText: '龙岗训练基地废墟场', sortOrder: 1, checkInOpenAt: at(-2, 13, 0), checkInCloseAt: at(-2, 14, 0), checkOutOpenAt: at(-2, 17, 0), checkOutCloseAt: at(-2, 18, 0), capacity: 30, radiusMeters: 300 });
  addPosition(db, { id: 'pos-04a-instructor', activityId: 'act-04', sessionId: 's-04a', code: 'instructor', name: '讲师', attendanceRoleCode: 'instructor', capacity: 2, sortOrder: 0 });
  addPosition(db, { id: 'pos-04a-assistant', activityId: 'act-04', sessionId: 's-04a', code: 'assistant', name: '助教', attendanceRoleCode: 'assistant', capacity: 3, sortOrder: 1 });
  addPosition(db, { id: 'pos-04a-member', activityId: 'act-04', sessionId: 's-04a', code: 'member', name: '学员', attendanceRoleCode: 'member', capacity: 24, sortOrder: 2 });
  addPosition(db, { id: 'pos-04b-coach', activityId: 'act-04', sessionId: 's-04b', code: 'coach', name: '教练', attendanceRoleCode: 'coach', capacity: 2, sortOrder: 0 });
  addPosition(db, { id: 'pos-04b-assistant', activityId: 'act-04', sessionId: 's-04b', code: 'assistant', name: '助教', attendanceRoleCode: 'assistant', capacity: 4, sortOrder: 1 });
  addPosition(db, { id: 'pos-04b-member', activityId: 'act-04', sessionId: 's-04b', code: 'member', name: '学员', attendanceRoleCode: 'member', capacity: 24, sortOrder: 2 });
  db.qualificationRules['act-04'] = [
    { scope: { sessionId: null, positionId: null }, version: 1, rules: [rule(0, { ruleTypeCode: 'insurance', enforcementCode: 'block', operator: 'covers_activity', message: '训练期间须有有效保险' })] },
  ];

  // 报名：20 人通过（含陈岚、林海），2 人取消，1 人未通过。
  const a4Pass = ['m-01', 'm-02', 'm-04', 'm-05', 'm-06', 'm-07', 'm-08', 'm-09', 'm-10', 'm-11', 'm-12', 'm-13', 'm-14', 'm-15', 'm-17', 'm-20', 'm-21', 'm-22', 'm-23', 'm-24'];
  a4Pass.forEach((memberId, index) => {
    const roleA = memberId === 'm-10' ? 'instructor' : memberId === 'm-15' || memberId === 'm-20' ? 'assistant' : 'member';
    const roleB = memberId === 'm-01' ? 'coach' : memberId === 'm-15' || memberId === 'm-20' || memberId === 'm-04' ? 'assistant' : 'member';
    const positionA = roleA === 'instructor' ? 'pos-04a-instructor' : roleA === 'assistant' ? 'pos-04a-assistant' : 'pos-04a-member';
    const positionB = roleB === 'coach' ? 'pos-04b-coach' : roleB === 'assistant' ? 'pos-04b-assistant' : 'pos-04b-member';
    // 郭威（m-11）只参加上午；方舟（m-13）报名但未到场。
    const placements = [{ sessionId: 's-04a', positionId: positionA, role: roleA }];
    if (memberId !== 'm-11') placements.push({ sessionId: 's-04b', positionId: positionB, role: roleB });
    addRegistration(db, {
      id: `r-04-${String(index + 1).padStart(3, '0')}`,
      activityId: 'act-04',
      memberId,
      status: 'pass',
      registeredAt: at(-9, 20, index * 2),
      reviewedAt: at(-8, 10, index * 3),
      preferences: placements.map((p) => ({ sessionId: p.sessionId, positionIds: [p.positionId] })),
      placements,
    });
  });
  addRegistration(db, { id: 'r-04-101', activityId: 'act-04', memberId: 'm-16', status: 'cancelled', registeredAt: at(-9, 22), cancelledAt: at(-4, 11), cancelReason: '赛前受伤' });
  addRegistration(db, { id: 'r-04-102', activityId: 'act-04', memberId: 'm-18', status: 'cancelled', registeredAt: at(-9, 22, 30), cancelledAt: at(-3, 9), cancelReason: '工作安排' });
  addRegistration(db, { id: 'r-04-103', activityId: 'act-04', memberId: 'm-19', status: 'reject', registeredAt: at(-9, 23), reviewedAt: at(-8, 11), reviewNote: '本期训练名额已满' });

  // 现场事件：多数正常；留出缺签退、重复签到、作废替换、提前离场、未到场等真实情形。
  const normalA4 = ['m-02', 'm-04', 'm-07', 'm-10', 'm-14', 'm-15', 'm-17', 'm-20', 'm-21', 'm-22', 'm-23', 'm-24'];
  normalA4.forEach((memberId, index) => {
    addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId, type: 'check_in', at: at(-2, 8, 44 + (index % 9)) });
    addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId, type: 'check_out', at: at(-2, 11, 54 + (index % 8)) });
    addPunch(db, { activityId: 'act-04', sessionId: 's-04b', memberId, type: 'check_in', at: at(-2, 13, 24 + (index % 9)) });
    addPunch(db, { activityId: 'act-04', sessionId: 's-04b', memberId, type: 'check_out', at: at(-2, 17, 12 + (index % 11)) });
  });
  // 陈岚：讲师/教练，全程。
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-01', type: 'check_in', at: at(-2, 8, 30) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-01', type: 'check_out', at: at(-2, 12, 8) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04b', memberId: 'm-01', type: 'check_in', at: at(-2, 13, 18) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04b', memberId: 'm-01', type: 'check_out', at: at(-2, 17, 44) });
  // 孙博：上午迟到，下午早退。
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-05', type: 'check_in', at: at(-2, 9, 22) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-05', type: 'check_out', at: at(-2, 12, 0) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04b', memberId: 'm-05', type: 'check_in', at: at(-2, 13, 30) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04b', memberId: 'm-05', type: 'check_out', at: at(-2, 16, 40) });
  // 吴倩：下午缺签退（未闭合服务段）。
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-06', type: 'check_in', at: at(-2, 8, 50) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-06', type: 'check_out', at: at(-2, 12, 0) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04b', memberId: 'm-06', type: 'check_in', at: at(-2, 13, 35) });
  // 何静：上午签退被作废并替换。
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-08', type: 'check_in', at: at(-2, 8, 55) });
  addPunch(db, { id: 'pe-a4-void-target', activityId: 'act-04', sessionId: 's-04a', memberId: 'm-08', type: 'check_out', at: at(-2, 12, 0) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-08', type: 'void', at: at(-2, 12, 10), targetEventId: 'pe-a4-void-target', reason: '误触签退', source: 'staff' });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-08', type: 'replace', at: at(-2, 12, 2), targetEventId: 'pe-a4-void-target', reason: '按现场记录更正签退时间', source: 'staff' });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04b', memberId: 'm-08', type: 'check_in', at: at(-2, 13, 28) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04b', memberId: 'm-08', type: 'check_out', at: at(-2, 17, 26) });
  // 许明：重复签到。
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-09', type: 'check_in', at: at(-2, 8, 50) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-09', type: 'check_in', at: at(-2, 8, 52), distance: 24 });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-09', type: 'check_out', at: at(-2, 12, 0) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04b', memberId: 'm-09', type: 'check_in', at: at(-2, 13, 31) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04b', memberId: 'm-09', type: 'check_out', at: at(-2, 17, 30) });
  // 郭威：仅上午。
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-11', type: 'check_in', at: at(-2, 8, 57) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-11', type: 'check_out', at: at(-2, 11, 58) });
  // 罗艺：上午早退；下午提前离场闭合（零时长）。
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-12', type: 'check_in', at: at(-2, 8, 58) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04a', memberId: 'm-12', type: 'check_out', at: at(-2, 11, 20) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04b', memberId: 'm-12', type: 'check_in', at: at(-2, 13, 33) });
  addPunch(db, { activityId: 'act-04', sessionId: 's-04b', memberId: 'm-12', type: 'early_departure_close', at: at(-2, 15, 0), reason: '身体不适提前离场', source: 'staff' });


  // ═══════════════════════════════════════════════════════════════
  // act-05 福田 u 站周末值守 —— 5 天前结束，结算已送审，时长已提交
  // ═══════════════════════════════════════════════════════════════
  addActivity(db, {
    id: 'act-05',
    code: 'A-2026-1125',
    title: '福田 u 站周末值守',
    description: 'u 站周末开放值守，提供应急物资与咨询引导。',
    activityTypeCode: 'futian_ustation',
    organizationId: 'org-support',
    statusCode: 'published',
    startAt: at(-5, 9, 0),
    endAt: at(-5, 18, 0),
    location: '福田 u 站（市民中心东侧）',
    capacity: 10,
    requiresInsurance: false,
    initiatorMemberId: 'm-08',
    ownerMemberId: 'm-01',
    closureStatus: 'published',
    nextAction: '处理活动结算',
  });
  addSession(db, { id: 's-05a', activityId: 'act-05', code: 'S1', name: 'u 站值守', startAt: at(-5, 9, 0), endAt: at(-5, 18, 0), locationText: '福田 u 站', sortOrder: 0, checkInOpenAt: at(-5, 8, 30), checkInCloseAt: at(-5, 9, 30), checkOutOpenAt: at(-5, 17, 30), checkOutCloseAt: at(-5, 18, 30), capacity: 10, radiusMeters: 120 });
  addPosition(db, { id: 'pos-05a-member', activityId: 'act-05', sessionId: 's-05a', code: 'member', name: '值守队员', attendanceRoleCode: 'member', capacity: 8, sortOrder: 0 });
  addPosition(db, { id: 'pos-05a-info', activityId: 'act-05', sessionId: 's-05a', code: 'info', name: '信息员', attendanceRoleCode: 'info', capacity: 2, sortOrder: 1 });
  const a5Pass = ['m-01', 'm-02', 'm-05', 'm-06', 'm-08', 'm-10', 'm-12', 'm-14'];
  a5Pass.forEach((memberId, index) => {
    const info = memberId === 'm-08' || memberId === 'm-10';
    addRegistration(db, {
      id: `r-05-${String(index + 1).padStart(3, '0')}`,
      activityId: 'act-05',
      memberId,
      status: 'pass',
      registeredAt: at(-12, 20, index * 4),
      reviewedAt: at(-11, 9, index * 5),
      preferences: [{ sessionId: 's-05a', positionIds: [info ? 'pos-05a-info' : 'pos-05a-member'] }],
      placements: [{ sessionId: 's-05a', positionId: info ? 'pos-05a-info' : 'pos-05a-member', role: info ? 'info' : 'member' }],
    });
    addPunch(db, { activityId: 'act-05', sessionId: 's-05a', memberId, type: 'check_in', at: at(-5, 8, 48 + (index % 10)) });
    addPunch(db, { activityId: 'act-05', sessionId: 's-05a', memberId, type: 'check_out', at: at(-5, 17, 52 + (index % 7)) });
  });
  db.collaborators.push({
    id: 'col-05-01',
    activityId: 'act-05',
    memberId: 'm-02',
    responsibilityType: 'collaborator',
    canManageRegistrations: false,
    canManageAttendance: true,
    status: 'active',
    startedAt: at(-13, 10),
    endedAt: null,
    assignedByUserId: 'u-01',
    endedByUserId: null,
    source: 'app',
    reason: '协助现场考勤',
  });

  // ═══════════════════════════════════════════════════════════════
  // act-06 梧桐山轮值（11 月） —— 已关账，账本与更正账本可查
  // ═══════════════════════════════════════════════════════════════
  addActivity(db, {
    id: 'act-06',
    code: 'A-2026-1108',
    title: '梧桐山轮值（11 月）',
    description: '月度轮值：周末在梧桐山主要登山口值守与劝导。',
    activityTypeCode: 'wutongshan_duty',
    organizationId: 'org-mountain',
    statusCode: 'completed',
    startAt: at(-21, 8, 0),
    endAt: at(-21, 18, 0),
    location: '梧桐山北门',
    capacity: 12,
    requiresInsurance: true,
    initiatorMemberId: 'm-07',
    ownerMemberId: 'm-01',
    closureStatus: 'closed',
    nextAction: null,
  });
  addSession(db, { id: 's-06a', activityId: 'act-06', code: 'S1', name: '轮值', startAt: at(-21, 8, 0), endAt: at(-21, 18, 0), locationText: '梧桐山北门', sortOrder: 0, checkInOpenAt: at(-21, 7, 30), checkInCloseAt: at(-21, 8, 30), checkOutOpenAt: at(-21, 17, 30), checkOutCloseAt: at(-21, 18, 30), capacity: 12 });
  addPosition(db, { id: 'pos-06a-member', activityId: 'act-06', sessionId: 's-06a', code: 'member', name: '轮值队员', attendanceRoleCode: 'member', capacity: 10, sortOrder: 0 });
  addPosition(db, { id: 'pos-06a-front', activityId: 'act-06', sessionId: 's-06a', code: 'front_command', name: '前指', attendanceRoleCode: 'front_command', capacity: 2, sortOrder: 1 });
  const a6Pass = ['m-01', 'm-02', 'm-04', 'm-05', 'm-07', 'm-08', 'm-09', 'm-10', 'm-13', 'm-14'];
  a6Pass.forEach((memberId, index) => {
    // m-01（陈岚）以普通队员身份参加轮值：她的时长计入志愿服务，队员端首页才有正式服务时长。
    const front = memberId === 'm-07';
    addRegistration(db, {
      id: `r-06-${String(index + 1).padStart(3, '0')}`,
      activityId: 'act-06',
      memberId,
      status: 'pass',
      registeredAt: at(-30, 20, index * 3),
      reviewedAt: at(-29, 9, index * 4),
      preferences: [{ sessionId: 's-06a', positionIds: [front ? 'pos-06a-front' : 'pos-06a-member'] }],
      placements: [{ sessionId: 's-06a', positionId: front ? 'pos-06a-front' : 'pos-06a-member', role: front ? 'front_command' : 'member' }],
    });
    addPunch(db, { activityId: 'act-06', sessionId: 's-06a', memberId, type: 'check_in', at: at(-21, 7, 50 + (index % 8)) });
    addPunch(db, { activityId: 'act-06', sessionId: 's-06a', memberId, type: 'check_out', at: at(-21, 17, 50 + (index % 9)) });
  });
  db.feedback.push({ activityId: 'act-06', memberId: 'm-02', rating: 5, comment: '轮值安排清晰，物资齐全。', createdAt: at(-20, 20, 0), updatedAt: at(-20, 20, 0), eligibilityCorrected: false });

  // ═══════════════════════════════════════════════════════════════
  // act-07 12 月水域救援演练 —— 草稿，可编辑后提审
  // ═══════════════════════════════════════════════════════════════
  addActivity(db, {
    id: 'act-07',
    locationLongitude: 114.496,
    locationLatitude: 22.574,
    code: 'A-2026-1207',
    title: '12 月水域救援演练',
    description: '静水与激流基础科目演练，正在补充场次与岗位。',
    activityTypeCode: 'team_training',
    organizationId: 'org-water',
    statusCode: 'draft',
    startAt: at(12, 8, 30),
    endAt: at(12, 17, 0),
    location: '大鹏湾训练水域',
    capacity: 20,
    requiresInsurance: true,
    isPublicRegistration: false,
    registrationModeCode: 'admin_only',
    initiatorMemberId: 'm-01',
    ownerMemberId: 'm-01',
    closureStatus: 'draft',
    nextAction: '完善场次与岗位后提交发布审核',
    origin: 'professional',
  });
  addSession(db, { id: 's-07a', longitude: 114.496, latitude: 22.574, activityId: 'act-07', code: 'S1', name: '上午演练', startAt: at(12, 8, 30), endAt: at(12, 12, 0), locationText: '大鹏湾训练水域', sortOrder: 0, radiusMeters: 400 });
  addPosition(db, { id: 'pos-07a-member', activityId: 'act-07', sessionId: 's-07a', code: 'member', name: '演练队员', attendanceRoleCode: 'member', capacity: 16, sortOrder: 0 });
  addPosition(db, { id: 'pos-07a-coach', activityId: 'act-07', sessionId: 's-07a', code: 'coach', name: '教练', attendanceRoleCode: 'coach', capacity: 2, sortOrder: 1 });
  addPosition(db, { id: 'pos-07a-info', activityId: 'act-07', sessionId: 's-07a', code: 'info', name: '信息员', attendanceRoleCode: 'info', capacity: 2, sortOrder: 2 });

  // ═══════════════════════════════════════════════════════════════
  // act-08-uav 无人机小组轮值 —— 发布审核中
  // ═══════════════════════════════════════════════════════════════
  addActivity(db, {
    id: 'act-08-uav',
    locationLongitude: 114.063,
    locationLatitude: 22.546,
    code: 'A-2026-1208',
    title: '无人机小组轮值',
    description: '无人机小组周末轮值与设备巡检。',
    activityTypeCode: 'icc_duty',
    organizationId: 'org-hq',
    statusCode: 'draft',
    startAt: at(8, 9, 0),
    endAt: at(8, 18, 0),
    location: '队部无人机库房',
    capacity: 8,
    initiatorMemberId: 'm-01',
    ownerMemberId: 'm-01',
    closureStatus: 'publish-review-pending',
    nextAction: '等待发布审核',
    publishReview: { requestId: 'pr-08-01', submittedTitle: '无人机小组轮值', submittedByUserId: 'u-01', submittedByMemberId: 'm-01', requestType: 'initial', requestVersion: 1, status: 'pending', reviewNote: null, submittedAt: at(-1, 11, 30), reviewedAt: null, directPublish: false },
  });
  addSession(db, { id: 's-08a', longitude: 114.063, latitude: 22.546, activityId: 'act-08-uav', code: 'S1', name: '轮值', startAt: at(8, 9, 0), endAt: at(8, 18, 0), locationText: '队部无人机库房', sortOrder: 0 });
  addPosition(db, { id: 'pos-08a-member', activityId: 'act-08-uav', sessionId: 's-08a', code: 'member', name: '轮值队员', attendanceRoleCode: 'member', capacity: 6, sortOrder: 0 });
  addPosition(db, { id: 'pos-08a-info', activityId: 'act-08-uav', sessionId: 's-08a', code: 'info', name: '信息员', attendanceRoleCode: 'info', capacity: 2, sortOrder: 1 });

  // ═══════════════════════════════════════════════════════════════
  // act-09 对外急救培训（社区） —— 审核退回，待修改重提
  // ═══════════════════════════════════════════════════════════════
  addActivity(db, {
    id: 'act-09',
    code: 'A-2026-1209',
    title: '对外急救培训（社区）',
    description: '面向社区居民的急救科普培训。',
    activityTypeCode: 'external_training',
    organizationId: 'org-training',
    statusCode: 'draft',
    startAt: at(5, 14, 0),
    endAt: at(5, 17, 0),
    location: '福田区某社区活动中心',
    capacity: 30,
    initiatorMemberId: 'm-01',
    ownerMemberId: 'm-01',
    closureStatus: 'draft',
    nextAction: '按退回意见修改后重新提交',
    publishReview: { requestId: 'pr-09-01', submittedByUserId: 'u-01', submittedByMemberId: 'm-01', requestType: 'initial', requestVersion: 1, status: 'returned', reviewNote: '请补充场次具体地点、保险要求与报名表后重新提交。', submittedAt: at(-3, 16, 0), reviewedAt: at(-2, 10, 20), directPublish: false },
  });
  addSession(db, { id: 's-09a', activityId: 'act-09', code: 'S1', name: '培训', startAt: at(5, 14, 0), endAt: at(5, 17, 0), locationText: '社区活动中心', sortOrder: 0 });
  addPosition(db, { id: 'pos-09a-instructor', activityId: 'act-09', sessionId: 's-09a', code: 'instructor', name: '讲师', attendanceRoleCode: 'instructor', capacity: 2, sortOrder: 0 });
  addPosition(db, { id: 'pos-09a-assistant', activityId: 'act-09', sessionId: 's-09a', code: 'assistant', name: '助教', attendanceRoleCode: 'assistant', capacity: 4, sortOrder: 1 });

  // ═══════════════════════════════════════════════════════════════
  // act-10 ~ act-12 生命周期终态
  // ═══════════════════════════════════════════════════════════════
  addActivity(db, {
    id: 'act-10',
    code: 'A-2026-1120',
    title: '台风天备勤',
    description: '台风过境期间备勤，因预警解除取消。',
    activityTypeCode: 'assembled_no_action',
    organizationId: 'org-hq',
    statusCode: 'cancelled',
    startAt: at(-9, 8, 0),
    endAt: at(-9, 20, 0),
    location: '队部',
    capacity: 40,
    initiatorMemberId: 'm-01',
    ownerMemberId: 'm-01',
    closureStatus: 'cancelled',
    nextAction: null,
  });
  addActivity(db, {
    id: 'act-11',
    code: 'A-2026-1115',
    title: '赛事保障（提前结束）',
    description: '因天气原因提前终止。',
    activityTypeCode: 'event_support',
    organizationId: 'org-support',
    statusCode: 'terminated',
    startAt: at(-14, 7, 0),
    endAt: at(-14, 19, 0),
    location: '湾体育中心',
    capacity: 30,
    initiatorMemberId: 'm-01',
    ownerMemberId: 'm-01',
    closureStatus: 'cancelled',
    nextAction: null,
  });
  addSession(db, { id: 's-11a', activityId: 'act-11', code: 'S1', name: '保障', startAt: at(-14, 7, 0), endAt: at(-14, 19, 0), locationText: '湾体育中心', sortOrder: 0 });
  addPosition(db, { id: 'pos-11a-member', activityId: 'act-11', sessionId: 's-11a', code: 'member', name: '保障队员', attendanceRoleCode: 'member', capacity: 30, sortOrder: 0 });
  addActivity(db, {
    id: 'act-12',
    code: 'A-2026-1012',
    title: '旧草稿（已归档）',
    description: '长期未处理的草稿，已归档。',
    activityTypeCode: 'general_meeting',
    organizationId: 'org-hq',
    statusCode: 'archived',
    archivedFromStatusCode: 'draft',
    startAt: at(-40, 9, 0),
    endAt: at(-40, 12, 0),
    location: '队部',
    initiatorMemberId: 'm-01',
    ownerMemberId: 'm-01',
    closureStatus: 'archived',
    nextAction: null,
  });

  // ═══════════════════════════════════════════════════════════════
  // act-13 山地队体能训练 —— 林海负责，9 天后，公开报名
  // ═══════════════════════════════════════════════════════════════
  addActivity(db, {
    id: 'act-13',
    code: 'A-2026-1213',
    title: '山地队体能训练',
    description: '周三晚间体能训练，含负重爬升与核心训练。',
    activityTypeCode: 'team_training',
    organizationId: 'org-mountain',
    statusCode: 'published',
    startAt: at(9, 19, 0),
    endAt: at(9, 21, 0),
    location: '笔架山公园',
    capacity: 22,
    registrationDeadline: at(8, 18, 0),
    initiatorMemberId: 'm-02',
    ownerMemberId: 'm-02',
    nextAction: '审核报名',
  });
  addSession(db, { id: 's-13a', activityId: 'act-13', code: 'S1', name: '体能训练', startAt: at(9, 19, 0), endAt: at(9, 21, 0), locationText: '笔架山公园东门', sortOrder: 0 });
  addPosition(db, { id: 'pos-13a-member', activityId: 'act-13', sessionId: 's-13a', code: 'member', name: '参训队员', attendanceRoleCode: 'member', capacity: 20, sortOrder: 0 });
  addPosition(db, { id: 'pos-13a-coach', activityId: 'act-13', sessionId: 's-13a', code: 'coach', name: '教练', attendanceRoleCode: 'coach', capacity: 2, sortOrder: 1 });
  db.registrationForms['act-13'] = {
    version: 1,
    fields: [
      { fieldCode: 'intensity', typeCode: 'single_choice', label: '训练强度', helpText: '教练据此分组', required: true, visibilityCode: 'self_and_owner', exportable: true, sortOrder: 0, minValue: null, maxValue: null, minLength: null, maxLength: null, maxSelections: null, options: [{ value: 'basic', label: '基础' }, { value: 'standard', label: '标准' }, { value: 'advanced', label: '进阶' }] },
      { fieldCode: 'remark', typeCode: 'short_text', label: '备注', helpText: '伤病史或其他需要教练留意的情况', required: false, visibilityCode: 'self_and_owner', exportable: false, sortOrder: 1, minValue: null, maxValue: null, minLength: null, maxLength: 60, maxSelections: null, options: null },
    ],
  };
  const a13Pass = ['m-02', 'm-07', 'm-13', 'm-16', 'm-04', 'm-17'];
  a13Pass.forEach((memberId, index) => {
    const coach = memberId === 'm-07';
    addRegistration(db, {
      id: `r-13-${String(index + 1).padStart(3, '0')}`,
      activityId: 'act-13',
      memberId,
      status: 'pass',
      registeredAt: at(-2, 21, index * 6),
      reviewedAt: at(-2, 22, index * 3),
      formVersion: 1,
      answers: [{ fieldCode: 'intensity', value: ['standard', 'advanced', 'standard', 'basic', 'standard', 'advanced'][index] }],
      preferences: [{ sessionId: 's-13a', positionIds: [coach ? 'pos-13a-coach' : 'pos-13a-member'] }],
      placements: [{ sessionId: 's-13a', positionId: coach ? 'pos-13a-coach' : 'pos-13a-member', role: coach ? 'coach' : 'member' }],
    });
  });
  ['m-05', 'm-06', 'm-12'].forEach((memberId, index) => {
    addRegistration(db, {
      id: `r-13-10${index + 1}`,
      activityId: 'act-13',
      memberId,
      status: 'pending',
      registeredAt: at(-1, 9 + index * 2, 30),
      formVersion: 1,
      answers: [{ fieldCode: 'intensity', value: ['basic', 'standard', 'standard'][index] }],
      preferences: [{ sessionId: 's-13a', positionIds: ['pos-13a-member'] }],
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // act-14 城市搜救队月度例会 —— 无场次的旧式活动（legacy 报名链）
  // ═══════════════════════════════════════════════════════════════
  addActivity(db, {
    id: 'act-14',
    code: 'A-2026-1214',
    title: '城市搜救队月度例会',
    description: '月度工作例会与案例复盘。',
    activityTypeCode: 'general_meeting',
    organizationId: 'org-city',
    statusCode: 'published',
    startAt: at(4, 19, 30),
    endAt: at(4, 21, 30),
    location: '队部二楼会议室',
    capacity: 40,
    registrationDeadline: at(4, 12, 0),
    initiatorMemberId: 'm-01',
    ownerMemberId: 'm-01',
    nextAction: null,
  });
  addRegistration(db, { id: 'r-14-001', activityId: 'act-14', memberId: 'm-05', status: 'pass', registeredAt: at(-1, 12), reviewedAt: at(-1, 12) });
  addRegistration(db, { id: 'r-14-002', activityId: 'act-14', memberId: 'm-06', status: 'pass', registeredAt: at(-1, 13), reviewedAt: at(-1, 13) });

  db.counters = { reg: 300, pi: 300, pe: 400, qr: 50, inv: 50, vis: 50, col: 50, alloc: 20, up: 20, att: 50, job: 50, ntf: 100, cnt: 100, cert: 50, ins: 50, sv: 50, ts: 50, tc: 50, out: 50, mc: 50, seal: 50, op: 200 };

  // ───────── 政策与模板目录（各域共用，勿在别处重复定义） ─────────
  const longAgo = at(-400, 0);
  db.catalog.timePolicies.push(
    { policyId: 'tp-default', versionId: 'tp-default-v1', definitionHash: hash('tp-default-v1'), policyCode: 'default_time', policyName: '默认时长政策', effectiveFrom: longAgo, effectiveUntil: null },
    { policyId: 'tp-training', versionId: 'tp-training-v2', definitionHash: hash('tp-training-v2'), policyCode: 'training_time', policyName: '训练时长政策', effectiveFrom: longAgo, effectiveUntil: null },
  );
  db.catalog.contributionPolicies.push(
    { policyId: 'cp-default', versionId: 'cp-default-v1', definitionHash: hash('cp-default-v1'), evaluatorVersion: 1, policyCode: 'default_contribution', policyName: '默认贡献政策', effectiveFrom: longAgo, effectiveUntil: null },
    { policyId: 'cp-event', versionId: 'cp-event-v2', definitionHash: hash('cp-event-v2'), evaluatorVersion: 1, policyCode: 'event_contribution', policyName: '赛事保障贡献政策', effectiveFrom: longAgo, effectiveUntil: null },
  );
  db.catalog.metricSets.push(
    { id: 'ms-01', code: 'activity_participation', version: 1, schemaVersion: 1, definitionHash: hash('ms-01'), name: '活动参与指标集' },
    { id: 'ms-02', code: 'training_outcome', version: 1, schemaVersion: 1, definitionHash: hash('ms-02'), name: '训练成果指标集' },
  );
  db.catalog.metricDefinitions['ms-01'] = [
    { key: 'actual_participant_count', sortOrder: 0, required: true, metricDefinitionId: 'md-count', definitionHash: hash('md-count'), definition: { schemaVersion: 1, code: 'actual_participant_count', version: 1, name: '实际参与人数', configuration: { kindCode: 'non_negative_integer', unit: '人', minimum: 0, maximum: 100000 } } },
    { key: 'actual_participation_hours', sortOrder: 1, required: true, metricDefinitionId: 'md-hours', definitionHash: hash('md-hours'), definition: { schemaVersion: 1, code: 'actual_participation_hours', version: 1, name: '实际参与时长', configuration: { kindCode: 'non_negative_decimal', unit: '小时', scale: 2, minimum: '0', maximum: '100000' } } },
    { key: 'training_completed', sortOrder: 2, required: false, metricDefinitionId: 'md-completed', definitionHash: hash('md-completed'), definition: { schemaVersion: 1, code: 'training_completed', version: 1, name: '是否完成全部科目', configuration: { kindCode: 'boolean', unit: null } } },
    { key: 'training_level', sortOrder: 3, required: false, metricDefinitionId: 'md-level', definitionHash: hash('md-level'), definition: { schemaVersion: 1, code: 'training_level', version: 1, name: '训练评级', configuration: { kindCode: 'single_choice', unit: null, options: [{ code: 'pass', label: '合格' }, { code: 'good', label: '良好' }, { code: 'excellent', label: '优秀' }] } } },
  ];
  db.catalog.metricDefinitions['ms-02'] = [
    { key: 'actual_participant_count', sortOrder: 0, required: true, metricDefinitionId: 'md-count', definitionHash: hash('md-count'), definition: { schemaVersion: 1, code: 'actual_participant_count', version: 1, name: '实际参与人数', configuration: { kindCode: 'non_negative_integer', unit: '人', minimum: 0, maximum: 100000 } } },
    { key: 'actual_participation_hours', sortOrder: 1, required: true, metricDefinitionId: 'md-hours', definitionHash: hash('md-hours'), definition: { schemaVersion: 1, code: 'actual_participation_hours', version: 1, name: '实际参与时长', configuration: { kindCode: 'non_negative_decimal', unit: '小时', scale: 2, minimum: '0', maximum: '100000' } } },
  ];
  const family = (id: string, code: string, name: string, categoryCode: string) => ({ id, code, name, categoryCode });
  db.catalog.templateVersions.push(
    {
      id: 'tv-event-v5',
      visibilityCode: 'internal',
      code: 'event_support_v5',
      name: '赛事保障模板',
      version: 5,
      schemaVersion: 5,
      definitionHash: hash('tv-event-v5'),
      statusCode: 'active',
      activityTypeCode: 'event_support',
      family: family('tf-support', 'support', '保障', 'support'),
      effectiveFrom: longAgo,
      effectiveTo: null,
      createdAt: longAgo,
      updatedAt: longAgo,
    },
    {
      id: 'tv-training-v4',
      visibilityCode: 'internal',
      code: 'team_training_v4',
      name: '队伍训练模板',
      version: 4,
      schemaVersion: 4,
      definitionHash: hash('tv-training-v4'),
      statusCode: 'active',
      activityTypeCode: 'team_training',
      family: family('tf-training', 'training', '训练', 'training'),
      effectiveFrom: longAgo,
      effectiveTo: null,
      createdAt: longAgo,
      updatedAt: longAgo,
    },
    {
      id: 'tv-meeting-v3',
      visibilityCode: 'internal',
      code: 'general_meeting_v3',
      name: '例会模板',
      version: 3,
      schemaVersion: 3,
      definitionHash: hash('tv-meeting-v3'),
      statusCode: 'active',
      activityTypeCode: 'general_meeting',
      family: family('tf-other', 'other', '其他', 'other'),
      effectiveFrom: longAgo,
      effectiveTo: null,
      createdAt: longAgo,
      updatedAt: longAgo,
    },
  );
}
