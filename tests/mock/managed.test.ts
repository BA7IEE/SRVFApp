import type { AppManagedActivityDetailDto } from '@/api/generated/app/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatch, getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';
import type { MockOutcomeState, MockSettlementState } from '@/mock/types';

const BASE = '/api/app/v1/my/managed-activities';

const call = (
  method: string,
  path: string,
  body?: Record<string, unknown>,
  query?: Record<string, unknown>,
) => dispatch({ method, path, body, query });

const login = (username: string) => call('POST', '/api/auth/v1/login', { username, password: DEMO_PASSWORD });

async function expectCode(promise: Promise<unknown>, code: number): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

interface ListPage {
  items: {
    activityId: string;
    statusCode: string;
    relationship: string;
    pendingRegistrations: number;
    staleDraft: boolean;
    nextAction: string | null;
  }[];
  total: number;
}

interface Detail {
  activity: {
    id: string;
    title: string;
    statusCode: string;
    organizationId: string;
    capacity: number | null;
    description: string | null;
    coverImageUrl: string | null;
    galleryImageUrls: string[];
    workflowRevision: number;
  };
  initiator?: { id: string };
  owner?: { id: string };
  myResponsibility?: {
    responsibilityType: string;
    canManageRegistrations: boolean;
    canManageAttendance: boolean;
  };
  publishReview: {
    latestRequestId: string | null;
    requestType: string | null;
    status: string | null;
    canDirectPublish: boolean;
  };
  counts: { pendingRegistrations: number; waitlistedRegistrations: number };
  closure: { status: string; nextAction: string | null };
}

interface CreationResult {
  activity: { activityId: string; createdStatusCode: string };
  mode: string;
  replayed: boolean;
  followUpItems: { itemCode: string; statusCode: string }[];
}

const shift = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes * 60_000).toISOString();

const professionalBody = (operationKey: string) => {
  const startAt = shift(new Date().toISOString(), 24 * 60);
  const endAt = shift(startAt, 6 * 60);
  return {
    operationKey,
    title: '城市搜救队绳索训练',
    organizationId: 'org-city',
    activityTypeCode: 'team_training',
    allocationModeCode: 'qualification_rank',
    startAt,
    endAt,
    location: '龙岗训练基地',
    locationLongitude: 114.224,
    locationLatitude: 22.66,
    description: '绳索系统搭建与上升下降练习。',
    capacity: 12,
    isPublicRegistration: true,
    requiresInsurance: true,
    sessions: [
      {
        session: {
          code: 'S1',
          name: '上午场',
          startAt,
          endAt: shift(endAt, -60),
          locationText: '龙岗训练基地 A 区',
          longitude: 114.224,
          latitude: 22.66,
          capacity: 12,
          checkInOpenAt: shift(startAt, -30),
          checkInCloseAt: shift(startAt, 30),
          checkOutOpenAt: shift(endAt, -90),
          checkOutCloseAt: shift(endAt, -30),
          locationRequired: true,
          radiusMeters: 150,
        },
        positions: [
          { code: 'member', name: '参训队员', attendanceRoleCode: 'member', capacity: 10 },
          { code: 'coach', name: '教练', attendanceRoleCode: 'coach', capacity: 2 },
        ],
      },
    ],
    metricSelection: {
      metricRequirementCode: 'required',
      metricSetPointer: {
        id: 'ms-02',
        code: 'training_outcome',
        version: 1,
        schemaVersion: 1,
        definitionHash: getDb().catalog.metricSets[1].definitionHash,
      },
    },
  };
};

function seedClosure(activityId: string, closedAt: string): void {
  const state: MockSettlementState = {
    run: {
      id: `run-${activityId}`,
      statusCode: 'closed',
      currentDraftVersion: null,
      currentSubmittedVersion: null,
      currentPostedVersion: 1,
      currentClosureRevision: 1,
    },
    seals: [],
    versions: [],
    items: {},
    closure: {
      id: `clo-${activityId}`,
      revision: 1,
      statusCode: 'active',
      settlementVersionId: 'sv-1',
      postingBatchId: 'pb-1',
      closedAt,
      archiveWaitingUntil: shift(closedAt, 30 * 24 * 60),
    },
    gaps: [],
  };
  getDb().settlement[activityId] = state;
}

beforeEach(() => {
  resetDb();
});

describe('列表与权限', () => {
  it('负责人看到自己管理的活动；默认不含归档，按状态筛选', async () => {
    await login('chenlan');
    const all = (await call('GET', BASE, undefined, { pageSize: 100 })).data as ListPage;
    const ids = all.items.map((item) => item.activityId);
    expect(ids).toContain('act-01');
    expect(ids).toContain('act-14');
    expect(ids).not.toContain('act-12'); // 已归档
    expect(ids).not.toContain('act-13'); // 林海负责

    const byId = new Map(all.items.map((item) => [item.activityId, item]));
    expect(byId.get('act-01')?.relationship).toBe('owner');
    expect(byId.get('act-02')?.pendingRegistrations).toBe(4);
    expect(byId.get('act-07')?.staleDraft).toBe(false);
    expect(byId.get('act-08-uav')?.nextAction).toBe('等待发布审核');

    const drafts = (await call('GET', BASE, undefined, { statusCode: 'draft', pageSize: 100 }))
      .data as ListPage;
    expect(drafts.items.map((item) => item.activityId).sort()).toEqual(['act-07', 'act-08-uav', 'act-09']);
    const archived = (await call('GET', BASE, undefined, { statusCode: 'archived' })).data as ListPage;
    expect(archived.items.map((item) => item.activityId)).toEqual(['act-12']);
    const withArchived = (await call('GET', BASE, undefined, { includeArchived: true, pageSize: 100 }))
      .data as ListPage;
    expect(withArchived.items.map((item) => item.activityId)).toContain('act-12');
  });

  it('协办人看得到活动，但改不了活动本身；非管理者与未登录被拒', async () => {
    await login('linhai');
    const list = (await call('GET', BASE, undefined, { pageSize: 100 })).data as ListPage;
    const ids = list.items.map((item) => item.activityId);
    expect(ids).toContain('act-02');
    expect(ids).toContain('act-05');
    expect(ids).not.toContain('act-06'); // 只是到场者

    const detail = (await call('GET', `${BASE}/act-02`)).data as Detail;
    expect(detail.myResponsibility).toMatchObject({
      responsibilityType: 'collaborator',
      canManageRegistrations: true,
      canManageAttendance: false,
    });
    expect(detail.owner?.id).toBe('m-01');
    await expectCode(call('PATCH', `${BASE}/act-02`, { description: '协办人不能改' }), 30100);
    await expectCode(call('GET', `${BASE}/act-01`), 30100);
    await expectCode(call('GET', `${BASE}/act-99`), 20001);
  });

  it('未登录访问管理端一律 40100', async () => {
    resetDb();
    await expectCode(call('GET', BASE), 40100);
    await expectCode(call('GET', `${BASE}/act-01`), 40100);
    await expectCode(
      call('POST', `${BASE}/act-07/cancel`, {
        reason: 'x',
        strongConfirmed: true,
        operationKey: 'op-anon-0001',
      }),
      40100,
    );
  });

  it('志愿者看不到任何管理活动，也不能发起', async () => {
    await login('zhoumo');
    const list = (await call('GET', BASE)).data as ListPage;
    expect(list.total).toBe(0);
    await expectCode(call('GET', `${BASE}/organization-options`), 20019);
    await expectCode(
      call('POST', BASE, {
        title: 'x',
        activityTypeCode: 'team_training',
        allocationModeCode: 'first_come',
        organizationId: 'org-volunteer',
        startAt: shift(new Date().toISOString(), 60),
        endAt: shift(new Date().toISOString(), 120),
        location: 'x',
      }),
      20019,
    );
  });
});

