import { RefreshCw, ShieldCheck, SunMedium } from 'lucide-react';
import { useMyAvatar } from '@/features/me/api';
import { useMe } from '@/auth/session';
import { bj } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { asText } from '@/lib/nullable';
import { MEMBER_GRADE, labelOf } from '@/lib/labels';
import { Avatar, Button, Card, ErrorState, QrCode, Section, Skeleton, TopBar } from '@/ui';
import { MEMBER_CREDENTIAL_REFRESH_MS, useMemberCredential } from './api';

const REFRESH_SECONDS = Math.round(MEMBER_CREDENTIAL_REFRESH_MS / 1000);

/**
 * 我的签到二维码（官方电子队员证样式）：
 * 后端只返回 SVG，页面原样交给 <QrCode> 渲染。
 * 不解析、不保存、不打印凭证内容；离开页面后内存里的 SVG 立即释放。
 */
export default function MemberCredentialPage() {
  const me = useMe();
  const avatar = useMyAvatar(!!me);
  const credential = useMemberCredential();
  const now = useNow(1000).getTime();

  const name = asText(me?.realName) || asText(me?.nickname) || me?.username || '';
  const grade = asText(me?.gradeCode);
  const gradeLabel = grade ? labelOf(MEMBER_GRADE, grade) : null;
  const memberNo = asText(me?.memberNo);
  const memberLabel = asText(me?.memberLabel) ?? '';
  const affiliation = name && memberLabel.startsWith(`${name} · `) ? memberLabel.slice(name.length + 3).trim() : null;

  const updatedAt = credential.dataUpdatedAt;
  const elapsedSec = updatedAt > 0 ? Math.max(0, Math.floor((now - updatedAt) / 1000)) : 0;
  const remainingSec = updatedAt > 0 ? Math.max(0, REFRESH_SECONDS - elapsedSec) : REFRESH_SECONDS;
  const ratio = Math.min(100, Math.max(0, (remainingSec / REFRESH_SECONDS) * 100));

  return (
    <div className="animate-rise">
      <TopBar title="我的签到二维码" back="/me" />

      <div className="space-y-4 pt-4">
        <Section>
          <div className="overflow-hidden rounded-[22px] border border-hairline bg-surface shadow-elevated">
            {/* 官方盾标深蓝队员证头 */}
            <div className="srvf-hero-surface px-5 pt-4 pb-5 text-white">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="flex size-7 items-center justify-center rounded-[8px] bg-white/95 p-1">
                    <img
                      src={`${import.meta.env.BASE_URL}logo.svg`}
                      alt=""
                      width={18}
                      height={22}
                      className="h-5 w-auto"
                    />
                  </div>
                  <span className="text-xs font-semibold tracking-wide text-white/90">深圳公益救援队</span>
                </div>
                <span className="rounded-full bg-white/14 px-2.5 py-0.5 text-[11px] font-medium text-white/90">
                  现场签到凭证
                </span>
              </div>

              <div className="mt-4 flex items-center gap-3.5">
                <Avatar
                  src={avatar.data?.accessUrl}
                  name={name}
                  size="lg"
                  tone="inverse"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-xl font-bold tracking-tight text-white">{name}</p>
                    {gradeLabel && (
                      <span className="inline-flex h-5 items-center rounded-full bg-[#f5cf6e]/22 px-2 text-xs font-semibold text-[#fbe096] ring-1 ring-[#f5cf6e]/40">
                        {gradeLabel}
                      </span>
                    )}
                  </div>
                  {affiliation && <p className="mt-1 truncate text-sm text-white/82">{affiliation}</p>}
                  {memberNo && (
                    <p className="mt-1 text-xs font-medium tracking-wide text-white/75 tabular">
                      编号 {memberNo}
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* 票券打孔分隔线 */}
            <div aria-hidden className="relative flex items-center bg-surface">
              <span className="-ml-2.5 size-5 shrink-0 rounded-full bg-page ring-1 ring-hairline" />
              <span className="mx-2 flex-1 border-t border-dashed border-hairline-strong" />
              <span className="-mr-2.5 size-5 shrink-0 rounded-full bg-page ring-1 ring-hairline" />
            </div>

            {/* 纯白高对比扫码区 */}
            <div className="flex flex-col items-center px-5 pt-4 pb-5 text-center">
              <div className="rounded-[20px] bg-white p-2 shadow-card ring-1 ring-black/8">
                {credential.isPending ? (
                  <Skeleton className="size-[232px] rounded-[14px]" />
                ) : (
                  <QrCode svg={credential.data} size={232} className="p-2 shadow-none ring-0" />
                )}
              </div>

              {/* 实时倒计时刷新进度条 */}
              <div className="mt-4 w-full max-w-[260px]">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                  <div
                    className="h-full rounded-full bg-ok transition-[width] duration-700 ease-linear"
                    style={{ width: `${ratio}%` }}
                  />
                </div>
                <p className="mt-2.5 flex items-center justify-center gap-1.5 text-sm font-medium text-ink">
                  <ShieldCheck aria-hidden size={16} className="shrink-0 text-ok" />
                  <span>
                    每 {REFRESH_SECONDS} 秒自动更新
                    {updatedAt > 0 && remainingSec > 0 ? ` · ${remainingSec} 秒后刷新` : ''}
                  </span>
                </p>
                {updatedAt > 0 && (
                  <p className="mt-0.5 text-xs text-ink-3 tabular">
                    更新于 {bj(new Date(updatedAt).toISOString()).format('HH:mm:ss')}
                  </p>
                )}
              </div>

              <div className="mt-4 w-full">
                <Button
                  variant="secondary"
                  block
                  icon={<RefreshCw size={16} />}
                  loading={credential.isFetching}
                  onClick={() => void credential.refetch()}
                >
                  立即刷新
                </Button>
              </div>
            </div>
          </div>
        </Section>

        {credential.isError && (
          <Section>
            <Card>
              <ErrorState
                title="签到二维码获取失败"
                error={credential.error}
                onRetry={() => void credential.refetch()}
                className="py-6"
              />
            </Card>
          </Section>
        )}

        <Section>
          <Card variant="tinted" className="flex items-start gap-3">
            <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-surface text-navy ring-1 ring-hairline">
              <SunMedium size={17} aria-hidden />
            </span>
            <div className="min-w-0 space-y-1 text-xs leading-relaxed text-ink-2">
              <p className="font-semibold text-ink">现场出示提示</p>
              <p>请调高屏幕亮度后向现场负责人出示此码；二维码动态加密刷新，请勿截图或转发他人。</p>
            </div>
          </Card>
        </Section>
      </div>
    </div>
  );
}
