import { createElement, type ComponentType } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import { useSettings } from '@/api/settings';
import SettlementPage from '@/features/settlement/SettlementPage';
import TimeCorrectionsPage from '@/features/settlement/TimeCorrectionsPage';
import TimeSettlementPage from '@/features/settlement/TimeSettlementPage';
import { bj } from '@/lib/format';
import { dispatch, getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';
import { buildSegments } from '@/mock/domain/segments';
import { readSourceSet, requireTimeDraft } from '@/mock/handlers/time-settlement';
import type { MockPunchEvent } from '@/mock/types';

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

const base = '/api/app/v1/my/managed-activities';
const at = (day: number, hour: number, minute = 0) =>
  bj().add(day, 'day').hour(hour).minute(minute).second(0).millisecond(0).toDate().toISOString();

interface Workbench {
  run?: {
    statusCode: string;
    currentDraftVersion: number | null;
    currentSubmittedVersion: number | null;
    currentPostedVersion: number | null;
  };
  seal?: { id: string };
  draft?: { id: string; version: number };
  submitted?: { id: string; version: number };
  posted?: { id: string; version: number };
  closure?: { revision: number; settlementVersionId: string };
  gaps: { gapCode: string; count: number }[];
}

interface DraftItem {
  identityId: string;
  decisionCode: 'pending' | 'determined';
  resultCode: string | null;
  recognizedServiceHours: number | null;
  member: { id: string };
}

/** 现场补签退：把 act-04 两条未闭合的服务段闭合（演示库里由现场作业完成，这里直接补事件）。 */
function closeOpenSegments(): void {
  const db = getDb();
  const add = (memberId: string, sessionId: string, occurredAt: string, eventKey: string) => {
    const participation = db.participations.find(
      (candidate) =>
        candidate.activityId === 'act-04' &&
        candidate.sessionId === sessionId &&
        candidate.memberId === memberId,
    );
    if (!participation) throw new Error(`缺少参与身份 ${memberId}/${sessionId}`);
    const event: MockPunchEvent = {
      id: `pe-${eventKey}`,
      activityId: 'act-04',
      sessionId,
      participationIdentityId: participation.id,
      memberId,
      eventTypeCode: 'check_out',
      occurredAt,
      eventKey,
      sourceCode: 'staff',
      longitude: 114.05,
      latitude: 22.55,
      accuracy: 12,
      distanceMeters: 18,
      geoVerified: true,
      lowAccuracy: false,
      reason: '现场补签退',
      targetEventId: null,
    };
    db.punchEvents.push(event);
  };
  add('m-06', 's-04b', at(-2, 17, 30), 'test-m06-out');
  add('m-08', 's-04a', at(-2, 12, 5), 'test-m08-out');
}

/** 封场 → 生成草稿 → 认定全部未决项。 */
async function sealAndDraft(): Promise<{ draftVersion: number; sealId: string }> {
  await login('chenlan');
  const seal = (await call('POST', `${base}/act-04/evidence-seals`)).data as { sealId: string };
  const generated = (
    await call('POST', `${base}/act-04/settlement/generate`, { operationKey: 'op-generate-04' })
  ).data as {
    settlementVersion: number;
  };
  const items = (await call('GET', `${base}/act-04/settlement/items`, undefined, { pageSize: 200 })).data as {
    items: DraftItem[];
  };
  const db = getDb();
  for (const item of items.items.filter((candidate) => candidate.decisionCode === 'pending')) {
    const hasEvents = db.punchEvents.some((event) => event.participationIdentityId === item.identityId);
    await call('PATCH', `${base}/act-04/settlement/items/${item.identityId}`, {
      expectedDraftVersion: generated.settlementVersion,
      resultCode: hasEvents ? 'present' : 'absent',
      recognizedServiceHours: hasEvents ? 3.17 : 0,
      recognizedContributionPoints: hasEvents ? 0.5 : 0,
      reason: hasEvents ? '重复签到，按首次签到与末次签退认定' : '报名后未到场',
    });
  }
  return { draftVersion: generated.settlementVersion, sealId: seal.sealId };
}

interface SubmittedVersion {
  settlementVersionId: string;
  settlementVersion: number;
}

/** 一审（管理员）→ 终审（负责人）：演示账号只有一名审核人，这里把提交人换成没有账号的发起人。 */
async function reviewAndPost(versionId: string, sealId: string): Promise<{ postingBatchId: string }> {
  const state = getDb().settlement['act-04'];
  const version = state?.versions.find((candidate) => candidate.id === versionId);
  if (!version) throw new Error('缺少已提交版本');
  version.submittedByUserId = 'u-07';
  const detail = (await call('GET', `${base}/act-04/settlement/versions/${versionId}`)).data as {
    version: {
      evidenceRevision: number;
      populationRevision: number;
      workflowRevision: number;
      contentHash: string;
    };
  };
  const expectation = {
    evidenceSealId: sealId,
    evidenceRevision: detail.version.evidenceRevision,
    populationRevision: detail.version.populationRevision,
    workflowRevision: detail.version.workflowRevision,
    contentHash: detail.version.contentHash,
  };
  await login('admin');
  await call('POST', `/api/admin/v1/attendance-settlements/${versionId}/first-approve`, {
    operationKey: 'op-first-approve-04',
    ...expectation,
  });
  await login('chenlan');
  const final = (
    await call('POST', `/api/admin/v1/attendance-settlements/${versionId}/final-approve`, {
      operationKey: 'op-final-approve-04',
      ...expectation,
    })
  ).data as { postingBatchId: string };
  return { postingBatchId: final.postingBatchId };
}

/** act-04 从封场一路走到入账。 */
async function postAct04(): Promise<{ versionId: string; sealId: string; postingBatchId: string }> {
  closeOpenSegments();
  const { draftVersion, sealId } = await sealAndDraft();
  const submitted = (
    await call('POST', `${base}/act-04/settlement/submit`, {
      operationKey: 'op-submit-04',
      expectedDraftVersion: draftVersion,
      evidenceSealId: sealId,
      confirmation: true,
    })
  ).data as SubmittedVersion;
  const { postingBatchId } = await reviewAndPost(submitted.settlementVersionId, sealId);
  return { versionId: submitted.settlementVersionId, sealId, postingBatchId };
}

/**
 * 按接口拼一份时长更正变更集：根分录铺满全部条目，未改动的填当前有效金额
 * （基础版本已有更正账本时取最新补记值），哈希取更正账本或根清单的内容哈希。
 */
async function timeChangeSet(
  activityId: string,
  baseVersionId: string,
  timeRevisionId: string,
  adjust: (entryId: string, seconds: number) => number | null,
) {
  const ledger = (
    await call('GET', `${base}/${activityId}/time-settlement/revisions/${timeRevisionId}/ledger`, undefined, {
      pageSize: 200,
    })
  ).data as {
    contentHash: string;
    resultPage: { items: { id: string; recognizedSeconds: number }[] };
  };
  const roots = ledger.resultPage.items;
  let baseHash = ledger.contentHash;
  const effective = new Map(roots.map((entry) => [entry.id, entry.recognizedSeconds]));
  try {
    const report = (
      await call(
        'GET',
        `${base}/${activityId}/time-settlement/versions/${baseVersionId}/correction-ledger`,
        undefined,
        { pageSize: 200 },
      )
    ).data as {
      contentHash: string;
      resultPage: { items: { rootEntryId: string; entryTypeCode: string; secondsDelta: number }[] };
    };
    baseHash = report.contentHash;
    for (const entry of report.resultPage.items) {
      if (entry.entryTypeCode === 'credit') effective.set(entry.rootEntryId, entry.secondsDelta);
    }
  } catch {
    // 基础版本还没有更正账本：沿用根清单的内容哈希。
  }
  return {
    schemaVersion: 2,
    results: [],
    segments: [],
    timeCorrection: {
      baseSettlementVersionId: baseVersionId,
      baseTimeLedgerHash: baseHash,
      reason: '现场记录与签退时间不一致',
      items: roots.map((entry) => {
        const current = effective.get(entry.id) ?? entry.recognizedSeconds;
        return { rootEntryId: entry.id, recognizedSeconds: adjust(entry.id, current) ?? current };
      }),
    },
  };
}

/** 在路由里渲染一个页面（不带 JSX，本文件是 .ts）。 */
function renderPage(Page: ComponentType, segment: string, activityId: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        MemoryRouter,
        { initialEntries: [`/manage/activities/${activityId}/${segment}`] },
        createElement(
          Routes,
          null,
          createElement(Route, {
            path: `/manage/activities/:activityId/${segment}`,
            element: createElement(Page),
          }),
        ),
      ),
    ),
  );
}

beforeEach(() => {
  resetDb();
});

