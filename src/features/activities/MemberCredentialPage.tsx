import { RefreshCw, ShieldCheck } from 'lucide-react';
import { useMyAvatar } from '@/features/me/api';
import { useMe } from '@/auth/session';
import { fmtTime } from '@/lib/format';
import { asText } from '@/lib/nullable';
import { MEMBER_GRADE, labelOf } from '@/lib/labels';
import { Avatar, Button, Card, ErrorState, QrCode, Skeleton, StatusBadge, TopBar } from '@/ui';
import { MEMBER_CREDENTIAL_REFRESH_MS, useMemberCredential } from './api';

const REFRESH_SECONDS = Math.round(MEMBER_CREDENTIAL_REFRESH_MS / 1000);

/**
 * 我的签到二维码：后端只返回 SVG，页面原样交给 <QrCode> 渲染。
 * 不解析、不保存、不打印凭证内容；离开页面后内存里的 SVG 立即释放。
 */
export default function MemberCredentialPage() {
  const me = useMe();
  const avatar = useMyAvatar(!!me);
  const credential = useMemberCredential();
  const name = asText(me?.realName) || asText(me?.nickname) || me?.username || '';
  const grade = asText(me?.gradeCode);
  const memberNo = asText(me?.memberNo);
  // 真实后端的身份标签本身就是「编号 · 姓名(外号)」，编号已单独显示时不再重复。
  const memberLabel = asText(me?.memberLabel);
  const label = memberLabel && !(memberNo && memberLabel.startsWith(memberNo)) ? memberLabel : null;

  return (
    <div>
      <TopBar title="我的签到二维码" back="/me" />

      <div className="space-y-4 px-4 pt-4 pb-8">
        <Card variant="hero">
          <div className="flex items-center gap-3">
            {avatar.isPending ? (
              <span aria-hidden className="size-14 shrink-0 animate-pulse rounded-full bg-white/20" />
            ) : (
              <Avatar src={avatar.data?.accessUrl} name={name} size="lg" tone="inverse" />
            )}
            <div className="min-w-0">
              <p className="wrap-anywhere text-lg font-semibold text-white">{name}</p>
              <p className="mt-0.5 text-sm text-white/80">
                队员编号 <span className="tabular">{memberNo || '—'}</span>
              </p>
              {grade && (
                <StatusBadge tone="gold" className="mt-1.5">
                  {labelOf(MEMBER_GRADE, grade)}
                </StatusBadge>
              )}
            </div>
          </div>
          {label && <p className="mt-3 text-sm text-white/78">{label}</p>}
        </Card>

        <Card className="flex flex-col items-center text-center">
          <div className="mt-1">
            {credential.isPending ? (
              <Skeleton className="size-[240px] rounded-[12px]" />
            ) : (
              <QrCode svg={credential.data} size={240} />
            )}
          </div>

          <p className="mt-4 flex items-center gap-1.5 text-sm text-ink-2">
            <ShieldCheck aria-hidden size={16} className="shrink-0 text-ok" />
            二维码每 {REFRESH_SECONDS} 秒自动更新
          </p>
          {credential.dataUpdatedAt > 0 && (
            <p className="mt-1 text-xs text-ink-3 tabular">
              更新于 {fmtTime(new Date(credential.dataUpdatedAt).toISOString())}
            </p>
          )}
          <Button
            variant="secondary"
            block
            className="mt-4"
            icon={<RefreshCw size={16} />}
            loading={credential.isFetching}
            onClick={() => void credential.refetch()}
          >
            立即刷新
          </Button>
        </Card>

        {credential.isError && (
          <ErrorState
            title="签到二维码获取失败"
            error={credential.error}
            onRetry={() => void credential.refetch()}
            className="py-8"
          />
        )}

        <Card className="space-y-2">
          <p className="text-sm leading-relaxed text-ink-2">
            请向现场负责人出示这个二维码，方便核对身份。请把屏幕亮度调高，让对方直接扫屏幕。
          </p>
          <p className="text-sm leading-relaxed text-ink-2">二维码会自动更新，请勿截图或转发。</p>
        </Card>
      </div>
    </div>
  );
}
