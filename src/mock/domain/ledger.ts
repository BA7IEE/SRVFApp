import { beijingDay } from '@/lib/format';
import { hash } from '../kit';
import type { MockDb, MockLedgerEntry, MockTimeProofItem } from '../types';

/**
 * 我的参与账本 + 时长证明的唯一推导入口。
 *
 * 账本不是独立的事实：它由「已入账的结算版本」和「已提交的更正账本」推导。
 * 结算 / 时长域的 handler 在入账或更正提交后调用 rebuildLedger(db)；
 * 账本域的 handler 只读 db.ledger / db.timeProof（读前也可调用一次，幂等）。
 *
 * 分录类型是后端的四值闭集：service_credit / contribution_credit / service_reversal / contribution_reversal。
 * 时长证明：有时长结算（submitted）走分类账本；否则退回旧链的结算认定时长。
 */

export const LEDGER_CUTOVER = {
  proofVersion: 1,
  cutoverReceiptId: 'cutover-2026-01',
  /** 分类时长账本的上线切点（UTC）。早于它的时长只有旧链认定。 */
  cutoverAt: '2025-12-31T16:00:00.000Z',
} as const;

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function latest<T>(items: T[], key: (item: T) => number): T | undefined {
  return items.reduce<T | undefined>((best, item) => (!best || key(item) > key(best) ? item : best), undefined);
}

/** 全量重算 db.ledger 与 db.timeProof。 */
export function rebuildLedger(db: MockDb): void {
  const ledger: MockLedgerEntry[] = [];
  const proof: MockTimeProofItem[] = [];

  for (const activity of db.activities) {
    const settlement = db.settlement[activity.id];
    if (!settlement) continue;
    const posted = latest(
      settlement.versions.filter((version) => version.statusCode === 'posted'),
      (version) => version.version,
    );
    if (!posted) continue;
    const time = db.timeSettlement[activity.id];
    const batch = posted.postingBatchId ?? `pb-${posted.id}`;
    const items = settlement.items[posted.id] ?? [];
    const dateOf = (sessionId: string) => {
      const session = db.sessions.find((candidate) => candidate.id === sessionId);
      return beijingDay(session?.startAt ?? activity.startAt);
    };
    const participationOf = (identityId: string) => db.participations.find((candidate) => candidate.id === identityId);

    // ── 结算入账：服务时长与贡献分各一行 ──
    for (const item of items) {
      if (item.decisionCode !== 'determined') continue;
      const date = dateOf(item.sessionId);
      const base = {
        memberId: item.memberId,
        activityId: activity.id,
        sessionId: item.sessionId,
        participationIdentityId: item.identityId,
        ledgerDate: date,
      };
      const hours = item.recognizedServiceHours ?? 0;
      if (hours !== 0) {
        ledger.push({
          ...base,
          entryKey: `${batch}:${item.identityId}:${date}:service_credit`,
          entryTypeCode: 'service_credit',
          serviceHoursDelta: round4(hours),
          recognizedPointsDelta: 0,
          creditedPointsDelta: 0,
          cappedOutPointsDelta: 0,
        });
      }
      const points = item.recognizedContributionPoints ?? 0;
      if (points !== 0) {
        ledger.push({
          ...base,
          entryKey: `${batch}:${item.identityId}:${date}:contribution_credit`,
          entryTypeCode: 'contribution_credit',
          serviceHoursDelta: 0,
          recognizedPointsDelta: points,
          creditedPointsDelta: points,
          cappedOutPointsDelta: 0,
        });
      }
    }

    // ── 更正账本：冲销为负、补记为正 ──
    const report = time?.correctionLedgers[posted.id];
    if (report) {
      for (const entry of report.entries) {
        const participation = participationOf(entry.participationIdentityId);
        if (!participation || entry.secondsDelta === 0) continue;
        const date = dateOf(participation.sessionId);
        const typeCode = entry.entryTypeCode === 'reversal' ? 'service_reversal' : 'service_credit';
        ledger.push({
          entryKey: `${report.postingBatchId}:${entry.id}:${date}:${typeCode}`,
          memberId: participation.memberId,
          activityId: activity.id,
          sessionId: participation.sessionId,
          participationIdentityId: participation.id,
          ledgerDate: date,
          entryTypeCode: typeCode,
          serviceHoursDelta: round4(entry.secondsDelta / 3600),
          recognizedPointsDelta: 0,
          creditedPointsDelta: 0,
          cappedOutPointsDelta: 0,
        });
        proof.push({
          memberId: participation.memberId,
          ledgerDate: date,
          activityId: activity.id,
          rootManifestId: null,
          participationIdentityId: participation.id,
          sourceCategoryCode: entry.categoryCode,
          sourceEntryId: entry.id,
          latestCorrectionManifestId: report.manifestId,
          sourceMode: 'classified_time_ledger',
          recognizedSeconds: entry.secondsDelta,
        });
      }
    }

    // ── 时长证明 ──
    const timeRevision = time
      ? latest(
          time.revisions.filter((revision) => revision.kindCode === 'submitted' && revision.settlementVersionId === posted.id),
          (revision) => revision.revision,
        )
      : undefined;
    if (timeRevision) {
      const buckets = time?.buckets[timeRevision.timeRevisionId] ?? [];
      const correctedIdentities = new Set(report?.entries.map((entry) => entry.participationIdentityId) ?? []);
      for (const entry of time?.ledger[timeRevision.timeRevisionId] ?? []) {
        const participation = participationOf(entry.participationIdentityId);
        const bucket = buckets.find((candidate) => candidate.bucketId === entry.bucketId);
        if (!participation || !bucket) continue;
        proof.push({
          memberId: participation.memberId,
          ledgerDate: dateOf(participation.sessionId),
          activityId: activity.id,
          rootManifestId: timeRevision.manifestId,
          participationIdentityId: participation.id,
          sourceCategoryCode: entry.categoryCode,
          sourceEntryId: entry.id,
          latestCorrectionManifestId: correctedIdentities.has(participation.id) ? (report?.manifestId ?? null) : null,
          sourceMode: 'classified_time_ledger',
          recognizedSeconds: entry.recognizedSeconds,
        });
      }
    } else {
      for (const item of items) {
        const hours = item.recognizedServiceHours ?? 0;
        if (item.decisionCode !== 'determined' || hours <= 0) continue;
        proof.push({
          memberId: item.memberId,
          ledgerDate: dateOf(item.sessionId),
          activityId: activity.id,
          rootManifestId: null,
          participationIdentityId: item.identityId,
          sourceCategoryCode: 'legacy_recognized_service',
          sourceEntryId: `${batch}:${item.identityId}:service_credit`,
          latestCorrectionManifestId: null,
          sourceMode: 'legacy_ledger',
          recognizedSeconds: Math.round(hours * 3600),
        });
      }
    }
  }

  db.ledger = ledger;
  db.timeProof = proof;
}