describe('结算种子', () => {
  it('act-05 已过一审等待终审；act-06 已入账并关账', async () => {
    await login('chenlan');
    const act05 = (await call('GET', `${base}/act-05/settlement`)).data as Workbench;
    expect(act05.run?.statusCode).toBe('pending_final_review');
    expect(act05.draft?.version).toBe(1);
    expect(act05.submitted?.version).toBe(2);
    expect(act05.closure).toBeUndefined();

    const act06 = (await call('GET', `${base}/act-06/settlement`)).data as Workbench;
    expect(act06.run?.statusCode).toBe('correction_open');
    expect(act06.posted?.version).toBe(3);
    expect(act06.closure?.settlementVersionId).toBe('sv-06-3');
  });

  it('act-06 的账本、时长证明与更正账本自洽', async () => {
    const db = getDb();
    const identityOf = (memberId: string) =>
      db.participations.find(
        (participation) => participation.activityId === 'act-06' && participation.memberId === memberId,
      )?.id ?? '';
    const proofSeconds = (memberId: string) =>
      db.timeProof
        .filter((item) => item.participationIdentityId === identityOf(memberId))
        .reduce((total, item) => total + item.recognizedSeconds, 0);
    // m-05：根分录 36000 + 冲销 −36000 + 补记 32400。
    expect(proofSeconds('m-05')).toBe(32400);
    expect(proofSeconds('m-13')).toBe(36480);
    expect(db.timeProof.every((item) => item.sourceMode === 'classified_time_ledger')).toBe(true);
    expect(
      db.ledger.some((entry) => entry.activityId === 'act-06' && entry.entryTypeCode === 'service_reversal'),
    ).toBe(true);

    await login('chenlan');
    const report = (await call('GET', `${base}/act-06/time-settlement/versions/sv-06-3/correction-ledger`))
      .data as {
      netSecondsDelta: string;
      reversalSecondsTotal: string;
      replacementSecondsTotal: string;
      resultPage: { total: number };
    };
    expect(report.netSecondsDelta).toBe('-3600');
    expect(report.reversalSecondsTotal).toBe('-360420');
    expect(report.replacementSecondsTotal).toBe('356820');
    expect(report.resultPage.total).toBe(10 * 4 * 2); // 10 人次，每人四类，冲销和补记各一条。
    const postedChanges = db.timeSettlement['act-06']?.correctionLedgers['sv-06-3']?.entries;
    expect(postedChanges?.map((entry) => entry.secondsDelta)).toEqual([-36000, 32400]);
  });
});