describe('创建', () => {
  const startAt = shift(new Date().toISOString(), 24 * 60);
  const endAt = shift(startAt, 8 * 60);

  it('常用地点仅本人可见，同一位置只保留最近补充，移除不影响别人', async () => {
    const url = '/api/app/v1/my/activity-place-presets';
    await login('chenlan');
    const place = { addressText: '演练街 1 号', longitude: 114.224, latitude: 22.66 };
    await expectCode(call('POST', url, { ...place, latitude: 99 }), 20260);
    const first = (await call('POST', url, place)).data as { id: string };
    expect((await call('POST', url, { ...place, instruction: '北门' })).data).toMatchObject({
      id: first.id,
      instruction: '北门',
    });
    await login('linhai');
    expect((await call('GET', url)).data).toEqual([]);
    await call('DELETE', url + '/' + first.id);
    await login('chenlan');
    expect((await call('GET', url)).data).toEqual([{ ...place, id: first.id, instruction: '北门' }]);
    await call('DELETE', url + '/' + first.id);
    expect((await call('GET', url)).data).toEqual([]);
  });

  it('快速创建生成草稿，发起人是本人', async () => {
    await login('chenlan');
    const created = (
      await call('POST', BASE, {
        title: '城市队夜间体能训练',
        activityTypeCode: 'team_training',
        allocationModeCode: 'first_come',
        organizationId: 'org-city',
        startAt,
        endAt,
        location: '笔架山公园',
        locationLongitude: 114.02,
        locationLatitude: 22.54,
        description: '列表说明',
        registrationNotes: '报名提示',
        content: { format: 'markdown', body: '# 详情正文' },
        capacity: 20,
        registrationDeadline: startAt,
      })
    ).data as Detail;
    expect(created.activity.statusCode).toBe('draft');
    expect(created.activity).toMatchObject({
      description: '列表说明',
      registrationNotes: '报名提示',
      content: { format: 'markdown', body: '# 详情正文' },
      registrationDeadline: startAt,
    });
    const draftPath = BASE + '/' + created.activity.id;
    await expectCode(call('PATCH', draftPath, { location: '现场入口' }), 20260);
    const edited = (await call('PATCH', draftPath, { locationSupplement: '现场入口' })).data;
    expect(edited).toMatchObject({
      activity: {
        location: '笔架山公园',
        locationSupplement: '现场入口',
        locationLongitude: 114.02,
        locationLatitude: 22.54,
      },
    });
    expect(
      (
        await call('PATCH', draftPath, {
          location: '中心公园',
          locationLongitude: 114.03,
          locationLatitude: 22.55,
          locationSupplement: '',
        })
      ).data,
    ).toMatchObject({
      activity: {
        location: '中心公园',
        locationLongitude: 114.03,
        locationLatitude: 22.55,
        locationSupplement: null,
      },
    });

    expect(created.initiator?.id).toBe('m-01');
    expect(created.owner).toBeUndefined();
    expect(created.closure).toMatchObject({ status: 'draft', nextAction: '提交发布审核' });
    expect(created.publishReview.canDirectPublish).toBe(false);

    const list = (await call('GET', BASE, undefined, { pageSize: 100 })).data as ListPage;
    expect(list.items[0].activityId).toBe(created.activity.id);
  });

  it('快速创建校验：时间、截止、组织、类型', async () => {
    await login('chenlan');
    const base = {
      title: 'x',
      activityTypeCode: 'team_training',
      allocationModeCode: 'first_come',
      organizationId: 'org-city',
      startAt,
      endAt,
      location: '地点',
    };
    await expectCode(call('POST', BASE, { ...base, startAt: endAt, endAt: startAt }), 20015);
    for (const registrationDeadline of [shift(startAt, 30), endAt]) {
      expect((await call('POST', BASE, { ...base, registrationDeadline, locationLongitude: 114.02, locationLatitude: 22.54 })).data).toMatchObject({
        activity: { registrationDeadline },
      });
    }
    await expectCode(call('POST', BASE, { ...base, registrationDeadline: shift(endAt, 1) }), 20016);
    await expectCode(call('POST', BASE, { ...base, organizationId: 'org-hq' }), 20011);
    await expectCode(call('POST', BASE, { ...base, organizationId: 'org-water' }), 20020);
    await expectCode(call('POST', BASE, { ...base, organizationId: 'org-none' }), 11001);
    await expectCode(call('POST', BASE, { ...base, activityTypeCode: 'not_a_type' }), 20012);
    await expectCode(call('POST', BASE, { ...base, genderRequirementCode: 'x' }), 20013);
    await expectCode(call('POST', BASE, { ...base, capacity: 0 }), 20014);
    await expectCode(call('POST', BASE, { ...base, title: '  ' }), 40000);
  });

  it('部门发起模式 B 需要目标部门发布权', async () => {
    await login('chenlan');
    const base = {
      title: '部门模式 B 训练',
      activityTypeCode: 'team_training',
      allocationModeCode: 'first_come',
      organizationId: 'org-city',
      startAt,
      endAt,
      location: '训练场',
      locationLongitude: 114.02,
      locationLatitude: 22.54,
    };
    const organization = getDb().organizations.find((item) => item.id === 'org-city')!;
    organization.activityInitiationMode = 'B';
    await expectCode(call('POST', BASE, base), 20020);
    const member = getDb().members.find((item) => item.id === 'm-01')!;
    member.publishOrganizationIds = ['org-city'];
    expect((await call('POST', BASE, base)).data).toMatchObject({
      activity: { statusCode: 'draft', organizationId: 'org-city' },
    });
  });

  it('专业创建原子写入场次、岗位与指标选择；同键重放、换内容冲突', async () => {
    await login('chenlan');
    const body = professionalBody('op-professional-0001');
    const first = (await call('POST', `${BASE}/professional`, body)).data as CreationResult;
    expect(first).toMatchObject({ mode: 'professional', replayed: false });
    expect(first.followUpItems).toEqual([]);
    const activityId = first.activity.activityId;
    expect(getDb().sessions.filter((session) => session.activityId === activityId)).toHaveLength(1);
    expect(getDb().positions.filter((position) => position.activityId === activityId)).toHaveLength(2);
    expect(getDb().outcomes[activityId]).toMatchObject({
      metricRequirementCode: 'required',
      metricSetVersionId: 'ms-02',
      confirmedRevisionId: null,
    });
    expect(getDb().activities.find((activity) => activity.id === activityId)).toMatchObject({
      statusCode: 'draft',
      origin: 'professional',
      ownerMemberId: null,
    });

    const replay = (await call('POST', `${BASE}/professional`, body)).data as CreationResult;
    expect(replay).toMatchObject({ replayed: true, activity: { activityId } });
    expect(getDb().activities.filter((activity) => activity.title === body.title)).toHaveLength(1);

    await expectCode(call('POST', `${BASE}/professional`, { ...body, title: '换了标题' }), 40000);

    const detail = (await call('GET', `${BASE}/${activityId}`)).data as Detail;
    expect(detail.activity.capacity).toBe(12);
  });

  it('专业创建校验：场次编码重复、时间越界、指标集不存在', async () => {
    await login('chenlan');
    const body = professionalBody('op-professional-0002');
    const duplicated = {
      ...body,
      sessions: [
        body.sessions[0],
        { ...body.sessions[0], session: { ...body.sessions[0].session, name: '下午场' } },
      ],
    };
    await expectCode(call('POST', `${BASE}/professional`, duplicated), 20131);
    const outOfRange = {
      ...body,
      sessions: [
        { ...body.sessions[0], session: { ...body.sessions[0].session, endAt: shift(body.endAt, 60) } },
      ],
    };
    await expectCode(call('POST', `${BASE}/professional`, outOfRange), 20134);
    const badWindow = {
      ...body,
      sessions: [
        {
          ...body.sessions[0],
          session: { ...body.sessions[0].session, checkInOpenAt: body.sessions[0].session.checkInCloseAt },
        },
      ],
    };
    await expectCode(call('POST', `${BASE}/professional`, badWindow), 20135);
    await expectCode(
      call('POST', `${BASE}/professional`, {
        ...body,
        metricSelection: { metricRequirementCode: 'required', metricSetPointer: { id: 'ms-none' } },
      }),
      20167,
    );
    await expectCode(call('POST', `${BASE}/professional`, { ...body, operationKey: 'short' }), 40000);
  });

  it('从模板创建物化模板场次；同键换内容 20162，未知模板 20161', async () => {
    await login('chenlan');
    const body = {
      operationKey: 'op-template-0001',
      title: '梧桐山轮值（12 月）',
      organizationId: 'org-city',
      startAt,
      endAt,
      location: '梧桐山北门集合点',
      templateVersionId: 'tv-duty-v3',
      defaultPlaceVisibilityCode: 'public',
      confirmedCapacity: 12,
      places: [
        {
          roleCode: 'primary',
          visibilityCode: 'public',
          inline: {
            name: '梧桐山集合点',
            addressText: '梧桐山北门集合点',
            checkInEligible: false,
            coordinate: { longitude: 114.20123, latitude: 22.58234, coordinateSystemCode: 'wgs84' },
          },
        },
      ],
    };
    await expectCode(
      call('POST', `${BASE}/from-template`, {
        ...body,
        operationKey: 'op-template-wrong-cap',
        confirmedCapacity: null,
      }),
      40000,
    );
    const inheritedCapacity = (
      await call('POST', `${BASE}/from-template`, {
        ...body,
        operationKey: 'op-template-keep-cap',
        confirmedCapacity: undefined,
        useActivityScheduleForSimpleTemplate: true,
      })
    ).data as CreationResult;
    expect(
      getDb().activities.find((candidate) => candidate.id === inheritedCapacity.activity.activityId)
        ?.capacity,
    ).toBe(12);
    const first = (await call('POST', `${BASE}/from-template`, body)).data as CreationResult;
    expect(first).toMatchObject({ mode: 'quick', replayed: false });
    const activity = getDb().activities.find((candidate) => candidate.id === first.activity.activityId);
    expect(activity).toMatchObject({
      statusCode: 'draft',
      origin: 'quick',
      templateVersionId: 'tv-duty-v3',
      activityTypeCode: 'wutongshan_duty',
      capacity: 12,
      location: '梧桐山北门集合点',
      locationLongitude: 114.20123,
      locationLatitude: 22.58234,
    });
    expect(getDb().sessions.filter((session) => session.activityId === activity?.id)).toEqual([
      expect.objectContaining({
        locationText: '梧桐山北门集合点',
        longitude: 114.20123,
        latitude: 22.58234,
        checkInOpenAt: startAt,
        checkInCloseAt: endAt,
        checkOutOpenAt: startAt,
        checkOutCloseAt: endAt,
      }),
    ]);
    expect((await call('GET', `${BASE}/${first.activity.activityId}`)).data).toMatchObject({
      activity: { locationLongitude: 114.20123, locationLatitude: 22.58234 },
    });

    expect(activity?.placeVisibility).toBe('public');
    const hidden = (
      await call('POST', `${BASE}/from-template`, {
        ...body,
        operationKey: 'op-template-private-meeting',
        visibilityCode: 'internal',
        places: [
          {
            ...body.places[0],
            visibilityCode: 'accepted',
            inline: { ...body.places[0].inline, instruction: '北门' },
          },
        ],
      })
    ).data as typeof first;
    const restricted = getDb().activities.find((a) => a.id === hidden.activity.activityId)!;
    expect(restricted).toMatchObject({
      visibilityCode: 'internal',
      placeVisibility: 'accepted',
      locationSupplement: '北门',
    });
    restricted.statusCode = 'published';
    expect((await call('GET', `/api/app/v1/activities/${restricted.id}`)).data).toMatchObject({
      location: '',
      locationSupplement: null,
      sessions: [expect.objectContaining({ locationText: '', locationSupplement: null })],
    });
    const scoped = (
      await call('POST', `${BASE}/from-template`, {
        ...body,
        operationKey: 'op-template-scoped',
        places: [
          ...body.places,
          {
            ...body.places[0],
            sessionCode: 'S1',
            inline: {
              ...body.places[0].inline,
              addressText: '另一个场次集合点',
              coordinate: { longitude: 114.25, latitude: 22.59, coordinateSystemCode: 'wgs84' },
            },
          },
        ],
      })
    ).data as CreationResult;
    expect(
      getDb().sessions.find((session) => session.activityId === scoped.activity.activityId),
    ).toMatchObject({ locationText: '另一个场次集合点', longitude: 114.25, latitude: 22.59 });

    getDb().catalog.templateVersions.find(
      (version) => version.id === body.templateVersionId,
    )!.sessionLocationText = '模板独立集合点';
    const original = () => ({
      activities: getDb().activities.map((a) => a.id),
      sessions: getDb().sessions.map((s) => s.id),
      positions: getDb().positions.map((p) => p.id),
      rules: Object.keys(getDb().qualificationRules),
    });
    const before = original();
    await expectCode(
      call('POST', `${BASE}/from-template`, {
        ...body,
        operationKey: 'op-template-distinct',
        gradeCodes: ['reserve'],
      }),
      20260,
    );
    expect(original()).toEqual(before);
    const inherited = (
      await call('POST', `${BASE}/from-template`, {
        ...body,
        operationKey: 'op-template-inherit',
        useActivityLocationForUnmappedSessions: true,
      })
    ).data as CreationResult;
    expect(
      getDb().sessions.find((session) => session.activityId === inherited.activity.activityId),
    ).toMatchObject({
      locationText: '梧桐山北门集合点',
      longitude: 114.20123,
      latitude: 22.58234,
    });

    expect((await call('POST', `${BASE}/from-template`, body)).data).toMatchObject({ replayed: true });
    await expectCode(call('POST', `${BASE}/from-template`, { ...body, location: '别处' }), 20162);
    await expectCode(
      call('POST', `${BASE}/from-template`, {
        ...body,
        operationKey: 'op-template-0002',
        templateVersionId: 'tv-none',
      }),
      20161,
    );
  });

  it('应急创建冻结呼叫受众并返回补齐事项；不能直接走正式发布', async () => {
    await login('chenlan');
    const before = getDb().notifications.length;
    const body = {
      operationKey: 'op-emergency-0001',
      title: '暴雨山体滑坡搜救',
      organizationId: 'org-city',
      startAt,
      endAt,
      location: '梧桐山北坡',
      locationSupplement: '演练入口',
      coarseLocation: '罗湖区',
      locationLongitude: 114.205,
      locationLatitude: 22.593,
      initiatorMemberId: 'm-01',
      activityTypeCode: 'rescue_mission',
      allocationModeCode: 'first_come',
      organizationIds: ['org-city'],
    };
    await expectCode(
      call('POST', `${BASE}/emergency`, {
        ...body,
        operationKey: 'op-emergency-missing-area',
        coarseLocation: ' ',
      }),
      40000,
    );
    expect(getDb().notifications).toHaveLength(before);
    const result = (await call('POST', `${BASE}/emergency`, body)).data as CreationResult;
    expect(result.mode).toBe('emergency');
    expect(result.followUpItems.find((item) => item.itemCode === 'session')?.statusCode).toBe('pending');
    expect(result.followUpItems.find((item) => item.itemCode === 'equipment')?.statusCode).toBe(
      'unrepresentable',
    );
    const activityId = result.activity.activityId;
    expect(getDb().notifications.length).toBeGreaterThan(before);
    const detail = await call('GET', `${BASE}/${activityId}`);
    expect(detail.data).toMatchObject({
      publishReview: { emergencyDraft: true, canDirectPublish: false },
      closure: { nextAction: '完善应急草稿（不可发布）' },
    });
    const calls = getDb().notifications.filter(
      (notification) => notification.title === '紧急呼叫：暴雨山体滑坡搜救',
    );
    expect(calls.length).toBeGreaterThan(0);
    for (const notification of calls) {
      expect(notification.body).toContain('罗湖区');
      expect(notification.body).not.toMatch(/梧桐山北坡|演练入口/);
    }
    expect(calls.some((notification) => notification.targetMemberId === 'm-05')).toBe(true);
    expect(calls.some((notification) => notification.targetMemberId === 'm-01')).toBe(false);
    expect(calls.some((notification) => notification.targetMemberId === 'm-02')).toBe(false); // 山地队，不在呼叫范围

    await expectCode(
      call('POST', `${BASE}/${activityId}/publish-reviews`, {
        operationKey: 'op-emergency-publish',
        confirmation: true,
      }),
      20030,
    );
    await expectCode(
      call('POST', `${BASE}/emergency`, { ...body, operationKey: 'op-emergency-0002', memberIds: ['m-05'] }),
      40000,
    );
    await expectCode(
      call('POST', `${BASE}/emergency`, {
        ...body,
        operationKey: 'op-emergency-0003',
        organizationIds: ['org-water'],
      }),
      30100,
    );
  });

  it('控制面关闭时新建命令 20163，状态接口如实返回', async () => {
    await login('chenlan');
    getDb().controlPlane = { mode: 'off', creationAvailability: 'unavailable' };
    expect((await call('GET', `${BASE}/control-plane/status`)).data).toEqual({
      mode: 'off',
      creationAvailability: 'unavailable',
    });
    await expectCode(call('POST', `${BASE}/professional`, professionalBody('op-professional-0003')), 20163);
    await expectCode(
      call('POST', `${BASE}/from-template`, {
        operationKey: 'op-template-0003',
        title: 'x',
        organizationId: 'org-city',
        startAt,
        endAt,
        location: 'x',
        templateVersionId: 'tv-duty-v3',
        defaultPlaceVisibilityCode: 'public',
      }),
      20163,
    );
  });

  it('选项接口按发起资格过滤', async () => {
    await login('chenlan');
    const organizations = (await call('GET', `${BASE}/organization-options`)).data as {
      organizationId: string;
      membershipType?: string;
    }[];
    expect(organizations.map((item) => item.organizationId).sort()).toEqual(['org-city', 'org-training']);
    expect(organizations.find((item) => item.organizationId === 'org-city')?.membershipType).toBe('PRIMARY');

    const templates = (
      await call('GET', `${BASE}/template-version-options`, undefined, { organizationId: 'org-city' })
    ).data as { items: { id: string }[]; total: number };
    expect(templates.total).toBeGreaterThanOrEqual(5);
    expect(templates.items.map((item) => item.id)).toContain('tv-rescue-v2');
    await expectCode(
      call('GET', `${BASE}/template-version-options`, undefined, { organizationId: 'org-water' }),
      20020,
    );

    const timePolicies = (
      await call('GET', `${BASE}/time-policy-options`, undefined, {
        organizationId: 'org-city',
        plannedFrom: startAt,
        plannedUntil: endAt,
      })
    ).data as { items: { versionId: string }[] };
    expect(timePolicies.items.map((item) => item.versionId)).toContain('tp-rescue-v1');
    const metricSets = (
      await call('GET', `${BASE}/metric-set-options`, undefined, { organizationId: 'org-city' })
    ).data as { items: { id: string }[] };
    expect(metricSets.items.map((item) => item.id)).toContain('ms-rescue');
    const contributionPolicies = (
      await call('GET', `${BASE}/contribution-policy-options`, undefined, {
        organizationId: 'org-city',
        plannedFrom: startAt,
        plannedUntil: endAt,
      })
    ).data as { items: { versionId: string }[] };
    expect(contributionPolicies.items.map((item) => item.versionId)).toContain('cp-training-v1');
  });
});

