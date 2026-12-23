import { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type {
  AppParticipationTimeProofItemDto,
  AppParticipationTimeProofResponseDto,
} from '@/api/generated/app/types';
import { useMe } from '@/auth/session';
import { cn } from '@/lib/cn';
import { bj, fmtDate, fmtDateTime, fmtDecimal, fmtDuration, fmtNumber, shortId } from '@/lib/format';
import { useCopyToClipboard } from '@/lib/hooks';
import { SOURCE_CATEGORY, TIME_CATEGORY_COLOR, TIME_CATEGORY_ORDER, labelOf } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  HeroFigure,
  Input,
  List,
  LoadMore,
  Section,
  Segmented,
  SegmentedBar,
  Skeleton,
  SkeletonList,
  Tag,
  TopBar,
  toast,
  type BarSegment,
} from '@/ui';
import { isValidProofRange, useActivityTitles, useTimeProof } from './api';

type Preset = 'this-year' | 'last-year' | 'last-12-months' | 'custom';

const CATEGORY_KEYS = [...TIME_CATEGORY_ORDER, 'legacy_recognized_service'] as const;
const PRESETS: { value: Preset; label: string; disabled?: boolean }[] = [
  { value: 'this-year', label: '本年' },
  { value: 'last-year', label: '去年' },
  { value: 'last-12-months', label: '近 12 个月' },
  { value: 'custom', label: '自定义', disabled: true },
];

function rangeOf(preset: Exclude<Preset, 'custom'>): { from: string; to: string } {
  const now = bj();
  if (preset === 'this-year') return { from: `${now.year()}-01-01`, to: now.format('YYYY-MM-DD') };
  if (preset === 'last-year') return { from: `${now.year() - 1}-01-01`, to: `${now.year() - 1}-12-31` };
  return { from: now.subtract(1, 'year').add(1, 'day').format('YYYY-MM-DD'), to: now.format('YYYY-MM-DD') };
}

function categorySegments(proof: AppParticipationTimeProofResponseDto): BarSegment[] {
  const seconds: Record<string, number> = {
    volunteer_service: proof.volunteerServiceSeconds,
    training: proof.trainingSeconds,
    organization: proof.organizationSeconds,
    non_creditable: proof.nonCreditableSeconds,
    legacy_recognized_service: proof.legacyRecognizedSeconds,
  };
  return CATEGORY_KEYS.map((key) => ({
    key,
    label: labelOf(SOURCE_CATEGORY, key),
    value: seconds[key] / 3600,
    color: TIME_CATEGORY_COLOR[key],
  }));
}

function rangeError(from: string, to: string): string | undefined {
  if (!from || !to) return '请选择开始和结束日期';
  if (from > to) return '开始日期不能晚于结束日期';
  if (!isValidProofRange(from, to)) return '一次最多查询 366 天，请缩短范围';
  return undefined;
}

/** 文字版证明：给队员复制后发给别人核对。 */
function proofText(proof: AppParticipationTimeProofResponseDto, name: string, memberNo: string): string {
  const hours = (seconds: number) => fmtDecimal(seconds / 3600);
  return [
    '深圳公益救援队 · 参与时长汇总',
    `队员：${name || '—'}${memberNo ? `（${memberNo}）` : ''}`,
    `范围：${proof.dateFrom} 至 ${proof.dateTo}`,
    `可计入服务时长：${hours(proof.eligibleServiceSeconds)} 小时`,
    `志愿服务 ${hours(proof.volunteerServiceSeconds)} 小时 · 培训 ${hours(proof.trainingSeconds)} 小时 · 组织 ${hours(proof.organizationSeconds)} 小时 · 不计分 ${hours(proof.nonCreditableSeconds)} 小时 · 常规认定服务 ${hours(proof.legacyRecognizedSeconds)} 小时`,
    `分项 ${proof.total} 条`,
    `生成时间：${fmtDateTime(proof.asOf)}（北京时间）`,
    `说明：从 ${fmtDate(proof.cutoverAt)} 起按类别统计时长。本汇总仅供核对，不作为对外证明。`,
  ].join('\n');
}