describe('考勤整理与批量认定', () => {
  it('提前终止后以真实签退截止时间整理，宽限期不能用作纸质表新到场时间', async () => {
    const activity = getDb().activities.find((a) => a.id === 'act-01')!;
    const sessions = getDb().sessions.filter(s => s.activityId === activity.id && !s.deletedAt);
    const now = Date.now();
    const time = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
    activity.startAt = time(-60);
    activity.endAt = time(120);
    for (const s of sessions) {
      s.startAt = time(-60);
      s.endAt = s.checkOutCloseAt = time(120);
    }
    await login('chenlan');
    const anchor = `${base}/act-01`;
    const path = `${anchor}/sessions/s-01a`;
    vi.useFakeTimers({toFake:['Date']});
    try {
      vi.setSystemTime(now);
      await call('POST', `${anchor}/terminate`, {reason: '大雨', operationKey: 'stop-early-31'});
      const roster = async () => (await call('GET',`${path}/attendance-roster`)).data as {
        items:{participationIdentityId:string; state:string}[];
        canPostEndCheckout:boolean;checkOutDeadline:string;paperCheckInDeadline:string;
      };
      vi.setSystemTime(Date.parse(time(30)));
      expect((await roster()).canPostEndCheckout).toBe(false);
      await expectCode(call('POST', `${anchor}/evidence-seals`), 20040);
      vi.setSystemTime(Date.parse(time(31)));
      const current = await roster();
      expect(current).toMatchObject({canPostEndCheckout:true, checkOutDeadline:time(30),paperCheckInDeadline:time(0)});
      const unclosed = current.items.find(row => row.state === 'present')!;
      expect(unclosed).toBeTruthy();
      await expectCode(call('POST', `${anchor}/onsite/sessions/s-01a/proxy-punch`, {
        participationIdentityId: unclosed.participationIdentityId, actionCode:'check_out',
        eventKey:'no-live-after-cutoff', reason:'已超过提前终止后的截止时间',
      }), 22089);
      expect(getDb().punchEvents.some(e => e.eventKey === 'no-live-after-cutoff')).toBe(false);
      const onsite = (await call('GET',`${anchor}/onsite/sessions`)).data as {items: {sessionId:string}[]};
      expect(onsite.items.find(s=>s.sessionId === 's-01a')).toMatchObject({terminationCheckOutDeadline:time(30),activityStatusCode:'terminated'});
      const candidate = current.items.find(p=>p.state==='not_checked_in')!;
      expect(candidate).toBeTruthy();
      await expect(call('POST',`${path}/manual-attendance`,{
        operationKey:'late-paper',mode:'paper',confirmed:true,reason:'纸质签到表',
        items:[{participationIdentityId:candidate.participationIdentityId, checkInAt:time(2),checkOutAt:time(20)}],
      })).rejects.toBeTruthy();
      await expectCode(call('POST', `${anchor}/evidence-seals`), 20041);
    } finally {
      vi.useRealTimers();
    }
  });


  it('旧签到已作废但仍有签退时，拒绝把纸质表的新到场配给旧签退', async () => {
    await login('chenlan');
    const db = getDb();
    const pair = buildSegments(db, 'act-04', 's-04a').find(s => s.status === 'closed_valid')!;
    const old = db.punchEvents.find(e => e.id === pair.checkInEventId)!;
    db.punchEvents.push({ ...old, id:'retire-original', eventKey:'retire-check-in', targetEventId:old.id,
      eventTypeCode:'void', reason:'作废原签到' });
    const count = db.punchEvents.length;
    await expect(call('POST', `${base}/act-04/sessions/s-04a/manual-attendance`, {
      operationKey:'paper-orphan',mode:'paper',reason:'留有未处理的签退',confirmed:true,
      items:[{participationIdentityId:old.participationIdentityId,checkInAt:at(-2,9,30),checkOutAt:at(-2,12,25)}],
    })).rejects.toBeTruthy();
    expect(db.punchEvents).toHaveLength(count);
  });

  it('已更正签到转手工后只追加签退，依据和实际时长来自更正后的签到', async () => {
    await login('chenlan');
    const db = getDb();
    const open = buildSegments(db, 'act-04', 's-04b').find(s => s.status === 'open')!;
    const old = db.punchEvents.find(e => e.id === open.checkInEventId)!;
    const start = at(-2,16,30);
    db.punchEvents.push({ ...old, id:'updated-arrival',eventKey:'changed-open',eventTypeCode:'replace',
      targetEventId:old.id,occurredAt:start,reason:'已核对真实到达时间' });
    const path = `${base}/act-04/sessions/s-04b`;
    const read = async () => (await call('GET', `${path}/attendance-roster`,undefined,{pageSize:200})).data as {
      items: {participationIdentityId:string;state:string;openCheckInAt:string;openCheckInEventId:string}[]
    };
    const id=old.participationIdentityId;
    expect((await read()).items.find(i=>i.participationIdentityId===id)).toMatchObject({
      openCheckInAt:start, openCheckInEventId:'updated-arrival',
    });
    const count=db.punchEvents.length;
    await call('POST', `${path}/manual-attendance`, { operationKey:'short-amended',mode:'short',confirmed:true,
      reason:'由考勤负责人确认',items:[{participationIdentityId:id,sourceCheckInEventId:'updated-arrival',checkInAt:start,
        checkOutAt:at(-2,16,45)}] });
    expect(db.punchEvents).toHaveLength(count+1);
    const departure = db.punchEvents.at(-1)!;
    await expect(call('POST', `${base}/act-04/onsite/punch-events/${departure.id}/replace`, {
      operationKey:'refuse-short-overwrite', reason:'不应覆盖核定离场',
    })).rejects.toThrow(/不能直接替换/);
    expect(db.punchEvents).toHaveLength(count+1);
    expect((await read()).items.find(i=>i.participationIdentityId===id)).toMatchObject({state:'checked_out',manualAttendance:'short'});
    expect(buildSegments(db,'act-04','s-04b').filter(s=>s.participationIdentityId===id))
      .toEqual([expect.objectContaining({checkInEventId:'updated-arrival',durationSeconds:900})]);
  });
  it.each(['seed', 'proxy'])('%s 短时另行确认，原始签到保留。纸质表先校验整批再记录，封场后两人都等负责人认定',async(source)=>{
    await login('chenlan');
    const activity=`${base}/act-04`;
    const session=`${activity}/sessions/s-04b`;
    const manual=(mode:string,items:unknown[],confirmed=true)=>call('POST',`${session}/manual-attendance`,{
      operationKey:'test-'+mode,mode,items,confirmed,reason:'到离记录已核实',
    });
    if (source === 'proxy') {
      // A new proxy punch can sort before the replacement at the same instant.
      const db = getDb();
      const row = db.participations.find(p=>p.sessionId==='s-04b' && p.memberId==='m-06')!;
      const prior = db.punchEvents.find(p=>p.participationIdentityId === row.id && p.eventTypeCode==='check_in')!;
      db.punchEvents.splice(db.punchEvents.indexOf(prior), 1, {
        ...prior, id:'000-proxy',eventKey:'proxy-late-start',sourceCode:'proxy',reason:'负责人现场代签',
      });
    }
    const before=getDb().punchEvents.length;
    const {items}=(await call('GET',`${session}/attendance-roster`,undefined,{pageSize:200})).data as {
      items:{participationIdentityId:string;state:string;openCheckInEventId:string;openCheckInAt:string}[] };
    const target=items.find(p=>p.state==='present')!;
    const paper=items.find(p=>p.state==='not_checked_in')!;
    const short={participationIdentityId:target.participationIdentityId,checkInAt:target.openCheckInAt,
      sourceCheckInEventId:target.openCheckInEventId,checkOutAt:new Date(Date.parse(target.openCheckInAt)+900000).toISOString()};
    const row={participationIdentityId:paper.participationIdentityId,checkInAt:at(-2,14,30),checkOutAt:at(-2,16,0)};
    await expect(manual('short',[short],false)).rejects.toBeTruthy();
    await expect(manual('paper',[row,row])).rejects.toBeTruthy();
    expect(getDb().punchEvents).toHaveLength(before);
    const receipt=await manual('paper',[row]);
    expect((await manual('paper',[row])).data).toEqual(receipt.data);
    await manual('short',[short]);
    expect(getDb().punchEvents).toHaveLength(before+5);
    expect(getDb().punchEvents.find(p=>p.id===target.openCheckInEventId)?.eventTypeCode).toBe('check_in');
    expect(getDb().punchEvents.filter(p=>p.targetEventId===target.openCheckInEventId&&p.eventTypeCode==='void')).toHaveLength(1);
    const other=`${activity}/sessions/s-04a`;
    const unclosed=(await call('GET',`${other}/attendance-roster`,undefined,{pageSize:200})).data as {items:typeof items};
    const unfinished=unclosed.items.filter(row=>row.state==='present').map(({participationIdentityId})=>({participationIdentityId}));
    expect(unfinished).toHaveLength(1);
    const complete = (items: typeof unfinished) => call('POST',`${other}/post-end-checkouts`,
      {operationKey:'other-session-seal',items,reason:'确认另一场次离场'});
    // 两场时间重合时仍要拒绝覆盖下午的出勤。正常时间下，忘记签退只补到本场截止。
    const morning = getDb().sessions.find(s => s.id === 's-04a')!;
    morning.endAt = at(-2,17,30);
    const priorCount = getDb().punchEvents.length;
    await expect(complete(unfinished)).rejects.toMatchObject({
      status: 409, code: 20224,
      message: '整批未保存。第1项：这段时间与该队员在本活动的其他到场记录重叠，请核对实际到离时间。',
    });
    expect(getDb().punchEvents).toHaveLength(priorCount);
    morning.endAt = at(-2,12,0);
    await expect(complete(unfinished.map(row => ({...row,checkOutAt:at(-2,17,30)})))).rejects.toBeTruthy();
    expect((await complete(unfinished)).data).toMatchObject({ items: [{ occurredAt: morning.endAt }] });
    await call('POST',`${activity}/evidence-seals`);
    const checkout=(receipt.data as {items:{eventId:string}[]}).items[0].eventId;
    await expect(call('POST',`${activity}/onsite/punch-events/${checkout}/void`, {
      operationKey:'void-after-seal',reason:'不应解封',
    })).rejects.toBeTruthy();
    expect(getDb().punchEvents.some(event=>event.targetEventId===checkout)).toBe(false);
    await call('POST',`${activity}/settlement/generate`,{operationKey:'paper-and-short'});
    const db = getDb();
    const act = db.activities.find(a => a.id === 'act-04')!;
    const sources = readSourceSet(db, act, requireTimeDraft(db, act)).segments;
    expect(sources.some(s => s.checkInEventId === target.openCheckInEventId)).toBe(false);
    expect(sources.filter(s => s.participationIdentityId === target.participationIdentityId))
      .toEqual([expect.objectContaining({ durationSeconds: 900, status: 'closed_valid' })]);
    const result=(await call('GET',`${activity}/settlement/items`,undefined,{pageSize:200})).data as {items:DraftItem[]};
    for (const [id,limit] of [[target.participationIdentityId,0.25],[paper.participationIdentityId,1.5]] as const){
       expect(result.items.find(r=>r.identityId===id)).toMatchObject({decisionCode:'pending',evidenceHoursLimit:limit,recognizedServiceHours:null,recognizedContributionPoints:null});
    }
  });

  it('从名单补签退，重复人员整批拒绝，原样重试只保存一次', async () => {
    await login('chenlan');
    const activity = `${base}/act-04`;
    const session = `${activity}/sessions/s-04b`;
    const list = async () => (await call('GET', `${session}/attendance-roster`)).data as {
      canPostEndCheckout: boolean;
      items: { participationIdentityId: string; state: string; openCheckInAt: string | null }[];
    };
    const first = await list();
    expect(first.canPostEndCheckout).toBe(true);
    const target = first.items.find(item => item.state === 'present')!;
    expect(target.openCheckInAt).toBeTruthy();
    const complete = (id: string, items: unknown[]) =>
      call('POST', `${session}/post-end-checkouts`, { operationKey: id, reason: '纸质表核对', items });
    const existing = getDb().punchEvents.length;
    const item = { participationIdentityId: target.participationIdentityId, checkOutAt: at(-2, 17, 30) };
    await expect(complete('reject', [item, item])).rejects.toBeTruthy();
    expect(getDb().punchEvents).toHaveLength(existing);
    await expect(complete('changed', [{...item, sourceCheckInEventId:'superseded-check-in'}])).rejects.toBeTruthy();
    expect(getDb().punchEvents).toHaveLength(existing);
    const result = await complete('commit', [item]);
    expect((await complete('commit', [item])).data).toEqual(result.data);
    expect(getDb().punchEvents).toHaveLength(existing + 1);
    expect((await list()).items.find(row => row.participationIdentityId === item.participationIdentityId)?.state)
      .toBe('checked_out');
  });

  it('重复签到的异常行仍然按闭合段限制批量认定时长', async () => {
    await login('chenlan');
    closeOpenSegments();
    const prefix = `${base}/act-04`;
    await call('POST', `${prefix}/evidence-seals`);
    const { settlementVersion } = (await call('POST', `${prefix}/settlement/generate`, {
      operationKey: 'limit-04',
    })).data as { settlementVersion: number };
    const path = `${prefix}/settlement/items`;
    const list = async () => (await call('GET', path, undefined, { pageSize: 200 })).data as {
      items: Array<DraftItem & { evidenceHoursLimit: number | null }>;
    };
    const original = await list();
    const row = original.items.find(r => r.decisionCode === 'pending' && r.evidenceHoursLimit !== null)!;
    expect(row.evidenceHoursLimit).toBe(3.17);
    const update = (hours: number) => call('PATCH', path, {
      expectedDraftVersion: settlementVersion,
      reason: '重复签到，按实际到离时间核对',
      items: [{ identityId: row.identityId, resultCode: 'present', recognizedServiceHours: hours, recognizedContributionPoints: 1 }],
    });
    await expectCode(update(3.18), 22071);
    expect(await list()).toEqual(original);
    await update(3.17);
    expect((await list()).items.find(r => r.identityId === row.identityId)?.recognizedServiceHours).toBe(3.17);
  });

  it('未决行成批保存，第二行非法时不残留第一行；证据变动后不得继续编辑旧稿', async () => {
    await login('chenlan');
    closeOpenSegments();
    const activity = `${base}/act-04`;
    await call('POST', `${activity}/evidence-seals`);
    const settlement = `${activity}/settlement`;
    const draft = (await call('POST', `${settlement}/generate`, { operationKey: 'ready-04' })).data as { settlementVersion: number };
    const list = async () => (await call('GET', `${settlement}/items`, undefined, { pageSize: 200 })).data as { items: DraftItem[] };
    const original = await list();
    const rows = original.items.filter(row => row.decisionCode === 'pending').slice(0, 2);
    expect(rows).toHaveLength(2);
    const items = rows.map(({identityId}) => {
      const hasEvents = getDb().punchEvents.some(event => event.participationIdentityId === identityId);
      return { identityId, resultCode: hasEvents ? 'present' : 'absent', recognizedServiceHours: hasEvents ? 3.17 : 0,
        recognizedContributionPoints: hasEvents ? 0.5 : 0 };
    });
    const update = () => call('PATCH', `${settlement}/items`, {
      expectedDraftVersion: draft.settlementVersion, reason: '确认未到', items,
    });
    const points = items[1].recognizedContributionPoints;
    items[1].recognizedContributionPoints = 1000;
    await expect(update()).rejects.toBeTruthy();
    expect(await list()).toEqual(original);
    items[1].recognizedContributionPoints = points;
    await update();
    expect((await list()).items).toEqual(expect.arrayContaining(items.map(item =>
      expect.objectContaining({ ...item, decisionCode: 'determined' }))));
    getDb().activities.find(activity => activity.id === 'act-04')!.workflowRevision++;
    expect((await call('GET', settlement)).data).toMatchObject({ canEditDraftItems: false });
    await expectCode(update(), 20049);
  });
});