describe('更新、删除与克隆', () => {
  it('草稿可直改；已发布只放行展示字段；待审核与终态拒绝', async () => {
    await login('chenlan');
    const draft = (await call('PATCH', `${BASE}/act-07`, { title: '12 月水域救援演练（改）', capacity: 24 }))
      .data as Detail;
    expect(draft.activity).toMatchObject({
      title: '12 月水域救援演练（改）',
      capacity: 24,
      workflowRevision: 2,
    });

    const published = (await call('PATCH', `${BASE}/act-02`, { description: '补充：集合时间提前 15 分钟。' }))
      .data as Detail;
    expect(published.activity.description).toContain('提前 15 分钟');
    await expectCode(call('PATCH', `${BASE}/act-02`, { title: '改标题' }), 20037);
    await expectCode(call('PATCH', `${BASE}/act-08-uav`, { title: '审核中不能改' }), 20032);
    // 活动结束但尚未完结（仍是 published）：展示字段可直改；已完结 / 已取消一律拒改。
    expect(
      ((await call('PATCH', `${BASE}/act-04`, { description: '补充：下午实操改在 B 区。' })).data as Detail)
        .activity.description,
    ).toContain('B 区');
    await expectCode(call('PATCH', `${BASE}/act-10`, { description: '已取消' }), 20030);
    await expectCode(call('PATCH', `${BASE}/act-12`, { description: '已归档' }), 20030);
    await expectCode(
      call('PATCH', `${BASE}/act-07`, {
        startAt: '2026-12-30T10:00:00.000Z',
        endAt: '2026-12-30T09:00:00.000Z',
      }),
      20015,
    );
    await expectCode(call('PATCH', `${BASE}/act-07`, {}), 40000);
  });

  it('只允许删除没有任何记录的草稿', async () => {
    await login('chenlan');
    const deleted = (await call('DELETE', `${BASE}/act-07`)).data as Detail['activity'];
    expect(deleted).toMatchObject({
      id: 'act-07',
      statusCode: 'draft',
      coverImageUrl: null,
      galleryImageUrls: [],
    });
    await expectCode(call('GET', `${BASE}/act-07`), 20001);
    await expectCode(call('DELETE', `${BASE}/act-09`), 20030); // 有审核记录
    await expectCode(call('DELETE', `${BASE}/act-02`), 20037); // 已发布
    await expectCode(call('DELETE', `${BASE}/act-10`), 20030); // 已取消
  });

  it('克隆只复制配置，生成新草稿', async () => {
    await login('chenlan');
    const result = (
      await call('POST', `${BASE}/act-02/clone`, {
        title: '2027 深圳马拉松赛事保障',
        organizationId: 'org-city',
      })
    ).data as { activityId: string };
    const clone = getDb().activities.find((activity) => activity.id === result.activityId);
    expect(clone).toMatchObject({
      title: '2027 深圳马拉松赛事保障',
      organizationId: 'org-city',
      statusCode: 'draft',
      initiatorMemberId: 'm-01',
      ownerMemberId: null,
      publishReview: null,
      coverImageUrl: null,
    });
    expect(getDb().sessions.filter((session) => session.activityId === result.activityId)).toHaveLength(2);
    expect(getDb().positions.filter((position) => position.activityId === result.activityId)).toHaveLength(7);
    expect(getDb().registrationForms[result.activityId]?.fields).toHaveLength(6);
    expect(getDb().qualificationRules[result.activityId]?.[0].rules).toHaveLength(3);

    // 克隆件的发起人是操作者本人：必须对目标组织有发起资格。
    await expectCode(call('POST', `${BASE}/act-01/clone`, {}), 20020);
    await expectCode(call('POST', `${BASE}/act-02/clone`, {}), 20020);
  });

  it('克隆可改北京时间开始日期，保留原时刻并平移场次、岗位及打卡窗口', async () => {
    await login('chenlan');
    const source = getDb().activities.find((activity) => activity.id === 'act-02')!;
    const sourceSession = getDb().sessions.find((session) => session.id === 's-02a')!;
    sourceSession.preparationStartAt = shift(sourceSession.startAt, -120);
    const sourcePosition = getDb().positions.find((position) => position.id === 'pos-02a-member')!;
    sourcePosition.startAt = shift(sourceSession.startAt, 15);
    sourcePosition.endAt = shift(sourceSession.startAt, 185);
    const sourceStart = Date.parse(source.startAt);
    const sourceDay = Math.floor((sourceStart + 8 * 3600_000) / 86_400_000) * 86_400_000;
    const targetDay = sourceDay + 5 * 86_400_000;
    const newDate = new Date(targetDay).toISOString().slice(0, 10);
    const delta = 5 * 86_400_000;

    const result = (
      await call('POST', `${BASE}/act-02/clone`, {
        title: '改期赛事保障',
        organizationId: 'org-city',
        newDate,
        operationKey: 'op-clone-new-date',
      })
    ).data as { activityId: string };
    const clone = getDb().activities.find((activity) => activity.id === result.activityId)!;
    expect(Date.parse(clone.startAt)).toBe(sourceStart + delta);
    expect(Date.parse(clone.endAt)).toBe(Date.parse(source.endAt) + delta);
    expect(clone.registrationDeadline).toBeNull();
    expect(Date.parse(clone.startAt)).toBeGreaterThan(Date.now());
    const clonedSession = getDb().sessions.find(
      (session) => session.activityId === clone.id && session.code === 'S1',
    )!;
    expect(Date.parse(clonedSession.startAt)).toBe(Date.parse(sourceSession.startAt) + delta);
    expect(Date.parse(clonedSession.endAt)).toBe(Date.parse(sourceSession.endAt) + delta);
    expect(Date.parse(clonedSession.checkInOpenAt)).toBe(Date.parse(sourceSession.checkInOpenAt) + delta);
    expect(Date.parse(clonedSession.checkInCloseAt)).toBe(Date.parse(sourceSession.checkInCloseAt) + delta);
    expect(Date.parse(clonedSession.checkOutOpenAt)).toBe(Date.parse(sourceSession.checkOutOpenAt) + delta);
    expect(Date.parse(clonedSession.checkOutCloseAt)).toBe(Date.parse(sourceSession.checkOutCloseAt) + delta);
    expect(Date.parse(clonedSession.preparationStartAt!)).toBe(
      Date.parse(sourceSession.preparationStartAt) + delta,
    );
    const clonedPosition = getDb().positions.find(
      (position) => position.sessionId === clonedSession.id && position.code === 'member',
    )!;
    expect(Date.parse(clonedPosition.startAt!)).toBe(Date.parse(sourcePosition.startAt!) + delta);
    expect(Date.parse(clonedPosition.endAt!)).toBe(Date.parse(sourcePosition.endAt!) + delta);
    expect(Date.parse(source.startAt)).toBe(sourceStart);
    expect(source.registrationDeadline).not.toBeNull();

    for (const invalid of ['2096-02-30', '2024-02-29', '2020-01-01', '2096-1-3']) {
      await expectCode(
        call('POST', `${BASE}/act-02/clone`, { organizationId: 'org-city', newDate: invalid }),
        40000,
      );
    }
  });
});

