import { bj } from '@/lib/format';
import {
  buildSeal,
  buildVersion,
  ensureSettlement,
  projectSettlementItems,
  segmentsOf,
  settlementGaps,
} from '../handlers/settlement';
import type { MockActivity, MockDb, MockSettlementItem } from '../types';

/**
 * 活动结算域种子：db.settlement（按 activityId）。
 *
 * 三场活动讲完一条完整的结算链：
 * - act-04 城市搜救队季度训练：尚未封场（现场还有未闭合的服务段），从封场开始走。
 * - act-05 福田 u 站周末值守：草稿 v1 + 已送审 v2（已过一审，待终审），在途可查。
 * - act-06 梧桐山轮值（11 月）：草稿 v1 + 已入账 v2 + 更正后的已入账 v3，已关账；
 *   账本、时长证明与更正账本都由 rebuildLedger 从这里推导。
 *
 * 逐人结果不手写：全部由 `projectSettlementItems` 从现场服务段投影，和生成草稿走同一条判定。
 */

const at = (day: number, hour: number, minute = 0) =>
  bj().add(day, 'day').hour(hour).minute(minute).second(0).millisecond(0).toDate().toISOString();

function activityOf(db: MockDb, id: string): MockActivity {
  const activity = db.activities.find((candidate) => candidate.id === id);
  if (!activity) throw new Error(`seed: 缺少活动 ${id}`);
  return activity;
}

function itemsOf(db: MockDb, activity: MockActivity): MockSettlementItem[] {
  return projectSettlementItems(db, activity).map((row) => ({ ...row.item }));
}

function countsOf(db: MockDb, activity: MockActivity, items: readonly MockSettlementItem[]) {
  return {
    personCount: new Set(items.map((item) => item.memberId)).size,
    sessionParticipationCount: items.length,
    serviceSegmentCount: segmentsOf(db, activity.id).filter((segment) => segment.status === 'closed_valid')
      .length,
  };
}

/** act-05：草稿已整理、已送审并过一审，等待终审。 */
function seedSubmitted(db: MockDb): void {
  const activity = activityOf(db, 'act-05');
  const state = ensureSettlement(db, activity.id);
  const seal = buildSeal(db, activity, {
    id: 'seal-05-1',
    sealedAt: at(-4, 9, 0),
    allWindowsClosedAt: at(-5, 18, 30),
  });
  state.seals.push(seal);
  const items = itemsOf(db, activity);
  const counts = countsOf(db, activity, items);
  const draft = buildVersion(activity, {
    id: 'sv-05-1',
    runId: state.run.id,
    seal,
    version: 1,
    statusCode: 'draft',
    items,
    ...counts,
    createdAt: at(-4, 9, 5),
  });
  const submitted = buildVersion(activity, {
    id: 'sv-05-2',
    runId: state.run.id,
    seal,
    version: 2,
    statusCode: 'submitted',
    items,
    ...counts,
    createdAt: at(-4, 10, 0),
    submittedAt: at(-4, 10, 0),
    submittedByUserId: 'u-01',
  });
  submitted.firstReviewedByUserId = 'u-02';
  state.versions.push(draft, submitted);
  state.items[draft.id] = items;
  state.items[submitted.id] = items.map((item) => ({ ...item }));
  state.run.statusCode = 'pending_final_review';
  state.run.currentDraftVersion = 1;
  state.run.currentSubmittedVersion = 2;
  state.gaps = settlementGaps(db, activity, state);
}

/** act-06：已入账、已关账；v3 是时长更正生效后的版本。 */
function seedClosed(db: MockDb): void {
  const activity = activityOf(db, 'act-06');
  const state = ensureSettlement(db, activity.id);
  const seal = buildSeal(db, activity, {
    id: 'seal-06-1',
    sealedAt: at(-20, 9, 0),
    allWindowsClosedAt: at(-21, 18, 30),
  });
  state.seals.push(seal);
  const items = itemsOf(db, activity);
  const counts = countsOf(db, activity, items);
  const draft = buildVersion(activity, {
    id: 'sv-06-1',
    runId: state.run.id,
    seal,
    version: 1,
    statusCode: 'draft',
    items,
    ...counts,
    createdAt: at(-20, 9, 5),
  });
  const posted = buildVersion(activity, {
    id: 'sv-06-2',
    runId: state.run.id,
    seal,
    version: 2,
    statusCode: 'posted',
    items,
    ...counts,
    createdAt: at(-20, 10, 0),
    submittedAt: at(-20, 10, 0),
    postingBatchId: 'pb-06-2',
    submittedByUserId: 'u-07',
  });
  posted.firstReviewedByUserId = 'u-09';
  posted.finalReviewedByUserId = 'u-01';
  // 更正只改分类时长，人员结果与 v2 相同。
  const corrected = buildVersion(activity, {
    id: 'sv-06-3',
    runId: state.run.id,
    seal,
    version: 3,
    statusCode: 'posted',
    items,
    ...counts,
    createdAt: at(-18, 11, 0),
    submittedAt: at(-18, 11, 0),
    priorVersionId: posted.id,
    postingBatchId: 'pb-06-3',
    submittedByUserId: 'u-07',
  });
  corrected.finalReviewedByUserId = 'u-01';
  state.versions.push(draft, posted, corrected);
  state.items[draft.id] = items;
  state.items[posted.id] = items.map((item) => ({ ...item }));
  state.items[corrected.id] = items.map((item) => ({ ...item }));
  const closedAt = at(-18, 12, 0);
  state.closure = {
    id: 'cl-06-1',
    revision: 1,
    statusCode: 'active',
    settlementVersionId: corrected.id,
    postingBatchId: 'pb-06-3',
    closedAt,
    archiveWaitingUntil: new Date(
      Date.parse(closedAt) + activity.archiveWaitingDays * 24 * 3600_000,
    ).toISOString(),
  };
  // 两张开放中的更正申请（待审 / 已退回）让 run 停在 correction_open；关账仍然生效。
  state.run.statusCode = 'correction_open';
  state.run.currentDraftVersion = 1;
  state.run.currentSubmittedVersion = 3;
  state.run.currentPostedVersion = 3;
  state.run.currentClosureRevision = 1;
  state.gaps = settlementGaps(db, activity, state);
}

export function seedSettlement(db: MockDb): void {
  seedSubmitted(db);
  seedClosed(db);
}