describe('非法状态转移', () => {
  it('待终审的活动不能再提交、生成草稿或编辑草稿项', async () => {
    await login('chenlan');
    await expectCode(
      call('POST', `${base}/act-05/settlement/submit`, {
        operationKey: 'op-bad-submit',
        expectedDraftVersion: 1,
        evidenceSealId: 'seal-05-1',
        confirmation: true,
      }),
      20052,
    );
    await expectCode(
      call('POST', `${base}/act-05/settlement/generate`, { operationKey: 'op-bad-generate' }),
      20051,
    );
    await expectCode(
      call('PATCH', `${base}/act-05/settlement/items/pi-r-05-001-s-05a`, {
        expectedDraftVersion: 1,
        resultCode: 'present',
        recognizedServiceHours: 1,
        recognizedContributionPoints: 0.5,
        reason: '测试',
      }),
      20128,
    );
    await expectCode(
      call('POST', `${base}/act-05/settlement/close`, {
        operationKey: 'op-bad-close',
        expectedSettlementVersionId: 'sv-05-2',
        expectedPostingBatchId: 'pb-none',
      }),
      20117,
    );
  });

  it('改期封场跟随活动结束，提前终止仍保留场次截止', async () => {
    await login('chenlan');
    const activity = getDb().activities.find((a) => a.id === 'act-04')!;
    const sessions = getDb().sessions.filter((s) => s.activityId === activity.id && !s.deletedAt);
    expect(sessions.length).toBeGreaterThan(0);
    const seal = () => call('POST', `${base}/act-04/evidence-seals`);
    activity.endAt = at(1, 12);
    for (const session of sessions) session.checkOutCloseAt = at(-1, 12);
    await expect(seal()).rejects.toMatchObject({
      code: 20040,
      message: '尚未到封场时间。请等活动结束，提前终止的场次请等到签退截止后再试。',
    });
    activity.endAt = at(-1, 12);
    for (const session of sessions) session.checkOutCloseAt = at(1, 12);
    // 活动已结束，正确进入下一道检查，仍应拒绝未闭合的服务段。
    await expectCode(seal(), 20041);
    activity.statusCode = 'terminated';
    await expectCode(seal(), 20040);
  });

  it('只提前终止了下午场，上午场仍需等活动结束才可以封场', async () => {
    await login('chenlan');
    const db = getDb();
    const act = db.activities.find(a => a.id === 'act-04')!;
    act.statusCode = 'terminated';
    act.endAt = at(1,12);
    const sessions = db.sessions.filter(s => s.activityId === act.id && !s.deletedAt);
    expect(sessions.length).toBeGreaterThan(1);
    for(const s of sessions) s.checkOutCloseAt = at(-1,12);
    sessions[1].terminationCheckOutDeadline = at(-1,14);
    await expectCode(call('POST', `${base}/act-04/evidence-seals`), 20040);
  });

  it('有未闭合服务段时不能封场', async () => {
    await login('chenlan');
    await expectCode(call('POST', `${base}/act-04/evidence-seals`), 20041);
  });

  it('提交人不可终审；一审人不可再终审', async () => {
    await login('chenlan');
    await expectCode(
      call('POST', '/api/admin/v1/attendance-settlements/sv-05-2/final-approve', {
        operationKey: 'op-self-final',
        evidenceSealId: 'seal-05-1',
        evidenceRevision: 1,
        populationRevision: 1,
        workflowRevision: 1,
        contentHash: 'x',
      }),
      20063,
    );
    await login('linhai');
    await expectCode(
      call('POST', '/api/admin/v1/attendance-settlements/sv-05-2/final-approve', {
        operationKey: 'op-same-reviewer',
        evidenceSealId: 'seal-05-1',
        evidenceRevision: 1,
        populationRevision: 1,
        workflowRevision: 1,
        contentHash: 'x',
      }),
      20064,
    );
  });

  it('更正：非待审不可审核、未通过不可准备、未准备不可生效、不可自审', async () => {
    await login('chenlan');
    await expectCode(
      call('POST', `${base}/act-06/time-corrections/tc-06-001/review`, {
        actionCode: 'approve',
        expectedRequestVersion: 1,
      }),
      20103,
    );
    await expectCode(
      call('POST', `${base}/act-06/time-corrections/tc-06-002/prepare`, {
        expectedBaseSettlementVersionId: 'sv-06-3',
        operationKey: 'op-bad-prepare',
      }),
      20106,
    );
    await expectCode(
      call('POST', `${base}/act-06/time-corrections/tc-06-002/commit`, {
        expectedBaseSettlementVersionId: 'sv-06-3',
        operationKey: 'op-bad-commit',
        correctionApplicationId: 'ca-none',
        postingBatchId: 'pb-none',
      }),
      20106,
    );
    // 已退回的申请不是待审：先撞状态闸门。
    await expectCode(
      call('POST', `${base}/act-06/time-corrections/tc-06-003/review`, {
        actionCode: 'approve',
        expectedRequestVersion: 1,
      }),
      20103,
    );
  });

  it('更正变更集形状不合规一律 20102；第三版暂未开放', async () => {
    await login('chenlan');
    const submit = (requestedChangeJson: Record<string, unknown>, operationKey: string) =>
      call('POST', `${base}/act-06/time-corrections`, {
        participationIdentityId: null,
        requestTypeCode: 'time',
        requestedChangeJson,
        reason: '测试',
        operationKey,
      });
    await expectCode(submit({ schemaVersion: 1, results: [], segments: [] }, 'op-v1-change'), 20102);
    await expectCode(
      submit(
        {
          schemaVersion: 2,
          results: [],
          segments: [],
          timeCorrection: { baseSettlementVersionId: 'sv-06-3' },
        },
        'op-v2-short',
      ),
      20102,
    );
    await expectCode(
      submit(
        { schemaVersion: 3, results: [], segments: [], timeCorrection: {}, allocations: [] },
        'op-v3-change',
      ),
      50100,
    );
  });
});