describe('生命周期', () => {
  it('历史草稿允许查看，线下场次没坐标时不能送审', async () => {
    await login('chenlan');
    const session = getDb().sessions.find((row) => row.activityId === 'act-07')!;
    session.longitude = null;
    session.latitude = null;
    expect((await call('GET', `${BASE}/act-07`)).data).toMatchObject({ activity: { id: 'act-07' } });
    await expectCode(
      call('POST', `${BASE}/act-07/publish-reviews`, { operationKey: 'op-unmapped', confirmation: true }),
      20260,
    );
    expect(getDb().activities.find((row) => row.id === 'act-07')?.publishReview).toBeNull();
  });

  it.each([
    ['12:00:00.000', '04:00', 0],
    ['12:00:00.001', '04:00', 20123],
    ['16:59:59.999', null, 0],
    ['17:00:00.000', null, 20030],
    ['17:00:00.000', '09:00', 20030],
  ] as const)('初发送审以办理时刻判断，北京时间 %s，截止 UTC %s', async (time, deadline, code) => {
    await login('chenlan');
    const activity = getDb().activities.find((a) => a.id === 'act-07')!;
    Object.assign(activity, {
      startAt: '2030-01-03T01:00:00.000Z',
      endAt: '2030-01-03T09:00:00.000Z',
      registrationDeadline: deadline ? '2030-01-03T' + deadline + ':00.000Z' : null,
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2030-01-03T' + time + '+08:00'));
      const post = call('POST', BASE + '/act-07/publish-reviews', { confirmation: true, operationKey: 'review-boundary' });
      if (code) {
        await expectCode(post, code);
        expect(activity.publishReview).toBeNull();
      } else {
        expect((await post).data).toMatchObject({ status: 'pending', requestType: 'initial' });
      }
      expect(activity.statusCode).toBe('draft');
    } finally {
      vi.useRealTimers();
    }
  });

  it('提交初次发布审核：生成 pending、闭环状态同步、同键重放', async () => {
    await login('chenlan');
    const body = { operationKey: 'op-publish-0001', confirmation: true };
    const review = (await call('POST', `${BASE}/act-07/publish-reviews`, body)).data as {
      id: string;
      requestType: string;
      status: string;
      submittedByUserId: string;
    };
    expect(review).toMatchObject({ requestType: 'initial', status: 'pending', submittedByUserId: 'u-01' });
    const detail = (await call('GET', `${BASE}/act-07`)).data as Detail;
    expect(detail.closure).toMatchObject({ status: 'publish-review-pending', nextAction: '等待发布审核' });
    expect(detail.publishReview).toMatchObject({
      latestRequestId: review.id,
      status: 'pending',
      canDirectPublish: false,
    });

    expect((await call('POST', `${BASE}/act-07/publish-reviews`, body)).data).toMatchObject({
      id: review.id,
    });
    await expectCode(
      call('POST', `${BASE}/act-07/publish-reviews`, {
        operationKey: 'op-publish-0001',
        confirmation: false,
      }),
      40000,
    );
    await expectCode(
      call('POST', `${BASE}/act-07/publish-reviews`, { operationKey: 'op-publish-0002', confirmation: true }),
      20032,
    );
    await expectCode(
      call('POST', `${BASE}/act-07/publish-reviews`, {
        operationKey: 'op-publish-0001',
        confirmation: true,
        extra: 1,
      }),
      20143,
    );
    await expectCode(call('POST', `${BASE}/act-02/publish-reviews`, body), 20143); // 同键换活动
    await expectCode(
      call('POST', `${BASE}/act-02/publish-reviews`, { operationKey: 'op-publish-0004', confirmation: true }),
      20030,
    ); // 已发布
    await expectCode(
      call('POST', `${BASE}/act-08-uav/publish-reviews`, { operationKey: 'op-publish-0003', confirmation: true }),
      20032,
    );
  });

  it('只有发起人能提交或撤回；直接发布只是发起审核', async () => {
    await login('chenlan');
    await expectCode(call('POST', `${BASE}/act-01/direct-publish`), 30100); // 负责人但不是发起人
    await expectCode(call('POST', `${BASE}/act-08-uav/direct-publish`), 20032);

    const detail = (await call('POST', `${BASE}/act-07/direct-publish`)).data as Detail;
    expect(detail.activity.statusCode).toBe('draft');
    expect(detail.publishReview.status).toBe('pending');

    const withdrawn = (await call('POST', `${BASE}/act-07/withdraw-publish-review`)).data as {
      status: string;
    };
    expect(withdrawn.status).toBe('withdrawn');
    expect(((await call('GET', `${BASE}/act-07`)).data as Detail).closure).toMatchObject({
      status: 'draft',
      nextAction: '提交发布审核',
    });
    await expectCode(call('POST', `${BASE}/act-07/reviews/withdraw`), 20004);
  });

  it('变更审核拒绝过期活动版本，当前版本仍可提交', async () => {
    await login('chenlan');
    const detail = (await call('GET', `${BASE}/act-02`)).data as Detail;
    const revision = detail.activity.workflowRevision;
    const body = {
      operationKey: 'op-change-stale-version',
      confirmation: true,
      activityPatch: { title: '刷新后核对的活动名称' },
      sessions: { create: [], update: [], cancel: [] },
      positions: { create: [], update: [], cancel: [] },
    };
    await expectCode(
      call('POST', `${BASE}/act-02/change-reviews`, { ...body, expectedWorkflowRevision: revision + 1 }),
      20022,
    );
    const fresh = await call('POST', `${BASE}/act-02/change-reviews`, {
      ...body,
      expectedWorkflowRevision: revision,
    });
    expect(fresh.data).toMatchObject({ requestType: 'change', status: 'pending', baseRevision: revision });
  });

  it('变更审核：负责人提交提案，批准前不改活动', async () => {
    await login('chenlan');
    const body = {
      operationKey: 'op-change-0001',
      confirmation: true,
      activityPatch: { title: '2026 深圳马拉松赛事保障（改）' },
      sessions: { create: [], update: [], cancel: [] },
      positions: { create: [], update: [], cancel: [] },
    };
    const review = (await call('POST', `${BASE}/act-02/change-reviews`, body)).data as {
      requestType: string;
      status: string;
      requestVersion: number;
    };
    expect(review).toMatchObject({ requestType: 'change', status: 'pending', requestVersion: 1 });
    const detail = (await call('GET', `${BASE}/act-02`)).data as Detail;
    expect(detail.activity.title).toBe('2026 深圳马拉松赛事保障');
    expect(detail.publishReview).toMatchObject({ requestType: 'change', status: 'pending' });

    await expectCode(
      call('POST', `${BASE}/act-02/change-reviews`, { ...body, operationKey: 'op-change-0002' }),
      20032,
    );
    await expectCode(
      call('POST', `${BASE}/act-02/change-reviews`, {
        ...body,
        operationKey: 'op-change-0003',
        activityPatch: { organizationId: 'org-city' },
      }),
      20032,
    );
    await expectCode(
      call('POST', `${BASE}/act-07/change-reviews`, { ...body, operationKey: 'op-change-0004' }),
      20030,
    );
    await expectCode(
      call('POST', `${BASE}/act-14/change-reviews`, {
        ...body,
        operationKey: 'op-change-0005',
        activityPatch: { organizationId: 'org-training' },
      }),
      20022,
    );
    await expectCode(
      call('POST', `${BASE}/act-14/change-reviews`, {
        ...body,
        operationKey: 'op-change-0006',
        confirmation: false,
      }),
      40000,
    );

    const legacy = (
      await call('POST', `${BASE}/act-14/submit-change-review`, { activity: { description: '改说明' } })
    ).data as { requestType: string };
    expect(legacy.requestType).toBe('change');
  });

  it('取消：首场开始前、需强确认与原因；同键重放，换内容 20142', async () => {
    await login('chenlan');
    const body = { reason: '场地临时封闭', strongConfirmed: true, operationKey: 'op-cancel-0001' };
    const result = (await call('POST', `${BASE}/act-14/cancel`, body)).data as {
      statusCode: string;
      reason: string;
    };
    expect(result).toMatchObject({ statusCode: 'cancelled', reason: '场地临时封闭' });
    const detail = (await call('GET', `${BASE}/act-14`)).data as Detail;
    expect(detail.activity.statusCode).toBe('cancelled');
    expect(detail.closure).toMatchObject({ status: 'cancelled', nextAction: null });

    expect((await call('POST', `${BASE}/act-14/cancel`, body)).data).toMatchObject({
      statusCode: 'cancelled',
    });
    await expectCode(call('POST', `${BASE}/act-14/cancel`, { ...body, reason: '换个理由' }), 20142);
    await expectCode(
      call('POST', `${BASE}/act-03/cancel`, {
        ...body,
        operationKey: 'op-cancel-0002',
        strongConfirmed: false,
      }),
      40000,
    );
    await expectCode(
      call('POST', `${BASE}/act-03/cancel`, { ...body, operationKey: 'op-cancel-0002', reason: ' ' }),
      40000,
    );
    await expectCode(
      call('POST', `${BASE}/act-01/cancel`, { ...body, operationKey: 'op-cancel-0003' }),
      20030,
    ); // 已开始
    await expectCode(
      call('POST', `${BASE}/act-10/cancel`, { ...body, operationKey: 'op-cancel-0004' }),
      20030,
    ); // 已取消
  });

  it('协办人不能取消或终止活动', async () => {
    await login('linhai');
    await expectCode(
      call('POST', `${BASE}/act-02/cancel`, {
        reason: 'x',
        strongConfirmed: true,
        operationKey: 'op-cancel-0005',
      }),
      30100,
    );
    await expectCode(
      call('POST', `${BASE}/act-05/terminate`, { reason: 'x', operationKey: 'op-terminate-0009' }),
      30100,
    );
  });

  it('取消草稿会作废在途审核', async () => {
    await login('chenlan');
    await call('POST', `${BASE}/act-08-uav/cancel`, {
      reason: '计划调整',
      strongConfirmed: true,
      operationKey: 'op-cancel-0006',
    });
    const detail = (await call('GET', `${BASE}/act-08-uav`)).data as Detail;
    expect(detail.publishReview.status).toBe('cancelled');
    await expectCode(call('POST', `${BASE}/act-08-uav/withdraw-publish-review`), 20004);
  });

  it('终止：只限已开始且已发布的活动，未结束场次的签到码作废', async () => {
    await login('chenlan');
    const body = { reason: '雷雨天气提前结束', operationKey: 'op-terminate-0001' };
    const result = (await call('POST', `${BASE}/act-01/terminate`, body)).data as { statusCode: string };
    expect(result.statusCode).toBe('terminated');
    const detail = (await call('GET', `${BASE}/act-01`)).data as Detail;
    expect(detail.activity.statusCode).toBe('terminated');
    expect(detail.closure.status).toBe('published');
    const checkIns = getDb().qrCredentials.filter(
      (credential) => credential.activityId === 'act-01' && credential.actionCode === 'check_in',
    );
    expect(checkIns.every((credential) => credential.statusCode === 'revoked')).toBe(true);

    await expectCode(
      call('POST', `${BASE}/act-02/terminate`, { ...body, operationKey: 'op-terminate-0002' }),
      20030,
    ); // 尚未开始
    await expectCode(
      call('POST', `${BASE}/act-07/terminate`, { ...body, operationKey: 'op-terminate-0003' }),
      20030,
    ); // 草稿
  });

  it('归档与反归档：草稿要够陈旧，结算路径要关账且过等待期', async () => {
    await login('chenlan');
    await expectCode(call('POST', `${BASE}/act-07/archive`, { operationKey: 'op-archive-0001' }), 20155);
    await expectCode(call('POST', `${BASE}/act-10/archive`, { operationKey: 'op-archive-0002' }), 20030); // 已取消不可归档
    await expectCode(call('POST', `${BASE}/act-04/archive`, { operationKey: 'op-archive-0003' }), 20156); // 未关账

    seedClosure('act-06', new Date().toISOString());
    const notReady = (await call('GET', `${BASE}/act-06`)).data as AppManagedActivityDetailDto;
    expect(notReady.settledArchiveReadiness).toBe('waiting');
    await expectCode(call('POST', `${BASE}/act-06/archive`, { operationKey: 'op-archive-0004' }), 20157);

    const activity = getDb().activities.find((candidate) => candidate.id === 'act-07');
    if (activity) activity.updatedAt = shift(new Date().toISOString(), -40 * 24 * 60);
    const archived = (
      await call('POST', `${BASE}/act-07/archive`, { reason: '长期未处理', operationKey: 'op-archive-0005' })
    ).data as { statusCode: string; reasonCode: string; archivedFromStatusCode: string };
    expect(archived).toMatchObject({
      statusCode: 'archived',
      reasonCode: 'stale_draft',
      archivedFromStatusCode: 'draft',
    });
    expect(
      ((await call('GET', BASE, undefined, { statusCode: 'archived' })).data as ListPage).items.map(
        (item) => item.activityId,
      ),
    ).toContain('act-07');
    await expectCode(call('PATCH', `${BASE}/act-07`, { title: '归档后不能改' }), 20030);

    const restored = (await call('POST', `${BASE}/act-07/unarchive`, { operationKey: 'op-unarchive-0001' }))
      .data as { statusCode: string; reasonCode: null };
    expect(restored).toMatchObject({ statusCode: 'draft', reasonCode: null });
    expect(((await call('GET', `${BASE}/act-07`)).data as Detail).closure.status).toBe('draft');
    await expectCode(call('POST', `${BASE}/act-07/unarchive`, { operationKey: 'op-unarchive-0002' }), 20030);

    seedClosure('act-06', shift(new Date().toISOString(), -40 * 24 * 60));
    const ready = (await call('GET', `${BASE}/act-06`)).data as AppManagedActivityDetailDto;
    expect(ready.settledArchiveReadiness).toBe('ready');
    const settled = (await call('POST', `${BASE}/act-06/archive`, { operationKey: 'op-archive-0006' }))
      .data as { reasonCode: string };
    expect(settled.reasonCode).toBe('settled');
  });
});

describe('草稿交接与申请归属', () => {
  function ordinaryDraft(id: string) {
    const db = getDb();
    const draft = db.activities.find((item) => item.id === id)!;
    draft.ownerMemberId = null;
    db.collaborators = db.collaborators.filter((row) => row.activityId !== id);
    db.members.find((row) => row.id === 'm-02')!.organizationIds.push(draft.organizationId);
    return draft;
  }

  const read = async (id: string) => (await call('GET', `${BASE}/${id}`)).data as AppManagedActivityDetailDto;
  const transfer = (id: string) =>
    call('POST', `${BASE}/${id}/transfer-initiator`, { newInitiatorMemberId: 'm-02', reason: '交班' });
  const noRequest = { latestRequestId: null, requestType: null, status: null, reviewNote: null };

  it.each(['returned', 'withdrawn', 'cancelled'] as const)('初次申请 %s 只给提交账号，移交不改原记录', async (status) => {
    await login('chenlan');
    const draft = ordinaryDraft('act-09');
    draft.publishReview!.status = status;
    const original = { ...draft.publishReview! };
    expect((await read(draft.id)).publishReview).toMatchObject({
      latestRequestId: original.requestId, requestType: 'initial', status, reviewNote: original.reviewNote,
    });
    await transfer(draft.id);
    await expectCode(read(draft.id), 30100);
    await login('linhai');
    const received = await read(draft.id);
    expect(received.initiator?.id).toBe('m-02');
    expect(received.publishReview).toMatchObject(noRequest);
    expect(received.closure.nextAction).not.toContain('退回');
    const drafts = (await call('GET', BASE, undefined, { statusCode: 'draft' })).data as ListPage;
    expect(drafts.items.find((item) => item.activityId === draft.id)?.nextAction).toBe('提交发布审核');
    expect(draft.publishReview).toEqual(original);
  });

  it('新提交按当前登录账号留痕，在审不许移交，撤回后才可交接', async () => {
    await login('chenlan');
    const draft = ordinaryDraft('act-07');
    const submit = (operationKey: string) =>
      call('POST', `${BASE}/${draft.id}/publish-reviews`, { confirmation: true, operationKey });
    await submit('op-handover-original');
    const pendingId = draft.publishReview!.requestId;
    await expectCode(transfer(draft.id), 20032);
    await expectCode(call('GET', `${BASE}/${draft.id}/collaborator-options`), 30100);
    expect((await read(draft.id)).publishReview).toMatchObject({ latestRequestId: pendingId, status: 'pending' });
    const withdraw = () => call('POST', `${BASE}/${draft.id}/withdraw-publish-review`);
    await withdraw();
    expect((await read(draft.id)).publishReview).toMatchObject({ latestRequestId: pendingId, status: 'withdrawn' });
    await transfer(draft.id);
    await login('linhai');
    expect((await read(draft.id)).publishReview).toMatchObject(noRequest);
    expect(draft.publishReview).toMatchObject({ requestId: pendingId, status: 'withdrawn', submittedByUserId: 'u-01' });
    const original = { ...draft.publishReview! };
    const next = await submit('op-handover-own');
    expect(next.data).toMatchObject({ submittedByUserId: 'u-02', requestVersion: 2, status: 'pending' });
    await withdraw();
    const own = (await read(draft.id)).publishReview;
    expect(own.status).toBe('withdrawn');
    expect(own.latestRequestId).not.toBe(pendingId);
    expect(draft).toMatchObject({ previousPublishReviews: [original] });
    expect(JSON.stringify(await read(draft.id))).not.toContain(pendingId);
  });

  it('交接后用同一操作标识不能重放前任的申请回执', async () => {
    await login('chenlan');
    const draft = ordinaryDraft('act-07');
    const submit = () =>
      call('POST', `${BASE}/${draft.id}/publish-reviews`, { confirmation: true, operationKey: 'op-handover-replay' });
    const first = (await submit()).data;
    expect((await submit()).data).toEqual(first);
    await call('POST', `${BASE}/${draft.id}/withdraw-publish-review`);
    await transfer(draft.id);
    await login('linhai');
    await expectCode(submit(), 20143);
    expect((await read(draft.id)).publishReview).toMatchObject(noRequest);
    expect(draft.publishReview?.status).toBe('withdrawn');
  });

  function bindOriginalAccountToSuccessor() {
    const db = getDb();
    db.users.find((user) => user.id === 'u-02')!.memberId = null;
    db.users.find((user) => user.id === 'u-01')!.memberId = 'm-02';
  }

  it.each(['returned', 'withdrawn', 'cancelled'] as const)(
    '原账号改绑接手人时不展示前任的 %s 申请，原记录保留',
    async (status) => {
      await login('chenlan');
      const draft = ordinaryDraft('act-09');
      draft.publishReview!.status = status;
      const original = { ...draft.publishReview! };
      expect((await read(draft.id)).publishReview.latestRequestId).toBe(original.requestId);
      await transfer(draft.id);
      bindOriginalAccountToSuccessor();
      await login('chenlan');
      const current = await read(draft.id);
      expect(current.initiator?.id).toBe('m-02');
      expect(current.publishReview).toMatchObject(noRequest);
      expect(current.closure.nextAction).not.toContain('退回');
      expect(JSON.stringify(current)).not.toContain(original.requestId);
      expect(JSON.stringify(current)).not.toContain(original.reviewNote!);
      expect(draft.publishReview).toEqual(original);
    },
  );

  it('原账号改绑接手人不能重放旧操作，新的申请和历史分开', async () => {
    await login('chenlan');
    const draft = ordinaryDraft('act-07');
    const submit = (operationKey: string) =>
      call('POST', `${BASE}/${draft.id}/publish-reviews`, { confirmation: true, operationKey });
    const old = await submit('review-before-rebind');
    expect((await submit('review-before-rebind')).data).toEqual(old.data);
    await call('POST', `${BASE}/${draft.id}/withdraw-publish-review`);
    const original = { ...draft.publishReview! };
    await transfer(draft.id);
    bindOriginalAccountToSuccessor();
    await login('chenlan');
    await expectCode(submit('review-before-rebind'), 20143);
    expect((await read(draft.id)).publishReview).toMatchObject(noRequest);
    expect(draft.publishReview).toEqual(original);
    const fresh = await submit('review-after-rebind');
    expect((await submit('review-after-rebind')).data).toEqual(fresh.data);
    expect(fresh.data).toMatchObject({ requestVersion: 2, status: 'pending', initiatorMemberId: 'm-02' });
    const current = await read(draft.id);
    expect(current.publishReview.status).toBe('pending');
    expect(current.publishReview.latestRequestId).not.toBe(original.requestId);
    expect(current.publishReview.reviewNote).toBeNull();
    expect(draft.previousPublishReviews).toEqual([original]);
    expect(JSON.stringify([current, fresh])).not.toContain('submittedByMemberId');
  });

  it('旧记录缺少提交时的队员不能按账号倒推原申请', async () => {
    await login('chenlan');
    const draft = ordinaryDraft('act-09');
    delete draft.publishReview!.submittedByMemberId;
    const original = { ...draft.publishReview! };
    expect((await read(draft.id)).publishReview).toMatchObject(noRequest);
    expect(draft.publishReview).toEqual(original);
  });

  it('其他在任人员仍能管理正式活动，但不接收原发起人非直发的初次申请', async () => {
    const db = getDb();
    const activity = db.activities.find((row) => row.id === 'act-02')!;
    const review = db.activities.find((row) => row.id === 'act-09')!.publishReview!;
    activity.publishReview = { ...review, status: 'approved' };
    await login('linhai');
    const other = await read(activity.id);
    expect(other.activity.id).toBe(activity.id);
    expect(other.myResponsibility).toBeTruthy();
    expect(other.publishReview).toMatchObject(noRequest);
    await login('chenlan');
    expect((await read(activity.id)).publishReview).toMatchObject({
      latestRequestId: review.requestId, requestType: 'initial', status: 'approved',
    });
  });

  it('同一队员改绑其他账号后，不能撤回原提交账号的在审申请', async () => {
    await login('chenlan');
    const draft = ordinaryDraft('act-08-uav');
    const db = getDb();
    db.users.find((u) => u.id === 'u-01')!.memberId = null;
    db.users.find((u) => u.id === 'u-02')!.memberId = 'm-01';
    await login('linhai');
    const readOnly = await read(draft.id);
    expect(readOnly.publishReview).toMatchObject(noRequest);
    expect(readOnly.closure.status).toBe('publish-review-pending');
    await expectCode(call('POST', `${BASE}/${draft.id}/withdraw-publish-review`), 20004);
    expect(draft.publishReview?.status).toBe('pending');
  });

  it('旧记录没有提交账号时不借用当前发起人身份，仍保留原记录', async () => {
    await login('chenlan');
    const draft = ordinaryDraft('act-09');
    delete draft.publishReview!.submittedByUserId;
    const original = { ...draft.publishReview! };
    expect((await read(draft.id)).publishReview).toMatchObject(noRequest);
    expect(draft.publishReview).toEqual(original);
  });

  it('同一队员重新绑定的其他账号不能读原账号的退回意见', async () => {
    await login('chenlan');
    const draft = ordinaryDraft('act-09');
    const db = getDb();
    db.users.find((u) => u.id === 'u-01')!.memberId = null;
    db.users.find((u) => u.id === 'u-02')!.memberId = 'm-01';
    await login('linhai');
    expect((await read(draft.id)).publishReview).toMatchObject(noRequest);
  });

  it.each([['initial', 'approved'], ['change', 'returned']] as const)('正式活动保留直发或变更 %s %s 摘要', async (requestType, status) => {
    const db = getDb();
    const activity = db.activities.find((row) => row.id === 'act-02')!;
    const review = db.activities.find((row) => row.id === 'act-09')!.publishReview!;
    activity.publishReview = { ...review, requestType, status, directPublish: requestType === 'initial' };
    await login('linhai');
    expect((await read(activity.id)).publishReview).toMatchObject({ latestRequestId: review.requestId, requestType, status });
  });

  it('未发布草稿移交后，原负责人记录不再带来列表和直读权限', async () => {
    await login('chenlan');
    const db = getDb();
    const draft = db.activities.find((row) => row.id === 'act-09')!;
    db.members.find((m) => m.id === 'm-02')!.organizationIds.push(draft.organizationId);
    await transfer(draft.id);
    expect(draft.ownerMemberId).toBe('m-01');
    await expectCode(read(draft.id), 30100);
    const drafts = (await call('GET', BASE, undefined, { statusCode: 'draft' })).data as ListPage;
    expect(drafts.items.map((item) => item.activityId)).not.toContain(draft.id);
    expect((await read('act-01')).myResponsibility?.responsibilityType).toBe('owner');
  });

  it('未指定负责人的草稿只给本人列本组织有可用账号的其他正式队员', async () => {
    await login('chenlan');
    const draft = ordinaryDraft('act-09');
    const db = getDb();
    const options = async (q?: string) =>
      (await call('GET', `${BASE}/${draft.id}/collaborator-options`, undefined, { q })).data;
    expect(await options()).toMatchObject({
      items: [{ id: 'm-02', eligibilitySource: 'organization-member' }], total: 1,
    });
    expect(await options('空搜索')).toMatchObject({ items: [], total: 0 });
    const successor = db.members.find((m) => m.id === 'm-02')!;
    successor.gradeCode = 'volunteer';
    expect(await options()).toMatchObject({ total: 0 });
    successor.gradeCode = 'level-3';
    db.users.find((u) => u.id === 'u-02')!.status = 'DISABLED';
    expect(await options()).toMatchObject({ total: 0 });
    db.users.find((u) => u.id === 'u-02')!.status = 'ACTIVE';
    await login('linhai');
    await expectCode(options(), 30100);
  });
});

describe('责任关系', () => {
  it('查看负责人与协办；候选人是到场者或组织成员', async () => {
    await login('chenlan');
    const responsibilities = (await call('GET', `${BASE}/act-02/responsibilities`)).data as {
      initiator?: { id: string };
      owner?: { memberId: string };
      collaborators: { memberId: string; canManageRegistrations: boolean }[];
      legacyUnassigned: boolean;
    };
    expect(responsibilities.initiator?.id).toBe('m-01');
    expect(responsibilities.owner?.memberId).toBe('m-01');
    expect(responsibilities.collaborators.map((item) => item.memberId)).toEqual(['m-02']);
    expect(responsibilities.legacyUnassigned).toBe(false);

    const options = (await call('GET', `${BASE}/act-02/collaborator-options`, undefined, { pageSize: 100 }))
      .data as { items: { id: string; eligibilitySource: string }[]; total: number };
    const ids = options.items.map((item) => item.id);
    expect(ids).toContain('m-08'); // 保障队成员
    expect(ids).toContain('m-04'); // 到场者
    expect(ids).not.toContain('m-01');
    expect(ids).not.toContain('m-02');
    expect(options.items.find((item) => item.id === 'm-04')?.eligibilitySource).toBe('participant');
    expect(options.items.some((item) => item.eligibilitySource === 'organization-member')).toBe(true);
    const searched = (await call('GET', `${BASE}/act-02/collaborator-options`, undefined, { q: '何静' }))
      .data as { items: { id: string }[] };
    expect(searched.items.map((item) => item.id)).toEqual(['m-08']);
    await login('linhai');
    await expectCode(call('GET', `${BASE}/act-01/collaborator-options`), 30100); // 不是负责人：候选列表不可见
  });

  it('新增与结束协办', async () => {
    await login('chenlan');
    const added = (
      await call('POST', `${BASE}/act-02/collaborators`, {
        memberId: 'm-08',
        canManageRegistrations: true,
        canManageAttendance: true,
        reason: '协助审核',
      })
    ).data as { id: string; status: string; member: { id: string } };
    expect(added).toMatchObject({ status: 'active', member: { id: 'm-08' } });
    await expectCode(
      call('POST', `${BASE}/act-02/collaborators`, {
        memberId: 'm-08',
        canManageRegistrations: true,
        canManageAttendance: false,
      }),
      20034,
    );
    await expectCode(
      call('POST', `${BASE}/act-02/collaborators`, {
        memberId: 'm-09',
        canManageRegistrations: false,
        canManageAttendance: false,
      }),
      20035,
    );
    await expectCode(
      call('POST', `${BASE}/act-02/collaborators`, {
        memberId: 'm-03',
        canManageRegistrations: true,
        canManageAttendance: false,
      }),
      20035,
    ); // 既不到场也不属于保障队

    const ended = (await call('DELETE', `${BASE}/act-02/collaborators/${added.id}`)).data as {
      status: string;
      endedAt: string;
    };
    expect(ended.status).toBe('ended');
    expect(ended.endedAt).toBeTruthy();
    await expectCode(call('DELETE', `${BASE}/act-02/collaborators/${added.id}`), 20005);
  });

  it('协办人不能管理责任关系', async () => {
    await login('linhai');
    await expectCode(
      call('POST', `${BASE}/act-02/collaborators`, {
        memberId: 'm-08',
        canManageRegistrations: true,
        canManageAttendance: false,
      }),
      30100,
    );
    await expectCode(
      call('POST', `${BASE}/act-02/transfer-owner`, {
        newOwnerMemberId: 'm-08',
        reason: 'x',
        retainPreviousOwnerAsCollaborator: false,
      }),
      30100,
    );
    await expectCode(call('DELETE', `${BASE}/act-02/collaborators/col-02-01`), 30100);
    await expectCode(call('GET', `${BASE}/act-02/collaborator-options`), 30100);
  });

  it('移交负责人：原子切换，原负责人可留任协办', async () => {
    await login('chenlan');
    const retained = (
      await call('POST', `${BASE}/act-02/transfer-owner`, {
        newOwnerMemberId: 'm-08',
        reason: '休假期间由何静负责',
        retainPreviousOwnerAsCollaborator: true,
      })
    ).data as {
      owner?: { memberId: string };
      collaborators: { memberId: string; canManageRegistrations: boolean; canManageAttendance: boolean }[];
    };
    expect(retained.owner?.memberId).toBe('m-08');
    expect(retained.collaborators.map((item) => item.memberId).sort()).toEqual(['m-01', 'm-02']);
    const detail = (await call('GET', `${BASE}/act-02`)).data as Detail;
    expect(detail.owner?.id).toBe('m-08');
    expect(detail.myResponsibility).toMatchObject({
      responsibilityType: 'collaborator',
      canManageRegistrations: true,
      canManageAttendance: true,
    });

    // act-01 的发起人是郑宇：移交后陈岚既不是负责人也不是发起人，整条活动从她的列表消失。
    const handed = (
      await call('POST', `${BASE}/act-01/transfer-owner`, {
        newOwnerMemberId: 'm-08',
        reason: '交接',
        retainPreviousOwnerAsCollaborator: false,
      })
    ).data as { owner?: { memberId: string }; collaborators: { memberId: string }[] };
    expect(handed.owner?.memberId).toBe('m-08');
    expect(handed.collaborators.map((item) => item.memberId)).toEqual(['m-13']); // 原有协办保留，前负责人不留任
    const list = (await call('GET', BASE, undefined, { pageSize: 100 })).data as ListPage;
    expect(list.items.map((item) => item.activityId)).not.toContain('act-01');
    await expectCode(
      call('POST', `${BASE}/act-01/transfer-owner`, {
        newOwnerMemberId: 'm-08',
        reason: '重复',
        retainPreviousOwnerAsCollaborator: false,
      }),
      30100,
    );
    await expectCode(call('GET', `${BASE}/act-01`), 30100);
    await expectCode(
      call('POST', `${BASE}/act-04/transfer-owner`, {
        newOwnerMemberId: 'm-03',
        reason: '志愿者不能当负责人',
        retainPreviousOwnerAsCollaborator: false,
      }),
      20035,
    );
  });

  it('移交发起人：仅草稿、无在途审核、新发起人须有资格', async () => {
    await login('chenlan');
    await expectCode(
      call('POST', `${BASE}/act-02/transfer-initiator`, { newInitiatorMemberId: 'm-08', reason: 'x' }),
      20030,
    );
    await expectCode(
      call('POST', `${BASE}/act-08-uav/transfer-initiator`, { newInitiatorMemberId: 'm-08', reason: 'x' }),
      20032,
    );
    await expectCode(
      call('POST', `${BASE}/act-07/transfer-initiator`, { newInitiatorMemberId: 'm-08', reason: 'x' }),
      20020,
    ); // 不属于水域队
    await expectCode(
      call('POST', `${BASE}/act-07/transfer-initiator`, { newInitiatorMemberId: 'm-01', reason: 'x' }),
      20034,
    );

    const moved = (
      await call('POST', `${BASE}/act-07/transfer-initiator`, {
        newInitiatorMemberId: 'm-04',
        reason: '由水域队接手',
      })
    ).data as { initiator?: { id: string } };
    expect(moved.initiator?.id).toBe('m-04');
    await expectCode(call('PATCH', `${BASE}/act-07`, { title: '不再是发起人' }), 30100);
  });
});

describe('媒体与收尾工作台', () => {
  it('封面与相册只能清空；附件必须属于本活动', async () => {
    await login('chenlan');
    expect((await call('PUT', `${BASE}/act-02/cover`, { attachmentId: null })).data).toMatchObject({
      activity: { coverImageUrl: null },
    });
    expect((await call('PUT', `${BASE}/act-02/gallery`, { attachmentIds: [] })).data).toMatchObject({
      activity: { galleryImageUrls: [] },
    });
    await expectCode(call('PUT', `${BASE}/act-02/cover`, { attachmentId: 'att-01' }), 20001);
    await expectCode(call('PUT', `${BASE}/act-02/gallery`, { attachmentIds: ['att-01'] }), 20001);
    await expectCode(call('PUT', `${BASE}/act-02/cover`, {}), 40000);
  });

  it('收尾工作台：成果事实与提示；协办人不可见', async () => {
    await login('chenlan');
    delete getDb().outcomes['act-06'];
    const unconfigured = (await call('GET', `${BASE}/act-06/ending-workbench`)).data as {
      metricRequirementCode: string;
      notices: { code: string }[];
      currentConfirmed: null;
    };
    expect(unconfigured.metricRequirementCode).toBe('unconfigured');
    expect(unconfigured.notices.map((notice) => notice.code)).toContain('metric_selection_unconfigured');
    expect(unconfigured.currentConfirmed).toBeNull();

    const outcome: MockOutcomeState = {
      metricRequirementCode: 'required',
      metricSelectionRevision: 2,
      metricSetVersionId: 'ms-01',
      metricSetName: '活动参与指标集',
      selectable: false,
      revisions: [
        {
          outcomeRevisionId: 'out-06-01',
          activityId: 'act-06',
          revision: 1,
          metricSetVersionId: 'ms-01',
          metricSetDefinitionHash: 'h',
          statusCode: 'confirmed',
          kind: 'initial',
          priorRevisionId: null,
          createdAt: '2026-11-10T10:00:00.000Z',
          confirmedAt: '2026-11-10T12:00:00.000Z',
          values: [
            {
              valueRevisionId: 'v1',
              metricDefinitionId: 'md-count',
              value: 10,
              sourceCode: 'manual',
              evidenceAttachmentIds: [],
            },
          ],
        },
        {
          outcomeRevisionId: 'out-06-02',
          activityId: 'act-06',
          revision: 2,
          metricSetVersionId: 'ms-01',
          metricSetDefinitionHash: 'h',
          statusCode: 'draft',
          kind: 'correction',
          priorRevisionId: 'out-06-01',
          createdAt: '2026-11-12T10:00:00.000Z',
          confirmedAt: null,
          values: [],
        },
      ],
      confirmedRevisionId: 'out-06-01',
      candidates: [],
    };
    getDb().outcomes['act-06'] = outcome;
    const workbench = (await call('GET', `${BASE}/act-06/ending-workbench`)).data as {
      activityStatusCode: string;
      currentConfirmed: { id: string; valueCount: number };
      pendingDraft: { kind: string; baseConfirmedRevision: number };
      notices: { code: string; target: string }[];
    };
    expect(workbench.activityStatusCode).toBe('completed');
    expect(workbench.currentConfirmed).toMatchObject({ id: 'out-06-01', valueCount: 1 });
    expect(workbench.pendingDraft).toMatchObject({ kind: 'correction', baseConfirmedRevision: 1 });
    expect(workbench.notices).toEqual([{ code: 'correction_pending', target: 'outcome_history' }]);

    await login('linhai');
    await expectCode(call('GET', `${BASE}/act-06/ending-workbench`), 30100);
  });
});

it('专业创建资格范围错误不会留下空壳草稿，修正场次后同一次创建能成功', async () => {
  await login('chenlan');
  const before = () => {
    const { activities, sessions, positions, qualificationRules, opKeys } = getDb();
    return [
      activities.length,
      sessions.length,
      positions.length,
      Object.keys(qualificationRules).length,
      Object.keys(opKeys).length,
    ];
  };
  const body = professionalBody('op-professional-grade-invalid');
  const build = (sessionCode: string) => ({
    ...body,
    metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null },
    qualificationRuleSets: [
      {
        sessionCode,
        rules: [
          {
            ruleTypeCode: 'grade',
            enforcementCode: 'block',
            operator: 'in',
            codes: ['reserve', 'level-1'],
            sortOrder: 0,
          },
        ],
      },
    ],
  });
  const baseline = before();
  await expectCode(call('POST', `${BASE}/professional`, build('S2')), 40000);
  expect(before()).toEqual(baseline);
  const { activity } = (await call('POST', `${BASE}/professional`, build('S1'))).data as CreationResult;
  expect(getDb().qualificationRules[activity.activityId][0].rules[0].codes).toEqual(['level-1', 'reserve']);
  expect(getDb().outcomes[activity.activityId]).toMatchObject({
    metricRequirementCode: 'not_required',
    metricSetVersionId: null,
  });
});