/** 在途（已提交待审核）的认定合计：最新 submitted 且尚未 posted 的结算版本。 */
export function inFlightTotals(db: MockDb, memberId: string): { serviceHours: number; contributionPoints: number } {
  let serviceHours = 0;
  let contributionPoints = 0;
  for (const activity of db.activities) {
    const settlement = db.settlement[activity.id];
    if (!settlement) continue;
    const submitted = latest(
      settlement.versions.filter((version) => version.statusCode === 'submitted'),
      (version) => version.version,
    );
    if (!submitted) continue;
    for (const item of settlement.items[submitted.id] ?? []) {
      if (item.memberId !== memberId || item.decisionCode !== 'determined') continue;
      serviceHours += item.recognizedServiceHours ?? 0;
      contributionPoints += item.recognizedContributionPoints ?? 0;
    }
  }
  return { serviceHours: round4(serviceHours), contributionPoints: round4(contributionPoints) };
}

/** 证明集合摘要：分项按 (member, date, activity, identity, category) 聚合后的稳定哈希。 */
export function proofSetHash(db: MockDb, memberId: string, dateFrom: string, dateTo: string): string {
  const rows = db.timeProof
    .filter((item) => item.memberId === memberId && item.ledgerDate >= dateFrom && item.ledgerDate <= dateTo)
    .map((item) => `${item.ledgerDate}|${item.activityId}|${item.participationIdentityId}|${item.sourceCategoryCode}|${item.recognizedSeconds}`)
    .sort();
  return hash(rows.length, rows.join('\n'));
}
