import type {
  AppActivityTimeCorrectionDetailDto,
  AppActivityTimeCorrectionSourceDto,
  AppTimeSettlementManualSliceDto,
} from '@/api/generated/app/types';

type Slice = AppTimeSettlementManualSliceDto;
type Source = AppActivityTimeCorrectionSourceDto;
type Category = Slice['categoryCode'];

export interface CorrectionEntry {
  id: string;
  identityId: string;
  categoryCode: Category;
  effectiveSeconds: number;
}

export interface SegmentBase {
  activityId: string;
  identityId: string;
  baseVersionId: string;
  baseHash: string;
  entries: CorrectionEntry[];
}

export interface SegmentEdit {
  checkInAt: string;
  checkOutAt: string;
  slices: Slice[];
}

type SourcePage = { page: number; pageSize: number; total: number; items: Source[] };
const categories: Category[] = ['volunteer_service', 'training', 'organization', 'non_creditable'];
const nonempty = (s: unknown): s is string => typeof s === 'string' && s.trim().length > 0;
const unique = (ids: string[]) => ids.every(nonempty) && ids.length === new Set(ids).size;
const validInstant = (s: string) =>
  nonempty(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;

// datetime-local 使用活动所在地的北京时间，保持原记录的秒和毫秒。
export function beijingInput(iso: string) {
  if (!validInstant(iso)) return '';
  return new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(0, 23);
}
export function fromBeijingInput(value: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?$/.test(value)) return '';
  const parsed = Date.parse(value + '+08:00');
  if (!Number.isFinite(parsed)) return '';
  const iso = new Date(parsed).toISOString();
  return beijingInput(iso).startsWith(value) ? iso : '';
}
export const prettyInstant = (iso: string) => beijingInput(iso).replace('T', ' ').replace(/\.000$/, '');

export function originalEdit(source: Source): SegmentEdit {
  return {
    checkInAt: source.checkInAt,
    checkOutAt: source.checkOutAt,
    slices: source.allocation.slices.map(({ categoryCode, startAt, endAt }) => ({
      categoryCode,
      startAt,
      endAt,
    })),
  };
}

export function editBoundary(source: Source, draft: SegmentEdit, field: 'checkInAt' | 'checkOutAt', value: string) {
  const slices = draft.slices.map((row, index) => {
    if (field === 'checkInAt' && index === 0 &&
        (source.allocation.recognitionModeCode === 'automatic' || row.startAt === draft.checkInAt)) {
      return { ...row, startAt: value };
    }
    if (field === 'checkOutAt' && index === draft.slices.length - 1 &&
        (source.allocation.recognitionModeCode === 'automatic' || row.endAt === draft.checkOutAt)) {
      return { ...row, endAt: value };
    }
    return row;
  });
  return { ...draft, [field]: value, slices };
}

function checkEdit(source: Source, edit: SegmentEdit): string {
  const { allocation: a } = source;
  const { checkInAt: start, checkOutAt: end, slices } = edit;
  if (!validInstant(start) || !validInstant(end) || start >= end) return '签退时间必须晚于签到时间。';
  const hundredths = Math.round((Date.parse(end) - Date.parse(start)) / 36000);
  if (hundredths < 1 || hundredths > 2400) return '时段长度超出可更正范围，请核对起止时间。';
  if (start < a.effectiveFrom || (a.effectiveUntil !== null && end > a.effectiveUntil)) {
    return '更正后的时段超出原时长规则的有效期。';
  }
  if (!slices.length || slices.length > 500) return '分配记录不完整。';
  if (!a.policy.allowSplit || a.recognitionModeCode === 'automatic') {
    if (slices.length !== 1 || slices[0].startAt !== start || slices[0].endAt !== end ||
        (a.recognitionModeCode === 'automatic' && slices[0].categoryCode !== a.slices[0].categoryCode)) {
      return '该时段必须按原政策整段认定。';
    }
  }
  let previous = start;
  for (const slice of slices) {
    if (!categories.includes(slice.categoryCode) || !validInstant(slice.startAt) ||
        !validInstant(slice.endAt) || slice.startAt < previous || slice.endAt > end ||
        slice.startAt >= slice.endAt) return '分配应在对应时段内，按时间排列且不能重叠。';
    previous = slice.endAt;
  }
  return '';
}

// 先按参与身份和分类汇总所有时段，再按服务端政策向下取整。其他人的账本保持原数。
function totals(rows: SegmentEdit[], quantumSeconds: number) {
  const result = new Map<Category, number>();
  for (const key of categories) {
    let milliseconds = 0;
    for (const row of rows) {
      for (const slice of row.slices) {
        if (slice.categoryCode === key) milliseconds += Date.parse(slice.endAt) - Date.parse(slice.startAt);
      }
    }
    result.set(key, Math.floor(milliseconds / (quantumSeconds * 1000)) * quantumSeconds);
  }
  return result;
}