describe('生成 → 提交 → 审核 → 入账 → 关账', () => {
  it('走完整条链；没有时长结算时时长证明退回旧链认定', async () => {
    closeOpenSegments();
    const { draftVersion, sealId } = await sealAndDraft();
    const submitted = (
      await call('POST', `${base}/act-04/settlement/submit`, {
        operationKey: 'op-submit-04',
        expectedDraftVersion: draftVersion,
        evidenceSealId: sealId,
        confirmation: true,
      })
    ).data as SubmittedVersion;
    expect(submitted.settlementVersion).toBe(2);

    // 同键同意图重放；换意图冲突。
    const replay = (
      await call('POST', `${base}/act-04/settlement/submit`, {
        operationKey: 'op-submit-04',
        expectedDraftVersion: draftVersion,
        evidenceSealId: sealId,
        confirmation: true,
      })
    ).data as SubmittedVersion;
    expect(replay.settlementVersionId).toBe(submitted.settlementVersionId);
    await expectCode(
      call('POST', `${base}/act-04/settlement/submit`, {
        operationKey: 'op-submit-04',
        expectedDraftVersion: draftVersion + 1,
        evidenceSealId: sealId,
        confirmation: true,
      }),
      20061,
    );

    const { postingBatchId } = await reviewAndPost(submitted.settlementVersionId, sealId);
    const closed = (
      await call('POST', `${base}/act-04/settlement/close`, {
        operationKey: 'op-close-04',
        expectedSettlementVersionId: submitted.settlementVersionId,
        expectedPostingBatchId: postingBatchId,
      })
    ).data as { outcome: string; revision: number; gaps: { gapCode: string }[] };
    expect(closed).toMatchObject({ outcome: 'closed', revision: 1, gaps: [] });

    const db = getDb();
    expect(
      db.ledger.some((entry) => entry.activityId === 'act-04' && entry.entryTypeCode === 'service_credit'),
    ).toBe(true);
    expect(
      db.timeProof
        .filter((item) => item.activityId === 'act-04')
        .every((item) => item.sourceMode === 'legacy_ledger'),
    ).toBe(true);
    expect(
      db.timeProof.some(
        (item) => item.activityId === 'act-04' && item.sourceCategoryCode === 'legacy_recognized_service',
      ),
    ).toBe(true);
  });

  it('手机端完结要求本人负责且状态合规，完结和重复调用均不改动已有账本', async () => {
    const path = `${base}/act-04/complete`;
    await login('chenlan');
    await expectCode(call('POST', path), 20030);
    const posted = await postAct04();
    const closed = await call('POST', `${base}/act-04/settlement/close`, {
      operationKey: 'op-close-complete',
      expectedSettlementVersionId: posted.versionId,
      expectedPostingBatchId: posted.postingBatchId,
    });
    expect(closed.data).toMatchObject({outcome:'closed'});
    const ledger=structuredClone(getDb().ledger);
    await login('linhai');
    await expect(call('POST', path)).rejects.toMatchObject({status:403});
    await login('chenlan');
    const activity=getDb().activities.find(row=>row.id==='act-04')!;
    activity.statusCode='terminated';
    await expectCode(call('POST', path), 20030);
    getDb().activities.find(row=>row.id==='act-04')!.statusCode='published';
    expect((await call('POST', path)).data).toEqual({activityId:'act-04',statusCode:'completed'});
    expect(getDb().activities.find(row=>row.id==='act-04')?.statusCode).toBe('completed');
    await expectCode(call('POST', path),20030);
    expect(getDb().ledger).toEqual(ledger);
  });

  it('分类认定使用对外结算错误码，不暴露内部认定错误码', async () => {
    await login('chenlan');
    closeOpenSegments();
    await sealAndDraft();
    await expect(
      call('POST', `${base}/act-04/time-settlement/allocations`, { recognitionModeCode: 'automatic' }),
    ).rejects.toMatchObject({ status: 400, code: 20218 });
  });

  it('分类时长：认定 → 准备 → 随结算送审 → 入账后走分类账本', async () => {
    closeOpenSegments();
    const { draftVersion, sealId } = await sealAndDraft();
    const workbench = (await call('GET', `${base}/act-04/time-settlement`)).data as {
      draft: { evidenceRevision: number; populationRevision: number; workflowRevision: number } | null;
      ready: boolean;
      blockers: { code: string; count: number }[];
    };
    expect(workbench.ready).toBe(false);
    expect(workbench.blockers.map((blocker) => blocker.code)).toContain('allocation_required');

    const sources = (
      await call('GET', `${base}/act-04/time-settlement/sources`, undefined, { pageSize: 200 })
    ).data as {
      items: { sourceSegmentId: string; resultCode: string; blockerCode: string | null }[];
    };
    const valid = sources.items.filter((source) => source.resultCode === 'valid');
    expect(valid.length).toBeGreaterThan(30);
    let index = 0;
    for (const source of valid) {
      index += 1;
      await call('POST', `${base}/act-04/time-settlement/allocations`, {
        operationKey: `op-alloc-04-${String(index).padStart(3, '0')}`,
        expectedDraftVersion: draftVersion,
        expectedEvidenceSealId: sealId,
        sourceSegmentId: source.sourceSegmentId,
        expectedRevision: 0,
        expectedEvidenceRevision: workbench.draft!.evidenceRevision,
        expectedPopulationRevision: workbench.draft!.populationRevision,
        expectedWorkflowRevision: workbench.draft!.workflowRevision,
        recognitionModeCode: 'automatic',
        evidenceAttachmentIds: [],
      });
    }

    const ready = (await call('GET', `${base}/act-04/time-settlement`)).data as {
      ready: boolean;
      blockers: { code: string }[];
    };
    expect(ready.blockers).toEqual([]);

    const prepared = (
      await call('POST', `${base}/act-04/time-settlement/prepare`, {
        operationKey: 'op-time-prepare-04',
        expectedDraftVersion: draftVersion,
        expectedEvidenceSealId: sealId,
        expectedTimeRevision: 0,
      })
    ).data as { timeRevisionId: string; bucketCount: number; sourceCount: number; bucketContentHash: string };
    expect(prepared.bucketCount % 4).toBe(0);
    expect(prepared.sourceCount % 4).toBe(0);

    const submitted = (
      await call('POST', `${base}/act-04/time-settlement/submit`, {
        operationKey: 'op-time-submit-04',
        expectedDraftVersion: draftVersion,
        expectedEvidenceSealId: sealId,
        timeRevisionId: prepared.timeRevisionId,
        expectedBucketContentHash: prepared.bucketContentHash,
      })
    ).data as SubmittedVersion & { kindCode: string; timeRevisionId: string };
    expect(submitted.kindCode).toBe('submitted');
    // 时长送审连带提交结算草稿。
    expect(submitted.settlementVersion).toBe(2);

    const shadow = (
      await call('GET', `${base}/act-04/time-settlement/revisions/${submitted.timeRevisionId}/shadow`)
    ).data as {
      summary: { total: number; matched: number; notComparable: number };
    };
    expect(shadow.summary.total).toBeGreaterThan(0);

    await reviewAndPost(submitted.settlementVersionId, sealId);
    const db = getDb();
    expect(
      db.timeProof
        .filter((item) => item.activityId === 'act-04')
        .every((item) => item.sourceMode === 'classified_time_ledger'),
    ).toBe(true);
    const ledgerReport = (
      await call('GET', `${base}/act-04/time-settlement/revisions/${submitted.timeRevisionId}/ledger`)
    ).data as {
      entryCount: number;
      recognizedSecondsTotal: string;
    };
    expect(ledgerReport.entryCount).toBeGreaterThan(0);
    expect(Number(ledgerReport.recognizedSecondsTotal)).toBeGreaterThan(0);
  });
});

describe('关账闸门', () => {
  it('入账后现场又出现打卡：封场过期，关账被拦下并列出原因', async () => {
    const posted = await postAct04();
    // 入账之后现场补了一条签到：封场凭证的证据修订已过期，还多出一条未闭合服务段。
    const db = getDb();
    const participation = db.participations.find(
      (candidate) =>
        candidate.activityId === 'act-04' && candidate.sessionId === 's-04a' && candidate.memberId === 'm-13',
    );
    if (!participation) throw new Error('缺少参与身份 m-13/s-04a');
    const event: MockPunchEvent = {
      id: 'pe-test-late-in',
      activityId: 'act-04',
      sessionId: 's-04a',
      participationIdentityId: participation.id,
      memberId: 'm-13',
      eventTypeCode: 'check_in',
      occurredAt: at(-2, 9, 5),
      eventKey: 'test-m13-in',
      sourceCode: 'staff',
      longitude: 114.05,
      latitude: 22.55,
      accuracy: 12,
      distanceMeters: 18,
      geoVerified: true,
      lowAccuracy: false,
      reason: '现场补签到',
      targetEventId: null,
    };
    db.punchEvents.push(event);

    const blocked = (
      await call('POST', `${base}/act-04/settlement/close`, {
        operationKey: 'op-close-04-blocked',
        expectedSettlementVersionId: posted.versionId,
        expectedPostingBatchId: posted.postingBatchId,
      })
    ).data as {
      outcome: string;
      gaps: { gapCode: string; count: number }[];
      checks: { gapCode: string; passed: boolean }[];
    };
    expect(blocked.outcome).toBe('blocked');
    expect(blocked.gaps.map((gap) => gap.gapCode)).toContain('evidence_not_sealed');
    expect(blocked.gaps.map((gap) => gap.gapCode)).toContain('pending_work_exists');
    expect(blocked.checks).toHaveLength(8);
    expect(getDb().settlement['act-04']?.closure).toBeNull();
  });
});