function ProofItemRow({ item, title }: { item: AppParticipationTimeProofItemDto; title: string }) {
  const negative = item.recognizedSeconds < 0;
  return (
    <div className="flex items-center gap-3 px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="truncate text-base text-ink">{title}</div>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-2">
          <span className="tabular">{item.ledgerDate}</span>
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden
              className="size-2 rounded-[2px]"
              style={{ background: TIME_CATEGORY_COLOR[item.sourceCategoryCode] }}
            />
            {labelOf(SOURCE_CATEGORY, item.sourceCategoryCode)}
          </span>
          {item.latestCorrectionManifestId && <Tag>更正</Tag>}
        </div>
      </div>
      <div className="shrink-0 text-right tabular">
        <div className={cn('text-md font-semibold', negative ? 'text-danger-ink' : 'text-ink')}>
          {negative ? '−' : ''}
          {fmtDuration(Math.abs(item.recognizedSeconds))}
        </div>
        <div className="text-xs text-ink-3">认定 {fmtNumber(item.recognizedSeconds)} 秒</div>
      </div>
    </div>
  );
}

export default function TimeProofPage() {
  const me = useMe();
  const [preset, setPreset] = useState<Preset>('this-year');
  const [applied, setApplied] = useState(() => rangeOf('this-year'));
  const [draft, setDraft] = useState(applied);
  const proof = useTimeProof(applied.from, applied.to);
  const titles = useActivityTitles();
  const { copied, copy } = useCopyToClipboard();

  const titleOf = useMemo(
    () => new Map((titles.data ?? []).map((item) => [item.activityId, item.activityTitle])),
    [titles.data],
  );
  const error = rangeError(draft.from, draft.to);
  const summary = proof.data?.pages[0];
  const items = useMemo(() => proof.data?.pages.flatMap((page) => page.items) ?? [], [proof.data]);

  const choosePreset = (value: Preset) => {
    if (value === 'custom') return;
    const range = rangeOf(value);
    setPreset(value);
    setDraft(range);
    setApplied(range);
  };
  const applyDraft = () => {
    if (error) return;
    setApplied(draft);
  };
  const copyText = async (text: string) => {
    const ok = await copy(text);
    if (!ok) toast.error('复制失败', '浏览器不允许写入剪贴板，请手动选择文字复制');
  };

  return (
    <div className="space-y-6">
      <TopBar title="时长明细" back="/ledger" />

      <div className="px-4">
        <Card>
          <Segmented
            options={PRESETS}
            value={preset}
            onChange={choosePreset}
            ariaLabel="日期范围"
            className="max-[360px]:grid-flow-row max-[360px]:grid-cols-2 min-[360px]:grid-cols-[1fr_1fr_1.6fr_1fr]"
          />
          <div className="mt-3 grid gap-3 min-[390px]:grid-cols-2">
            <Field label="开始日期" htmlFor="proof-from">
              <Input
                id="proof-from"
                type="date"
                value={draft.from}
                onChange={(event) => {
                  setPreset('custom');
                  setDraft((value) => ({ ...value, from: event.target.value }));
                }}
              />
            </Field>
            <Field label="结束日期" htmlFor="proof-to">
              <Input
                id="proof-to"
                type="date"
                value={draft.to}
                onChange={(event) => {
                  setPreset('custom');
                  setDraft((value) => ({ ...value, to: event.target.value }));
                }}
              />
            </Field>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-ink-2">{error ?? `当前范围 ${applied.from} 至 ${applied.to}`}</p>
            <Button
              variant="secondary"
              size="sm"
              className="grow sm:grow-0"
              onClick={applyDraft}
              disabled={!!error || (draft.from === applied.from && draft.to === applied.to)}
            >
              应用范围
            </Button>
          </div>
        </Card>
      </div>

      <Section title="汇总">
        <Card>
          {proof.isPending ? (
            <div className="space-y-3">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-12 w-44" />
              <Skeleton className="h-2 w-full" />
              <Skeleton className="h-3 w-2/3" />
            </div>
          ) : proof.isError ? (
            <ErrorState
              title="时长明细加载失败"
              error={proof.error}
              onRetry={() => void proof.refetch()}
              className="py-6"
            />
          ) : !summary || summary.total === 0 ? (
            <EmptyState
              title="这段时间没有认定时长"
              description="换一个日期范围，或等活动结算入账后再来查看。"
              className="py-8"
            />
          ) : (
            <>
              <HeroFigure
                label="可计入服务时长"
                value={fmtDecimal(summary.eligibleServiceSeconds / 3600)}
                unit="小时"
                caption={`常规认定服务 + 志愿服务，共 ${summary.total} 条分项`}
              />
              <div className="mt-4 border-t border-hairline pt-4">
                <SegmentedBar
                  segments={categorySegments(summary)}
                  formatValue={(value) => `${fmtDecimal(value)} 小时`}
                  ariaLabel="分类时长构成"
                />
                <ul className="mt-3 divide-y divide-hairline">
                  {categorySegments(summary).map((segment) => (
                    <li key={segment.key} className="flex items-center justify-between py-2 text-sm">
                      <span className="flex items-center gap-2 text-ink-2">
                        <span
                          aria-hidden
                          className="size-2 rounded-[2px]"
                          style={{ background: segment.color }}
                        />
                        {segment.label}
                      </span>
                      <span className="text-ink tabular">{fmtDecimal(segment.value)} 小时</span>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}
        </Card>
      </Section>

      {summary && summary.total > 0 && (
        <Section title="时长汇总" hint="仅供核对，不作为对外证明">
          <Card>
            <p className="mt-1 text-sm text-ink-2">数据截至 {fmtDateTime(summary.asOf)}（北京时间）</p>
            <div className="mt-4 flex flex-col gap-2">
              <Button
                variant="primary"
                block
                icon={copied ? <Check size={17} /> : <Copy size={17} />}
                onClick={() =>
                  void copyText(proofText(summary, asText(me?.realName) ?? '', asText(me?.memberNo) ?? ''))
                }
              >
                {copied ? '已复制文字汇总' : '复制文字汇总'}
              </Button>
            </div>
          </Card>
        </Section>
      )}

      <Section title="分项" hint="按日期从早到晚排列。标有「更正」的是后来调整的记录。">
        {proof.isPending ? (
          <SkeletonList rows={4} />
        ) : proof.isError ? (
          <ErrorState title="分项加载失败" error={proof.error} onRetry={() => void proof.refetch()} />
        ) : items.length === 0 ? (
          <Card>
            <EmptyState title="这段时间没有分项" description="换一个日期范围再试。" className="py-8" />
          </Card>
        ) : (
          <>
            <List>
              {items.map((item) => (
                <ProofItemRow
                  key={`${item.sourceEntryId}|${item.ledgerDate}`}
                  item={item}
                  title={titleOf.get(item.activityId)?.trim() || '活动名称暂不可用'}
                />
              ))}
            </List>
            <LoadMore
              loading={proof.isFetchingNextPage}
              hasMore={proof.hasNextPage}
              onClick={() => void proof.fetchNextPage()}
              endLabel={`已显示全部 ${summary?.total ?? items.length} 条分项`}
            />
          </>
        )}
      </Section>

      {summary && (
        <Section title="时长怎么算">
          <Card className="space-y-2 text-sm text-ink-2">
            <p>
              从 {fmtDate(summary.cutoverAt)}（北京时间）起，按类别统计时长。
            </p>
            <p>未分类结算按「常规认定服务」计入。分类结算区分志愿服务、培训、组织和不计分时长。</p>
            <p>服务时长合计为常规认定服务与志愿服务之和。培训、组织与不计分时长单独列示。</p>
            <p>更正时扣回的时长显示为负数，合计时会自动扣减。</p>
            <details>
              <summary className="cursor-pointer py-3">核对用技术信息</summary>
              <div className="space-y-2 wrap-anywhere">
                <p>数据摘要：{shortId(summary.proofSetHash, 8, 6)}</p>
                <p>数据版本：第 {summary.proofVersion} 版</p>
                <p>启用记录：{summary.cutoverReceiptId}</p>
                <Button variant="secondary" block onClick={() => void copyText(summary.proofSetHash)}>
                  复制完整摘要
                </Button>
              </div>
            </details>
          </Card>
        </Section>
      )}
    </div>
  );
}