export function segmentContext(base: SegmentBase, pages: SourcePage[] | undefined) {
  const { activityId, identityId, baseVersionId, baseHash, entries } = base;
  const first = pages?.[0];
  if (!pages || !first || !first.total || first.total > 10000 || first.pageSize < 1 ||
      !identityId || !baseVersionId || !activityId || !/^[a-f0-9]{64}$/.test(baseHash) ||
      pages.length !== Math.ceil(first.total / first.pageSize) ||
      pages.some((p, index) => p.page !== index + 1 || p.pageSize !== first.pageSize ||
        p.total !== first.total || !Array.isArray(p.items) ||
        p.items.length !== Math.min(first.pageSize, first.total - index * first.pageSize))) return null;
  const sources = pages.flatMap(p => p.items);
  const roots = entries.filter(entry => entry.identityId === identityId);
  if (roots.length !== categories.length || !categories.every(c => roots.some(e => e.categoryCode === c)) ||
      entries.length > 8000 || !unique(entries.map(e => e.id)) ||
      entries.some(e => !Number.isSafeInteger(e.effectiveSeconds) || e.effectiveSeconds < 0) ||
      !unique(sources.map(s => s?.segmentKey)) || !unique(sources.map(s => s.allocation?.sourceSegmentId)) ||
      !unique(sources.map(s => s.allocation?.allocationRevisionId))) return null;
  const quantum = sources[0].allocation.policy?.rounding?.quantumSeconds;
  if (!Number.isInteger(quantum) || quantum < 1 || sources.some(source => {
    const a = source.allocation;
    return source.baseSettlementVersionId !== baseVersionId || a.activityId !== activityId ||
      a.participationIdentityId !== identityId || !Number.isInteger(a.revision) || a.revision < 1 ||
      !Number.isInteger(a.sourceSegmentRevision) || a.sourceSegmentRevision < 1 ||
      !nonempty(a.policyVersionId) || !validInstant(a.effectiveFrom) ||
      (a.effectiveUntil !== null && !validInstant(a.effectiveUntil)) ||
      a.policy?.rounding?.mode !== 'floor' || a.policy.rounding.quantumSeconds !== quantum ||
      !Array.isArray(a.slices) || a.slices.length !== a.sliceCount ||
      a.slices.some(s => s?.intervalKindCode !== 'service_segment') ||
      !Array.isArray(a.evidence) || a.evidence.length > 20 || !unique(a.evidence.map(e => e?.attachmentId)) ||
      (a.recognitionModeCode === 'manual' ? !a.policy.manualAdjustment?.enabled || !nonempty(a.manualReason)
        : a.recognitionModeCode !== 'automatic' || a.manualReason !== null) ||
      !!checkEdit(source, originalEdit(source));
  })) return null;
  const original = sources.map(originalEdit);
  const before = totals(original, quantum);
  if (roots.some(root => before.get(root.categoryCode) !== root.effectiveSeconds)) return null;
  return { ...base, sources, roots, original, quantum };
}
export type SegmentContext = NonNullable<ReturnType<typeof segmentContext>>;

const equalEdit = (a: SegmentEdit, b: SegmentEdit) => a.checkInAt === b.checkInAt &&
  a.checkOutAt === b.checkOutAt && a.slices.length === b.slices.length &&
  a.slices.every((s, i) => s.categoryCode === b.slices[i].categoryCode &&
    s.startAt === b.slices[i].startAt && s.endAt === b.slices[i].endAt);