it('快捷创建和编辑资格采用相同的等级顺序，原样保存不升版', async () => {
  await login('chenlan');
  const {
    organizationId,
    title,
    activityTypeCode,
    startAt,
    endAt,
    location,
    locationLongitude,
    locationLatitude,
  } = professionalBody('op-grade');
  const data = (
    await call('POST', BASE, {
      organizationId,
      title,
      activityTypeCode,
      startAt,
      endAt,
      location,
      locationLongitude,
      locationLatitude,
      allocationModeCode: 'first_come',
      gradeCodes: ['reserve', 'level-1'],
    })
  ).data as Detail;
  const activityId = data.activity.id;
  const current = () => getDb().qualificationRules[activityId][0];
  expect(current().version).toBe(1);
  expect(current().rules[0].codes).toEqual(['level-1', 'reserve']);
  const dbActivity = () => getDb().activities.find((a) => a.id === activityId)!;
  const originalVersion = dbActivity().updatedAt;
  await call('PUT', `${BASE}/${activityId}/qualification-rules`, {
    ruleSets: [
      {
        scope: { sessionId: null, positionId: null },
        rules: [
          {
            ruleTypeCode: 'grade',
            enforcementCode: 'block',
            operator: 'in',
            codes: ['level-1', 'reserve'],
            sortOrder: 0,
          },
        ],
      },
    ],
  });
  expect(current().version).toBe(1);
  expect(dbActivity().updatedAt).toBe(originalVersion);
  await call('PUT', `${BASE}/${activityId}/qualification-rules`, {
    ruleSets: [
      {
        scope: { sessionId: null, positionId: null },
        rules: [
          {
            ruleTypeCode: 'grade',
            enforcementCode: 'block',
            operator: 'in',
            codes: ['volunteer'],
            sortOrder: 0,
          },
        ],
      },
    ],
  });
  expect(current().version).toBe(2);
  const afterRules = dbActivity().updatedAt;
  expect(Date.parse(afterRules)).toBeGreaterThan(Date.parse(originalVersion));
  const patch = (changes: Record<string, unknown>) => call('PATCH', `${BASE}/${activityId}`, changes);
  await expectCode(patch({ expectedUpdatedAt: originalVersion, gradeCodes: [] }), 20255);
  expect(current().rules[0].codes).toEqual(['volunteer']);
  const staleScope = current().scope;
  const snapshot = [{ scope: staleScope, version: current().version }];
  await patch({
    expectedUpdatedAt: afterRules,
    gradeCodes: ['reserve'],
    registrationModeCode: 'open_apply',
    isPublicRegistration: false,
  });
  expect(dbActivity().isPublicRegistration).toBe(true);
  expect(current().rules[0].codes).toEqual(['reserve']);
  const updated = dbActivity().updatedAt;
  await expectCode(call('PUT', `${BASE}/${activityId}/qualification-rules`, {
    expectedVersions: snapshot,
    ruleSets: [{ scope: staleScope, rules: [{
      ruleTypeCode: 'grade', enforcementCode: 'block', operator: 'in',
      codes: ['volunteer'], sortOrder: 0, message: '修改限制提示',
    }] }],
  }), 20255);
  expect(dbActivity().updatedAt).toBe(updated);
  expect(current().rules[0].codes).toEqual(['reserve']);
  await expectCode(patch({ expectedUpdatedAt: afterRules, gradeCodes: [] }), 20255);
  expect(current().rules[0].codes).toEqual(['reserve']);
  const rulesUrl = `${BASE}/${activityId}/qualification-rules`;
  const last = current().version;
  const beforeClear = [{ scope: staleScope, version: last }];
  for (const invalid of [
    null, [[]], [null], [{scope: {}, version: last}], [{scope: staleScope, version: 1.5}],
    [{scope: {sessionId: null, positionId: 'position-x'}, version: last}],
  ]) {
    await expectCode(call('PUT', rulesUrl, { expectedVersions: invalid, ruleSets: [] }), 40000);
  }
  expect(current().version).toBe(last);
  await call('PUT', rulesUrl, { expectedVersions: beforeClear, ruleSets: [] });
  expect(current()).toBeUndefined();
  await patch({ expectedUpdatedAt: dbActivity().updatedAt, gradeCodes: ['reserve'] });
  expect(current().version).toBe(last + 1);
  await expectCode(call('PUT', rulesUrl, { expectedVersions: beforeClear, ruleSets: [] }), 20255);
  await expectCode(call('PUT', rulesUrl, { expectedVersions: [], ruleSets: [] }), 20255);
  expect(current().rules[0].codes).toEqual(['reserve']);
  await patch({ expectedUpdatedAt: dbActivity().updatedAt, isPublicRegistration: false });
  expect(dbActivity().isPublicRegistration).toBe(false);
});