describe('时长更正', () => {
  it('审核 → 准备 → 生效：旧关账失效，更正账本累计，账本与证明同步', async () => {
    await login('chenlan');
    const reviewed = (
      await call('POST', `${base}/act-06/time-corrections/tc-06-002/review`, {
        actionCode: 'approve',
        expectedRequestVersion: 1,
        note: '已核对现场记录',
      })
    ).data as { outcome: string; statusCode: string; runStatus: string };
    expect(reviewed).toMatchObject({
      outcome: 'reviewed',
      statusCode: 'approved',
      runStatus: 'correction_open',
    });

    const prepared = (
      await call('POST', `${base}/act-06/time-corrections/tc-06-002/prepare`, {
        expectedBaseSettlementVersionId: 'sv-06-3',
        operationKey: 'op-prepare-06-002',
      })
    ).data as {
      applicationId: string;
      postingBatchId: string;
      settlementVersionId: string;
      replayed: boolean;
    };
    expect(prepared.replayed).toBe(false);
    const replay = (
      await call('POST', `${base}/act-06/time-corrections/tc-06-002/prepare`, {
        expectedBaseSettlementVersionId: 'sv-06-3',
        operationKey: 'op-prepare-06-002',
      })
    ).data as { applicationId: string; replayed: boolean };
    expect(replay).toMatchObject({ applicationId: prepared.applicationId, replayed: true });

    const committed = (
      await call('POST', `${base}/act-06/time-corrections/tc-06-002/commit`, {
        expectedBaseSettlementVersionId: 'sv-06-3',
        operationKey: 'op-commit-06-002',
        correctionApplicationId: prepared.applicationId,
        postingBatchId: prepared.postingBatchId,
      })
    ).data as { correctionStatus: string; settlementVersion: number; settlementVersionId: string };
    expect(committed).toMatchObject({ correctionStatus: 'applied', settlementVersion: 4 });

    const db = getDb();
    const state = db.settlement['act-06']!;
    expect(state.run.statusCode).toBe('posted');
    expect(state.closure).toBeNull();
    expect(db.activities.find((activity) => activity.id === 'act-06')).toMatchObject({
      closureStatus: 'published', nextAction: '重新关账',
    });

    const identityOf = (memberId: string) =>
      db.participations.find(
        (participation) => participation.activityId === 'act-06' && participation.memberId === memberId,
      )?.id ?? '';
    const proofSeconds = (memberId: string) =>
      db.timeProof
        .filter((item) => item.participationIdentityId === identityOf(memberId))
        .reduce((total, item) => total + item.recognizedSeconds, 0);
    expect(proofSeconds('m-05')).toBe(32400);
    expect(proofSeconds('m-13')).toBe(36000);

    const report = (
      await call(
        'GET',
        `${base}/act-06/time-settlement/versions/${committed.settlementVersionId}/correction-ledger`,
      )
    ).data as {
      netSecondsDelta: string;
      resultPage: { total: number };
    };
    expect(report.resultPage.total).toBe(10 * 4 * 2); // 10 人次，每人四类，冲销和补记各一条。
    expect(report.netSecondsDelta).toBe('-480');
    // 个人账本仍按两次更正累计，历史包含两笔各一对冲销/补记。
    const postedChanges = db.timeSettlement['act-06']?.correctionLedgers[committed.settlementVersionId]?.entries;
    expect(postedChanges).toHaveLength(4);
    expect(postedChanges?.reduce((sum, entry) => sum + entry.secondsDelta, 0)).toBe(-4080);

    // 另一张已退回的申请还开着：结算已回到「已入账」，重新提交被状态闸门拦下。
    const returned = getDb().timeCorrections.find((request) => request.requestId === 'tc-06-003');
    if (!returned) throw new Error('缺少已退回的申请');
    await expectCode(
      call('POST', `${base}/act-06/time-corrections/tc-06-003/resubmit`, {
        participationIdentityId: returned.participationIdentityId,
        requestTypeCode: 'time',
        requestedChangeJson: returned.requestedChangeJson,
        reason: '已补充末段在岗说明',
        operationKey: 'op-resubmit-06-003-drift',
      }),
      20099,
    );
    const blocked = (
      await call('POST', `${base}/act-06/settlement/close`, {
        operationKey: 'op-reclose-06-blocked',
        expectedSettlementVersionId: committed.settlementVersionId,
        expectedPostingBatchId: prepared.postingBatchId,
      })
    ).data as { outcome: string; gaps: { gapCode: string }[] };
    expect(blocked.outcome).toBe('blocked');
    expect(blocked.gaps.map((gap) => gap.gapCode)).toContain('pending_work_exists');

    // 新发起一张整场更正：结算回到「更正处理中」，已退回的那张才能重新提交；基础版本已推进 ⇒ 作废。
    const workbench = (await call('GET', `${base}/act-06/time-settlement`)).data as {
      latestRevision: { timeRevisionId: string } | null;
    };
    const revisionId = workbench.latestRevision?.timeRevisionId ?? '';
    let changed = 0;
    const changeSet = await timeChangeSet(
      'act-06',
      committed.settlementVersionId,
      revisionId,
      (_entryId, seconds) => {
        if (changed === 0 && seconds > 3600) {
          changed += 1;
          return seconds - 1800;
        }
        return null;
      },
    );
    const created = (
      await call('POST', `${base}/act-06/time-corrections`, {
        participationIdentityId: null,
        requestTypeCode: 'time',
        requestedChangeJson: changeSet,
        reason: '现场记录显示末段提前离场',
        operationKey: 'op-create-06-null',
      })
    ).data as { requestId: string; statusCode: string };
    expect(created.statusCode).toBe('pending');

    const voided = (
      await call('POST', `${base}/act-06/time-corrections/tc-06-003/resubmit`, {
        participationIdentityId: returned.participationIdentityId,
        requestTypeCode: 'time',
        requestedChangeJson: returned.requestedChangeJson,
        reason: '已补充末段在岗说明',
        operationKey: 'op-resubmit-06-003-drift',
      })
    ).data as { outcome: string; currentSettlementVersionId: string | null };
    expect(voided.outcome).toBe('voided');
    expect(voided.currentSettlementVersionId).toBe(committed.settlementVersionId);
    expect(getDb().timeCorrections.find((request) => request.requestId === 'tc-06-003')?.statusCode).toBe(
      'voided',
    );

    // 驳回新申请释放通道（提交人不能自审，这里换管理员），再重新关账。
    await login('admin');
    const rejected = (
      await call('POST', `${base}/act-06/time-corrections/${created.requestId}/review`, {
        actionCode: 'reject',
        expectedRequestVersion: 1,
        note: '与现场记录不符，不予更正',
      })
    ).data as { outcome: string; statusCode: string; runStatus: string };
    expect(rejected).toMatchObject({ outcome: 'reviewed', statusCode: 'rejected', runStatus: 'posted' });

    // 成果域种子给 act-06 留了两条失败 / 死信的批任务；后端关账闸门只认 succeeded / cancelled 为完成，
    // 这里模拟批任务已人工取消。
    for (const job of getDb().batchJobs) {
      if (job.activityId === 'act-06' && job.statusCode !== 'succeeded' && job.statusCode !== 'cancelled')
        job.statusCode = 'cancelled';
    }

    // 生效后不自动重新关账；重新关账走原来的关账命令。
    await login('chenlan');
    const closed = (
      await call('POST', `${base}/act-06/settlement/close`, {
        operationKey: 'op-reclose-06',
        expectedSettlementVersionId: committed.settlementVersionId,
        expectedPostingBatchId: prepared.postingBatchId,
      })
    ).data as { outcome: string; revision: number; gaps: { gapCode: string; count: number }[] };
    expect(closed.gaps).toEqual([]);
    expect(closed).toMatchObject({ outcome: 'closed', revision: 1 });
  });

  it('退回后重新提交：旧申请作废，新申请待审', async () => {
    await login('chenlan');
    const detail = (await call('GET', `${base}/act-06/time-corrections/tc-06-003`)).data as {
      requestedChangeJson: Record<string, unknown>;
      reason: string;
    };
    const previous = getDb().timeCorrections.find((request) => request.requestId === 'tc-06-003');
    if (!previous) throw new Error('缺少已退回的申请');
    // 重新提交必须沿用原申请的目标身份，否则后端判变更集不合规。
    await expectCode(
      call('POST', `${base}/act-06/time-corrections/tc-06-003/resubmit`, {
        participationIdentityId: null,
        requestTypeCode: 'time',
        requestedChangeJson: detail.requestedChangeJson,
        reason: '已补充末段在岗说明',
        operationKey: 'op-resubmit-06-003-bad',
      }),
      20102,
    );
    const resubmitted = (
      await call('POST', `${base}/act-06/time-corrections/tc-06-003/resubmit`, {
        participationIdentityId: previous.participationIdentityId,
        requestTypeCode: 'time',
        requestedChangeJson: detail.requestedChangeJson,
        reason: '已补充末段在岗说明',
        operationKey: 'op-resubmit-06-003',
      })
    ).data as { outcome: string; requestId: string; statusCode: string };
    expect(resubmitted).toMatchObject({ outcome: 'resubmitted', statusCode: 'pending' });
    expect(resubmitted.requestId).not.toBe('tc-06-003');

    // 提交人不能审自己的申请。
    await expectCode(
      call('POST', `${base}/act-06/time-corrections/${resubmitted.requestId}/review`, {
        actionCode: 'approve',
        expectedRequestVersion: 1,
      }),
      20104,
    );

    const list = (await call('GET', `${base}/act-06/time-corrections`, undefined, { pageSize: 50 })).data as {
      items: { requestId: string; statusCode: string }[];
    };
    expect(list.items.find((item) => item.requestId === 'tc-06-003')?.statusCode).toBe('voided');
    expect(list.items.find((item) => item.requestId === resubmitted.requestId)?.statusCode).toBe('pending');
  });

  it('后台生效任务：入队 → 轮询推进 → 生效；失败后可重试', async () => {
    await login('chenlan');
    await call('POST', `${base}/act-06/time-corrections/tc-06-002/review`, {
      actionCode: 'approve',
      expectedRequestVersion: 1,
    });
    const prepared = (
      await call('POST', `${base}/act-06/time-corrections/tc-06-002/prepare`, {
        expectedBaseSettlementVersionId: 'sv-06-3',
        operationKey: 'op-prepare-job-06',
      })
    ).data as { applicationId: string; postingBatchId: string };
    const job = (
      await call('POST', `${base}/act-06/time-corrections/tc-06-002/commit-jobs`, {
        expectedBaseSettlementVersionId: 'sv-06-3',
        operationKey: 'op-job-06',
        correctionApplicationId: prepared.applicationId,
        postingBatchId: prepared.postingBatchId,
      })
    ).data as { jobId: string; stage: string; applied: boolean };
    expect(job).toMatchObject({ stage: 'queued', applied: false });
    const discovered = () => call('GET', `${base}/act-06/time-correction-jobs`);
    await login('admin');
    await expect(discovered()).resolves.toMatchObject({ data: { total: 0, items: [] } });
    await login('chenlan');
    await expect(discovered()).resolves.toMatchObject({
      data: { total: 1, items: [{ requestId: 'tc-06-002', jobId: job.jobId }] },
    });

    // 让生效在核验档失败：把基础版本的时长修订摘掉，模拟环境变化。
    const state = getDb().timeSettlement['act-06']!;
    const saved = state.revisions;
    state.revisions = saved.filter((revision) => revision.settlementVersionId !== 'sv-06-3');
    const stages: string[] = [];
    for (let poll = 0; poll < 3; poll += 1) {
      const detail = (await call('GET', `${base}/act-06/time-corrections/tc-06-002/commit-jobs/${job.jobId}`))
        .data as {
        stage: string;
        retryAllowed: boolean;
      };
      stages.push(detail.stage);
      if (detail.stage === 'failed') expect(detail.retryAllowed).toBe(true);
    }
    expect(stages).toEqual(['executing', 'verifying', 'failed']);

    state.revisions = saved;
    const retried = (
      await call('POST', `${base}/act-06/time-corrections/tc-06-002/commit-jobs/${job.jobId}/retry`)
    ).data as {
      stage: string;
      attempt: number;
    };
    expect(retried).toMatchObject({ stage: 'queued', attempt: 2 });
    for (let poll = 0; poll < 3; poll += 1) {
      await call('GET', `${base}/act-06/time-corrections/tc-06-002/commit-jobs/${job.jobId}`);
    }
    const done = (await call('GET', `${base}/act-06/time-corrections/tc-06-002/commit-jobs/${job.jobId}`))
      .data as { stage: string; applied: boolean };
    expect(done).toMatchObject({ stage: 'applied', applied: true });
  });
});

