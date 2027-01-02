import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Circle, CircleSlash } from 'lucide-react';
import { api } from '@/api/client';
import { isApiError } from '@/api/errors';
import { getSettings, useSettings } from '@/api/settings';
import type { AppGateStatusDto, AppTeamJoinApplicationDto } from '@/api/generated/app/types';
import { useAppMutation } from '@/lib/query';
import { asBoolean, asText } from '@/lib/nullable';
import { fmtDate, fmtDecimal } from '@/lib/format';
import { labelOf, toneOf } from '@/lib/labels';
import {
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  HeroFigure,
  KeyValue,
  List,
  Meter,
  Section,
  Skeleton,
  StatusBadge,
  TopBar,
} from '@/ui';
import {
  meKeys,
  organizationName,
  TEAM_JOIN_CONTRIBUTION_THRESHOLD,
  TEAM_JOIN_ELIMINATION,
  TEAM_JOIN_GATE,
  TEAM_JOIN_GATE_VALIDITY,
  TEAM_JOIN_ORGANIZATIONS,
  TEAM_JOIN_STATUS,
  useTeamJoinApplication,
} from './api';

const APPLICATION_NOT_FOUND = 28202;
const LIVE_STATUS_CODES = ['joining', 'pending_evaluation', 'approved'];

interface TargetOption {
  id: string;
  name: string;
  /** 本轮是否开放；发起申请前拿不到开放清单，一律视为可选。 */
  open: boolean;
}

/** 目录 + 本轮开放清单 + 已选部门 的并集：目录里没有的 id 原样回显。 */
function targetOptions(openOrganizationIds: string[], currentIds: string[]): TargetOption[] {
  const open = new Set(openOrganizationIds);
  const ids = [
    ...new Set([
      ...TEAM_JOIN_ORGANIZATIONS.map((organization) => organization.id),
      ...openOrganizationIds,
      ...currentIds,
    ]),
  ];
  return ids.map((id) => ({
    id,
    name: organizationName(id),
    open: openOrganizationIds.length === 0 || open.has(id),
  }));
}

