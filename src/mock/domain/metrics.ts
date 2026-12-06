import { hash } from '../kit';
import type { MockDb } from '../types';
import { buildSegments, type ServiceSegment } from './segments';

/**
 * 系统指标候选的参与来源：服务段（签到 → 签退构成的事实）。
 * 与后端 activity-metric-candidate-source.query.ts 的口径一致：
 * 只读已完成的参与事实，不接受请求侧传入的成员、时段或数值。
 */
export interface MetricSource {
  segments: ServiceSegment[];
  /** 来源是否完整闭合：还有未签退或有异常的服务段时不能计算。 */
  complete: boolean;
  /** 来源摘要：候选的 fresh / stale 判定依据。 */
  digest: string;
}

/** 单次计算的来源上限（后端 20195）。 */
export const METRIC_SOURCE_LIMIT = 5000;

export function readMetricSource(db: MockDb, activityId: string): MetricSource {
  const segments = buildSegments(db, activityId).filter((segment) => segment.status !== 'voided');
  const digest = hash(
    segments
      .map(
        (segment) =>
          `${segment.id}|${segment.checkInAt}|${segment.checkOutAt ?? ''}|${segment.status}|${segment.durationSeconds}`,
      )
      .join('\n'),
  );
  return {
    segments,
    complete: segments.every((segment) => segment.status !== 'open' && segment.anomalies.length === 0),
    digest,
  };
}

/** actual_participant_count_v1：有有效服务段的队员数（去重）。 */
export function actualParticipantCount(source: MetricSource): number {
  return new Set(
    source.segments.filter((segment) => segment.status === 'closed_valid').map((segment) => segment.memberId),
  ).size;
}

/**
 * actual_participation_hours_v1：有效服务段时长合计。
 * 按毫秒 HALF_UP 到 scale 位，再去掉尾零，得到后端要求的规范小数字符串。
 */
export function actualParticipationHours(source: MetricSource, scale: number): string {
  const milliseconds = source.segments
    .filter((segment) => segment.status === 'closed_valid')
    .reduce((sum, segment) => sum + segment.durationSeconds * 1000, 0);
  const factor = 10 ** scale;
  const scaled = Math.floor((milliseconds * factor + 1_800_000) / 3_600_000);
  const whole = Math.floor(scaled / factor);
  const fraction = String(scaled % factor)
    .padStart(scale, '0')
    .replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}