// ───────────────────────── 页面渲染 ─────────────────────────

function usePolicyFixture() {
  const db = getDb();
  db.policySelections['act-04'] = {
    time: db.policySelections['act-04']?.time ?? null,
    contribution: db.policySelections['act-03']!.contribution,
  };
}

describe('页面渲染', () => {
  beforeEach(() => {
    useSettings.getState().setMockLatency(0);
  });

  it('活动结算：三种状态都能渲染出下一步', async () => {
    await login('chenlan');
    const act04 = renderPage(SettlementPage, 'settlement', 'act-04');
    expect(await screen.findByText('第 1 / 5 步')).toBeVisible();
    expect(within(screen.getByRole('region',{name:'活动收尾'})).getByRole('button', { name: /去核对考勤|确认锁定考勤/ })).toBeVisible();
    act04.unmount();

    const act05 = renderPage(SettlementPage, 'settlement', 'act-05');
    expect(await screen.findByText(/正在等终审/)).toBeVisible();
    fireEvent.click(screen.getByText('查看结算版本'));
    expect(screen.getByRole('button', { name: /^草稿 第 1 版(?:\s|$)/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /^送审 第 2 版(?:\s|$)/ })).toBeEnabled();
    const participantResults = screen.getByRole('heading', { name: '逐人结果' }).closest('section');
    if (!participantResults) throw new Error('缺少逐人结果区');
    // act-05 已过一审，逐人结果应来自送审版。旧草稿仍可在上方查看。
    expect(within(participantResults).getByText(/^送审版 第 2 版(?:，共 .+ 人次)?$/)).toBeInTheDocument();
    expect(within(participantResults).queryByText(/^草稿 第 1 版(?:，共 .+ 人次)?$/)).not.toBeInTheDocument();
    act05.unmount();

    renderPage(SettlementPage, 'settlement', 'act-06');
    expect(await screen.findByText(/有结算更正正在处理/)).toBeVisible();
    expect(screen.getAllByText('第 1 次完成结算').length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: '去处理更正申请' })).toBeInTheDocument();
  });

  it('活动结算：草稿可编辑，点开一行能认定', async () => {
    closeOpenSegments();
    await sealAndDraft();
    renderPage(SettlementPage, 'settlement', 'act-04');
    expect(await screen.findByRole('button', { name: '提交审核' })).toBeEnabled();
    const rows = await screen.findAllByRole('button', { name: /认定/ });
    fireEvent.click(rows[0]!);
    expect(await screen.findByRole('button', { name: '保存认定' })).toBeInTheDocument();
    expect(screen.getByLabelText(/认定依据/)).toBeInTheDocument();
  });

  it('分类时长明细始终只读，草稿的时段只在活动收尾页认定', async () => {
    await login('chenlan');
    // act-05 已经送审并完成一审，不能提示重新生成草稿。
    const act05 = renderPage(TimeSettlementPage, 'time-settlement', 'act-05');
    expect(await screen.findByText(/分类时长已随结算送审/)).toBeVisible();
    expect(screen.queryByText(/先在.*生成草稿/)).toBeNull();
    expect(screen.getByRole('link', {name:'回到活动收尾'})).toHaveAttribute('href','/manage/activities/act-05/settlement');
    act05.unmount();

    const beforeDraft = renderPage(TimeSettlementPage, 'time-settlement', 'act-04');
    expect(await screen.findByText('暂时没有分类时长记录')).toBeVisible();
    expect(screen.getByText(/先在「活动收尾」生成草稿/)).toBeVisible();
    beforeDraft.unmount();

    closeOpenSegments();
    await sealAndDraft();
    renderPage(TimeSettlementPage, 'time-settlement', 'act-04');
    expect((await screen.findAllByText(/待认定/)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button',{name:/一键自动认定|按政策自动认定|保存手工认定|准备分类|提交审核/})).toBeNull();
  });

  it('分类认定来源未就绪时提示核对签到前政策，不显示全部认定成功', async () => {
    usePolicyFixture();
    closeOpenSegments();
    await sealAndDraft();
    const allocate = vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerAllocate').mockRejectedValueOnce(
      new ApiError({ code: 20222, status: 409, message: '分类结算参与来源尚未就绪' }),
    );
    renderPage(SettlementPage, 'settlement', 'act-04');
    const dialog = within(await screen.findByRole('dialog', {name:'时长认定'}));
    expect(dialog.getByRole('button',{name:'按政策自动认定'})).toBeEnabled();
    expect(dialog.getByRole('button',{name:'保存手工认定'})).toBeInTheDocument();
    expect(await screen.findByText(/可能是签到时没有有效时长规则/)).toBeInTheDocument();
    expect(await screen.findByText(/请核对本段是否要求手工认定/)).toBeVisible();
    expect(screen.queryByText(/请打开待认定的出勤时段/)).toBeNull();
    expect(screen.queryByText('全部出勤时段已自动认定')).not.toBeInTheDocument();
    allocate.mockRestore();
  });

  it('时长更正：能看列表、打开详情、打开发起表单', async () => {
    await login('chenlan');
    renderPage(TimeCorrectionsPage, 'time-corrections', 'act-06');
    await waitFor(() => expect(screen.getByRole('button', { name: '更正时长或出席' })).toBeEnabled());
    const rows = await screen.findAllByRole('button', { name: /待审核/ });
    fireEvent.click(rows[0]!);
    expect(await screen.findByText('变更内容')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '通过' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: '更正时长或出席' }));
    expect(await screen.findByRole('button', { name: '提交更正申请' })).toBeInTheDocument();
    expect(screen.getByLabelText('更正目标')).toBeInTheDocument();
    expect(screen.getAllByLabelText('认定时长（分钟）').length).toBeGreaterThan(0);
  });
});