function GateRow({ gate }: { gate: AppGateStatusDto }) {
  const passed = asBoolean(gate.passed);
  const completionDate = asText(gate.completionDate);
  const extendedUntil = asText(gate.extendedUntil);
  const status = gate.satisfied
    ? { tone: 'ok' as const, label: '已满足', icon: <CheckCircle2 size={18} className="text-ok" /> }
    : gate.marked && passed === false
      ? { tone: 'danger' as const, label: '未通过', icon: <CircleSlash size={18} className="text-danger" /> }
      : gate.marked
        ? { tone: 'warn' as const, label: '已过期', icon: <CircleSlash size={18} className="text-warn" /> }
        : { tone: 'neutral' as const, label: '未完成', icon: <Circle size={18} className="text-ink-3" /> };

  return (
    <div className="flex items-start gap-3 px-4 py-3">
      <span className="mt-0.5 shrink-0">{status.icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-base text-ink">{labelOf(TEAM_JOIN_GATE, gate.code)}</span>
          <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
        </div>
        <p className="mt-0.5 text-sm text-ink-2">
          {TEAM_JOIN_GATE_VALIDITY[gate.code] ?? '—'}
          {completionDate && ` · 完成于 ${fmtDate(completionDate)}`}
          {extendedUntil && ` · 延期至 ${fmtDate(extendedUntil)}`}
        </p>
      </div>
    </div>
  );
}

/**
 * 候选部门：发起申请 / 更新候选。
 * 选择状态放在本组件里，父组件用 key 重新挂载来同步服务端的最新值（不用 effect 同步 props）。
 */
function TargetSection({ record }: { record: AppTeamJoinApplicationDto | null }) {
  const queryClient = useQueryClient();
  const source = useSettings((settings) => settings.source);
  const [selected, setSelected] = useState<string[]>(record?.targetOrganizationIds ?? []);
  const maxTargetOrgs = record?.maxTargetOrgs ?? 2;
  const canUpdate = record?.statusCode === 'joining';
  const live = !!record && LIVE_STATUS_CODES.includes(record.statusCode);
  const canSubmit = !live && record?.statusCode !== 'joined';
  // 发起申请时拿不到本轮开放清单（后端没有发起前的轮次查询），只能用前端目录；
  // 已有进行中的申请时，以接口回显的开放清单为准。
  const options = canUpdate
    ? targetOptions(record?.openOrganizationIds ?? [], record?.targetOrganizationIds ?? [])
    : targetOptions([], []);
  const overLimit = selected.length > maxTargetOrgs;
  const full = selected.length >= maxTargetOrgs;
  const unchanged =
    !!record &&
    selected.length === record.targetOrganizationIds.length &&
    selected.every((id) => record.targetOrganizationIds.includes(id));
  const ready = selected.length > 0 && !overLimit;

  const submit = useAppMutation({
    mutationFn: async () => {
      if (getSettings().source === 'real') throw new Error('入队申请暂未开放。');
      return (await api.app.TeamJoinApplicationsAppControllerSubmit({ targetOrganizationIds: selected })).data;
    },
    successMessage: '入队申请已提交',
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: meKeys.teamJoin });
    },
  });
  const update = useAppMutation({
    mutationFn: async () => {
      if (getSettings().source === 'real') throw new Error('入队申请暂未开放。');
      return (
        await api.app.TeamJoinApplicationsAppControllerUpdateTargets(record?.id ?? '', {
          targetOrganizationIds: selected,
        })
      ).data;
    },
    successMessage: '候选部门已更新',
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: meKeys.teamJoin });
    },
  });

  if (source === 'real') {
    return <Section><Card><p className="text-sm text-ink-2">入队申请暂未开放，已有申请可在此查看进度。</p></Card></Section>;
  }

  if (!canSubmit && !canUpdate) {
    return (
      <Section>
        <p className="text-sm text-ink-2">当前状态不能修改候选部门；如有需要请联系管理员。</p>
      </Section>
    );
  }

  return (
    <Section
      title={canUpdate ? '候选部门' : '发起新一轮申请'}
      hint={`最多选择 ${maxTargetOrgs} 个部门；${canUpdate ? '考核中随时可以调整。' : '提交后进入考核。'}`}
    >
      <Card>
        {/* 勾选行连同标签至少 44px 高，单手点得中。 */}
        <div className="space-y-1 [&>label]:min-h-11 [&>label]:items-center">
          {options.map((option) => {
            const checked = selected.includes(option.id);
            return (
              <Checkbox
                key={option.id}
                checked={checked}
                disabled={!checked && (full || !option.open)}
                onChange={(next) =>
                  setSelected(next ? [...selected, option.id] : selected.filter((id) => id !== option.id))
                }
                label={option.name}
                description={option.open ? undefined : '本轮未开放'}
              />
            );
          })}
        </div>
        {overLimit && <p className="mt-3 text-sm text-danger-ink">候选部门超过上限，请先取消多余的选择。</p>}
        <Button
          className="mt-4"
          block
          loading={submit.isPending || update.isPending}
          disabled={!ready || (canUpdate && unchanged)}
          onClick={() => (canUpdate ? update.mutate() : submit.mutate())}
        >
          {canUpdate ? '更新候选部门' : '提交入队申请'}
        </Button>
      </Card>
    </Section>
  );
}

/** 当前这一步要做什么：只复述已有状态与门槛口径，不引入新的业务判断。 */
function nextStep(
  record: AppTeamJoinApplicationDto,
  generalCount: number,
  satisfiedCount: number,
  points: number,
): string {
  switch (record.statusCode) {
    case 'joining': {
      const missing = generalCount - satisfiedCount;
      const gates =
        missing > 0
          ? `还差 ${missing} 项通用门槛，全部满足后进入综合评估。`
          : '通用门槛已全部满足，等待综合评估。';
      const contribution = record.contributionSatisfied
        ? ''
        : `贡献分还差 ${fmtDecimal(Math.max(0, TEAM_JOIN_CONTRIBUTION_THRESHOLD - points))} 分。`;
      return gates + contribution;
    }
    case 'pending_evaluation':
      return '当前等待综合评估结果。';
    case 'approved':
      return '评估已通过，等待入队。';
    case 'joined':
      return '已完成入队。';
    case 'rejected':
      return '本次申请未通过。';
    default:
      return '';
  }
}