export function planSegments(context: SegmentContext, edits: SegmentEdit[], reason: string) {
  const { identityId, baseVersionId, baseHash, sources, original, entries, quantum } = context;
  if (edits.length !== sources.length || !edits.length) return { error: '请重新核对全部时段。' } as const;
  for (const [i, edit] of edits.entries()) {
    const error = checkEdit(sources[i], edit);
    if (error) return { error: `第 ${i + 1} 段 · ${error}` } as const;
  }
  const ordered = [...edits].sort((a, b) => a.checkInAt.localeCompare(b.checkInAt));
  if (ordered.some((edit,i) => i > 0 && ordered[i-1].checkOutAt > edit.checkInAt)) {
    return { error: '同一场次的时段不能重叠。' } as const;
  }
  const changes = edits.flatMap((edit, i) => equalEdit(edit, original[i]) ? [] : [{ i, edit, source: sources[i] }]);
  if (!changes.length) return { error: '请先修改需要更正的时段。' } as const;
  const after = totals(edits, quantum);
  const requestedChangeJson = {
    schemaVersion: 3,
    results: [],
    segments: changes.map(({ edit, source }) => ({
      participationIdentityId: identityId,
      segmentKey: source.segmentKey,
      checkInAt: edit.checkInAt,
      checkOutAt: edit.checkOutAt,
      resultCode: 'valid',
      serviceHours: (Math.round((Date.parse(edit.checkOutAt) - Date.parse(edit.checkInAt)) / 36000) / 100).toFixed(2),
    })),
    allocations: changes.map(({ edit, source: { segmentKey, allocation: a } }) => ({
      participationIdentityId: identityId,
      segmentKey,
      baseSegmentRevisionId: a.sourceSegmentId,
      baseAllocationRevisionId: a.allocationRevisionId,
      recognitionModeCode: a.recognitionModeCode,
      manualReason: a.manualReason,
      slices: a.recognitionModeCode === 'automatic' ? [] : edit.slices,
      evidenceAttachmentIds: a.evidence.map(e => e.attachmentId).sort((x,y) => x.localeCompare(y)),
    })).sort((a,b) => a.segmentKey.localeCompare(b.segmentKey)),
    timeCorrection: {
      baseSettlementVersionId: baseVersionId, baseTimeLedgerHash: baseHash, reason: reason.trim(),
      items: entries.map(e => ({
        rootEntryId: e.id,
        recognizedSeconds: e.identityId === identityId ? after.get(e.categoryCode)! : e.effectiveSeconds,
      })).sort((a,b) => a.rootEntryId < b.rootEntryId ? -1 : a.rootEntryId > b.rootEntryId ? 1 : 0),
    },
  };
  return { changes, after, requestedChangeJson } as const;
}

type Data = Record<string, unknown>;
function object(v: unknown): v is Data {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
// Compare the complete server snapshot, including facts which do not change the rounded minutes.
function matches(expected: unknown, supplied: unknown): boolean {
  if (Array.isArray(expected)) return Array.isArray(supplied) && expected.length === supplied.length &&
    expected.every((x,i) => matches(x,supplied[i]));
  if (object(expected)) return object(supplied) && Object.keys(expected).length === Object.keys(supplied).length &&
    Object.keys(expected).every(k => matches(expected[k],supplied[k]));
  return expected === supplied;
}
export function verifySegments(context: SegmentContext, doc: AppActivityTimeCorrectionDetailDto) {
  const payload = doc.requestedChangeJson;
  if (doc.baseSettlementVersionId !== context.baseVersionId || doc.requestTypeCode !== 'time' ||
      doc.participationIdentityId !== context.identityId || !payload || payload.schemaVersion !== 3 ||
      !Array.isArray(payload.segments) || !payload.segments.length || !Array.isArray(payload.allocations) ||
      payload.allocations.length !== payload.segments.length || !object(payload.timeCorrection) ||
      !nonempty(payload.timeCorrection.reason) || payload.timeCorrection.reason.length > 500) return null;
  const indexes = new Map(context.sources.map((s,i) => [s.segmentKey,i]));
  const allocations = new Map(payload.allocations.filter(object).map(a => [a.segmentKey,a]));
  const edits = context.original.slice();
  for (const segment of payload.segments) {
    if (!object(segment) || !nonempty(segment.segmentKey) || !validInstant(String(segment.checkInAt)) ||
        !validInstant(String(segment.checkOutAt))) return null;
    const index = indexes.get(segment.segmentKey);
    const a = allocations.get(segment.segmentKey);
    if (index === undefined || !a || !Array.isArray(a.slices)) return null;
    const source = context.sources[index];
    const checkInAt = String(segment.checkInAt), checkOutAt = String(segment.checkOutAt);
    if (source.allocation.recognitionModeCode === 'automatic') {
      edits[index] = editBoundary(source, editBoundary(source, edits[index], 'checkInAt', checkInAt), 'checkOutAt', checkOutAt);
    } else {
      if (!a.slices.every(object)) return null;
      const slices = a.slices.map(s => ({
        categoryCode: s.categoryCode as Category, startAt: String(s.startAt), endAt: String(s.endAt),
      }));
      edits[index] = { checkInAt, checkOutAt, slices };
    }
  }
  const plan = planSegments(context, edits, payload.timeCorrection.reason);
  if (!plan.requestedChangeJson || !matches(plan.requestedChangeJson,payload)) return null;
  return { edits, plan, changeReason: payload.timeCorrection.reason };
}