describe('页面走通整条流程', () => {
  beforeEach(() => {
    useSettings.getState().setMockLatency(0);
  });

  it('活动结算：从页面提交送审', async () => {
    closeOpenSegments();
    await sealAndDraft();
    renderPage(SettlementPage, 'settlement', 'act-04');
    fireEvent.click(await screen.findByRole('button', { name: '提交审核' }));
    const confirm = await screen.findByRole('button', { name:'确认提交审核' });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await screen.findByText(/正在等初审/);
    expect(getDb().settlement['act-04']?.run.statusCode).toBe('pending_first_review');
  });

  it('活动收尾自动认定并准备分类时长，在同页核对合计并送审', async () => {
    usePolicyFixture();
    closeOpenSegments();
    await sealAndDraft();
    renderPage(SettlementPage, 'settlement', 'act-04');
    const submit = await screen.findByRole('button', { name:'提交审核' }, {timeout: 25_000});
    expect(screen.queryByRole('button',{name:/一键自动认定|准备分类时长/})).toBeNull();
    expect(getDb().timeSettlement['act-04']?.revisions.at(-1)?.kindCode).toBe('draft');
    fireEvent.click(submit);
    const confirm = await screen.findByRole('button', {name:'确认提交审核'});
    await waitFor(() => expect(confirm).toBeEnabled());
    for (const text of ['结算人数','总时长','贡献分合计']) expect(screen.getByText(text)).toBeVisible();
    fireEvent.click(confirm);
    await screen.findByText(/正在等初审/);
    const state = getDb().timeSettlement['act-04'];
    expect(state?.revisions.at(-1)?.kindCode).toBe('submitted');
    expect(getDb().settlement['act-04']?.run.statusCode).toBe('pending_first_review');
  }, 30_000);

  it('演示账本包含零秒分类，负责人在更正页面可以单独改分并查看申请', async () => {
    await login('chenlan');
    renderPage(TimeCorrectionsPage, 'time-corrections', 'act-06');
    const start = await screen.findByRole('button', { name: '单独更正贡献分' });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    const dialog = within(screen.getByRole('dialog', { name: '单独更正贡献分' }));
    const member = await dialog.findByRole('option', { name: /陈岚.*轮值/ });
    const identity = member.getAttribute('value')!;
    fireEvent.change(dialog.getByLabelText(/更正目标/), { target: { value: identity } });
    fireEvent.change(dialog.getByLabelText(/更正后的贡献分/), { target: { value: '3.25' } });
    fireEvent.change(dialog.getByLabelText(/申请理由/), { target: { value: '核对轮值记录后补记贡献分' } });
    fireEvent.click(dialog.getByRole('button', { name: '提交更正申请' }));
    expect(await screen.findByText(/申请已提交，等待其他有权人员审核/)).toBeVisible();
    expect(await screen.findByText(/认定贡献分从.*改为 3.25 分/)).toBeVisible();
    const request = getDb().timeCorrections.find((item) => item.requestTypeCode === 'points');
    expect(request).toMatchObject({ statusCode: 'pending', participationIdentityId: identity });
  });

  it('时长更正：后台生效任务离开页面并重新登录后找回同一任务', async () => {
    await login('chenlan');
    const page = renderPage(TimeCorrectionsPage, 'time-corrections', 'act-06');
    const rows = await screen.findAllByRole('button', { name: /待审核/ });
    fireEvent.click(rows[0]!);
    fireEvent.click(await screen.findByRole('button', { name: '通过' }));
    fireEvent.click(await screen.findByRole('button', { name: '准备生效' }));
    fireEvent.click(await screen.findByRole('button', { name: '后台生效' }));
    expect(await screen.findByText('后台生效任务')).toBeInTheDocument();
    expect(screen.getByText('任务在后台推进，页面会自动刷新。')).toBeInTheDocument();
    const request = () => getDb().timeCorrections.find((row) => row.requestId === 'tc-06-002');
    const originalJobId = request()?.job?.jobId;
    expect(originalJobId).toBeTruthy();
    page.unmount();
    await call('POST', '/api/auth/v1/logout');
    await login('chenlan');
    const workbench = vi
      .spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench')
      .mockRejectedValueOnce(new ApiError({ status: 403, code: 30100, message: '没有权限' }));
    const applications = vi.spyOn(api.app, 'AppManagedActivityTimeCorrectionControllerList');
    const jobs = vi.spyOn(api.app, 'AppManagedActivityTimeCorrectionJobsControllerList');
    const detail = vi.spyOn(api.app, 'AppManagedActivityTimeCorrectionJobsControllerDetail');
    try {
      const denied = renderPage(TimeCorrectionsPage, 'time-corrections', 'act-06');
      expect(await screen.findByText('没有权限读取结算状态')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /更正进度 · 第 1 项/ })).not.toBeInTheDocument();
      expect(applications).not.toHaveBeenCalled();
      expect(jobs).not.toHaveBeenCalled();
      expect(detail).not.toHaveBeenCalled();
      expect(request()?.job?.jobId).toBe(originalJobId);
      denied.unmount();

      renderPage(TimeCorrectionsPage, 'time-corrections', 'act-06');
      fireEvent.click(await screen.findByRole('button', { name: /更正进度 · 第 1 项/ }));
      const restored = await screen.findByRole('dialog', { name: '后台更正进度' });
      expect(await within(restored).findByText('后台生效任务')).toBeInTheDocument();
      expect(detail).toHaveBeenCalledWith('act-06', 'tc-06-002', originalJobId);
      expect(screen.queryByRole('button', { name: '后台生效' })).not.toBeInTheDocument();
      expect(request()?.job?.jobId).toBe(originalJobId);
    } finally {
      workbench.mockRestore();
      applications.mockRestore();
      jobs.mockRestore();
      detail.mockRestore();
    }
  });

  it('时长更正：从页面审核 → 准备 → 生效', async () => {
    await login('chenlan');
    renderPage(TimeCorrectionsPage, 'time-corrections', 'act-06');
    const rows = await screen.findAllByRole('button', { name: /待审核/ });
    fireEvent.click(rows[0]!);
    fireEvent.click(await screen.findByRole('button', { name: '通过' }));
    fireEvent.click(await screen.findByRole('button', { name: '准备生效' }));
    fireEvent.click(await screen.findByRole('button', { name: '立即生效' }));
    const confirm = await screen.findAllByRole('button', { name: '确认生效' });
    fireEvent.click(confirm[confirm.length - 1]!);
    await waitFor(() => expect(screen.getByText(/更正已生效/)).toBeInTheDocument());
    const db = getDb();
    expect(db.timeCorrections.find((request) => request.requestId === 'tc-06-002')?.statusCode).toBe(
      'applied',
    );
    expect(db.settlement['act-06']?.closure).toBeNull();
  });
});

it.each([false, true])('追加更正任务分页保留已加载行，暂时失败=%s', async (fails) => {
  resetDb();
  await login('chenlan');
  let failNextPage = fails;
  const list = vi.spyOn(api.app, 'AppManagedActivityTimeCorrectionJobsControllerList')
    .mockImplementation(async (_activityId, query) => {
      const page = query?.page ?? 1;
      if (page === 2 && failNextPage) {
        failNextPage = false;
        throw new ApiError({ status: 503, code: 50300, message: '第二页暂时不可用' });
      }
      return { code: 0, message: 'ok', data: { items: [
        { requestId: 'review-' + page, jobId: 'job-' + page, createdAt: '2026-12-07T00:00:00Z' },
      ], page, pageSize: 1, total: 2 } } as unknown as Awaited<ReturnType<typeof api.app.AppManagedActivityTimeCorrectionJobsControllerList>>;
    });
  try {
    renderPage(TimeCorrectionsPage, 'time-corrections', 'act-06');
    const first = await screen.findByRole('button', { name: /更正进度 · 第 1 项/ });
    fireEvent.click(screen.getAllByRole('button', { name: '加载更多' })[0]!);
    if (fails) {
      const error = await screen.findByText('更多更正任务加载失败');
      expect(first).toBeInTheDocument();
      const retry = error.closest('[role=alert]')?.querySelector('button');
      expect(retry).toBeTruthy();
      fireEvent.click(retry!);
    }
    await screen.findByRole('button', { name: /更正进度 · 第 2 项/ });
    expect(list.mock.calls.map(([, query]) => query?.page)).toEqual(fails ? [1, 2, 2] : [1, 2]);
    expect(list).toHaveBeenCalledWith('act-06', { page: 2 });
    expect(first).toBeInTheDocument();
  } finally {
    list.mockRestore();
  }
});

it.each([false, true])('普通纸表真实演示处理器省略分值，按到离和岗位规则保存，批量 %s', async (batch) => {
  await login('chenlan');
  closeOpenSegments();
  const activity = base + '/act-04';
  await call('POST', activity + '/evidence-seals');
  const { settlementVersion } = (await call('POST', activity + '/settlement/generate', {
    operationKey: 'paper-optional',
  })).data as { settlementVersion: number };
  const path = activity + '/settlement/items';
  const read = async () => (await call('GET', path, undefined, { pageSize: 200 })).data as {
    items: Array<DraftItem & { evidenceHoursLimit: number | null }>;
  };
  const original = await read();
  const row = original.items.find(r => r.decisionCode === 'pending' && r.evidenceHoursLimit === 3.17)!;
  const absent = original.items.find(r => r.decisionCode === 'pending' && r.evidenceHoursLimit === null)!;
  const common = { expectedDraftVersion: settlementVersion, reason: '核过原签到簿' };
  const present = { resultCode: 'present', recognizedServiceHours: 3.17 };
  const single = path + '/' + row.identityId;
  const events = structuredClone(getDb().punchEvents);
  if (batch) {
    const items = [
      { identityId: absent.identityId, resultCode: 'leave', recognizedServiceHours: 0 },
      { identityId: row.identityId, ...present },
    ];
    const person = getDb().participations.find(r => r.id === row.identityId)!;
    const role = person.attendanceRoleCode;
    person.attendanceRoleCode = 'unconfigured';
    try {
      await expectCode(call('PATCH', path, { ...common, items }), 20060);
    } finally {
      person.attendanceRoleCode = role;
    }
    expect(await read()).toEqual(original);
    await call('PATCH', path, { ...common, items });
    expect((await read()).items.find(r => r.identityId === absent.identityId)).toMatchObject({
      resultCode: 'leave', recognizedServiceHours: 0, recognizedContributionPoints: 0,
    });
  } else {
    await call('PATCH', single, { ...common, ...present });
  }
  const expected = { ...present, recognizedContributionPoints: 0.5, adjustmentReason: common.reason };
  expect((await read()).items.find(r => r.identityId === row.identityId)).toMatchObject(expected);
  await call('PATCH', single, { ...common, ...present, recognizedContributionPoints: 9 });
  expect((await read()).items.find(r => r.identityId === row.identityId)).toMatchObject(expected);
  expect(getDb().punchEvents).toEqual(events);
});

it.each([0, 3])('演示终审退回的同人一审冻结分 %s，重存纸表不覆盖', async (points) => {
  closeOpenSegments();
  const { draftVersion } = await sealAndDraft();
  const state = getDb().settlement['act-04']!;
  const draft = state.versions.find(v => v.version === draftVersion)!;
  const row = state.items[draft.id].find(r => r.resultCode === 'present' && r.recognizedServiceHours === 3.17)!;
  // 演示没有调分动作。用独立冻结副本模拟已过一审、终审退回，工作行仍保留原分。
  const prior = { ...draft, id: 'returned-paper', version: draftVersion + 1, statusCode: 'returned' as const,
    returnFromStage: 'final', firstReviewedByUserId: 'synthetic-reviewer' };
  state.versions.push(prior);
  state.run.currentSubmittedVersion = prior.version;
  state.items[prior.id] = [{ ...row, recognizedContributionPoints: points }];
  const path = base + '/act-04/settlement/items';
  await call('PATCH', path + '/' + row.identityId, {
    expectedDraftVersion: draftVersion, resultCode: 'present', recognizedServiceHours: 3.17, reason: '补核纸表',
  });
  const list = (await call('GET', path, undefined, { pageSize: 200 })).data as { items: DraftItem[] };
  expect(list.items.find(r => r.identityId === row.identityId)).toMatchObject({ recognizedContributionPoints: points });
});