export default function TeamJoinPage() {
  const source = useSettings((settings) => settings.source);
  const application = useTeamJoinApplication();
  const record = application.data ?? null;
  const notFound =
    application.isError && isApiError(application.error) && application.error.code === APPLICATION_NOT_FOUND;

  const generalGates = record?.gates.filter((gate) => !gate.professional) ?? [];
  const professionalGates = record?.gates.filter((gate) => gate.professional) ?? [];
  const points = record ? Number(record.contributionPoints) || 0 : 0;
  const satisfiedCount = generalGates.filter((gate) => gate.satisfied).length;
  const selectedOrganizationId = asText(record?.selectedOrganizationId);
  const displayOrganization = (id: string) =>
    source === 'real'
      ? record?.organizationLabels?.find((organization) => organization.id === id)?.name ?? '部门名称暂不可用'
      : organizationName(id);
  const eliminationStage = asText(record?.eliminationStage);
  const evaluationNote = asText(record?.evaluationNote);
  const step = record ? nextStep(record, generalGates.length, satisfiedCount, points) : '';

  return (
    <div>
      <TopBar title="入队申请" back="/me" />

      {application.isPending ? (
        <div className="space-y-3 px-4 pt-4" aria-hidden>
          <Skeleton className="h-36 rounded-card" />
          <Skeleton className="h-44 rounded-card" />
          <Skeleton className="h-40 rounded-card" />
        </div>
      ) : application.isError && !notFound ? (
        <ErrorState
          title="读不到入队进度"
          error={application.error}
          onRetry={() => void application.refetch()}
        />
      ) : (
        <div className="space-y-6 pt-4 pb-8">
          <Section title="当前这一步">
            <Card>
              {record ? (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-md font-semibold text-ink">
                      {record.cycleName}（{record.cycleYear} 年）
                    </h3>
                    <StatusBadge tone={toneOf(TEAM_JOIN_STATUS, record.statusCode)}>
                      {labelOf(TEAM_JOIN_STATUS, record.statusCode)}
                    </StatusBadge>
                  </div>
                  {step && <p className="mt-2 text-base text-ink">{step}</p>}
                  <KeyValue
                    className="mt-3"
                    items={[
                      {
                        label: '提交时间',
                        value: <span className="tabular">{fmtDate(record.createdAt)}</span>,
                      },
                      {
                        label: '候选部门',
                        value: record.targetOrganizationIds.map(displayOrganization).join('、') || '—',
                      },
                      ...(selectedOrganizationId
                        ? [{ label: '入队部门', value: displayOrganization(selectedOrganizationId) }]
                        : []),
                      ...(eliminationStage
                        ? [
                            {
                              label: '淘汰环节',
                              value: (
                                <StatusBadge tone={toneOf(TEAM_JOIN_ELIMINATION, eliminationStage)}>
                                  {labelOf(TEAM_JOIN_ELIMINATION, eliminationStage)}
                                </StatusBadge>
                              ),
                            },
                          ]
                        : []),
                    ]}
                  />
                  {evaluationNote && (
                    <p className="mt-3 border-t border-hairline pt-3 text-sm text-ink-2">{evaluationNote}</p>
                  )}
                </>
              ) : (
                <EmptyState
                  title="还没有入队申请"
                  description={
                    source === 'real'
                      ? '入队申请暂未开放。'
                      : '选择想加入的部门并提交申请，之后可以在这里查看门槛与贡献分进度。'
                  }
                  className="py-6"
                />
              )}
            </Card>
          </Section>

          <TargetSection
            key={
              record ? `${record.id}|${record.statusCode}|${record.targetOrganizationIds.join(',')}` : 'none'
            }
            record={record}
          />

          {record && (
            <>
              <Section title="贡献分">
                <Card>
                  <HeroFigure
                    label="本轮贡献分"
                    value={fmtDecimal(record.contributionPoints)}
                    unit="分"
                    caption={
                      record.contributionSatisfied
                        ? `已达到入队门槛 ${TEAM_JOIN_CONTRIBUTION_THRESHOLD} 分`
                        : `入队门槛 ${TEAM_JOIN_CONTRIBUTION_THRESHOLD} 分，还差 ${fmtDecimal(Math.max(0, TEAM_JOIN_CONTRIBUTION_THRESHOLD - points))} 分`
                    }
                  />
                  <Meter
                    className="mt-4"
                    value={points}
                    max={TEAM_JOIN_CONTRIBUTION_THRESHOLD}
                    tone={record.contributionSatisfied ? 'ok' : 'navy'}
                    label="贡献分"
                    valueLabel={`${fmtDecimal(record.contributionPoints)} / ${TEAM_JOIN_CONTRIBUTION_THRESHOLD}`}
                  />
                  <p className="mt-3 text-sm text-ink-2">
                    统计截至入队年 3 月 31 日已入账的贡献分，单日封顶 3 分。
                  </p>
                </Card>
              </Section>

              <Section
                title="通用门槛"
                hint={`已满足 ${satisfiedCount} / ${generalGates.length} 项，全部满足后进入综合评估。`}
              >
                <List>
                  {generalGates.map((gate) => (
                    <GateRow key={gate.code} gate={gate} />
                  ))}
                </List>
              </Section>

              <Section title="专业队门槛" hint="只有把对应专业队选进候选部门时才要求。">
                <List>
                  {professionalGates.map((gate) => (
                    <GateRow key={gate.code} gate={gate} />
                  ))}
                </List>
              </Section>
            </>
          )}
        </div>
      )}
    </div>
  );
}
