import { RefreshCw, ShieldCheck } from 'lucide-react';
import { useMyAvatar } from '@/features/me/api';
import { useMe } from '@/auth/session';
import { fmtTime } from '@/lib/format';
import { asText } from '@/lib/nullable';
import { MEMBER_GRADE, labelOf } from '@/lib/labels';
import { Avatar, Button, Card, ErrorState, QrCode, Section, Skeleton, StatusBadge, TopBar } from '@/ui';
import { MEMBER_CREDENTIAL_REFRESH_MS, useMemberCredential } from './api';

const REFRESH_SECONDS = Math.round(MEMBER_CREDENTIAL_REFRESH_MS / 1000);

/**
 * 成员凭证：后端只返回 SVG，页面原样交给 <QrCode> 渲染。
 * 不解析、不保存、不打印凭证内容；离开页面后内存里的 SVG 立即释放。
 */
export default function MemberCredentialPage() {
  const me = useMe();
  const avatar = useMyAvatar(!!me);
  const credential = useMemberCredential();
  const name = asText(me?.realName) || asText(me?.nickname) || me?.username || '';
  const grade = asText(me?.gradeCode);

  return (
    <div>
      <TopBar title="成员凭证" back="/me" />

      <div className="space-y-4 pt-4">
        <Section>
          <Card className="flex flex-col items-center text-center">
            <Avatar src={avatar.data?.accessUrl} name={name} size="lg" className="mb-2" />
            <p className="text-lg font-semibold text-ink">{name}</p>
            {grade && (
              <StatusBadge tone="gold" className="mt-1.5">
                {labelOf(MEMBER_GRADE, grade)}
              </StatusBadge>
            )}
            {asText(me?.memberLabel) && (
              <p className="mt-1.5 text-sm text-ink-2">{asText(me?.memberLabel)}</p>
            )}

            <div className="mt-5">
              {credential.isPending ? (
                <Skeleton className="size-[240px] rounded-[12px]" />
              ) : (
                <QrCode svg={credential.data} size={240} />
              )}
            </div>

            <p className="mt-4 flex items-center gap-1.5 text-sm text-ink-2">
              <ShieldCheck aria-hidden size={16} className="shrink-0 text-ok" />
              凭证每 {REFRESH_SECONDS} 秒自动轮换
            </p>
            {credential.dataUpdatedAt > 0 && (
              <p className="mt-1 text-xs text-ink-3 tabular">
                更新于 {fmtTime(new Date(credential.dataUpdatedAt).toISOString())}
              </p>
            )}
          </Card>
        </Section>

        {credential.isError && (
          <Section>
            <ErrorState
              title="凭证获取失败"
              error={credential.error}
              onRetry={() => void credential.refetch()}
              className="py-8"
            />
          </Section>
        )}

        <Section>
          <Card className="space-y-3">
            <p className="text-sm leading-relaxed text-ink-2">
              现场负责人用工作端扫描这个二维码来核对身份。请把屏幕亮度调高，让对方直接扫屏幕。
            </p>
            <p className="text-sm leading-relaxed text-ink-2">
              凭证短时有效并会自动轮换，不要截图或转发，截图很快就会失效。
            </p>
            <Button
              variant="secondary"
              block
              icon={<RefreshCw size={16} />}
              loading={credential.isFetching}
              onClick={() => void credential.refetch()}
            >
              立即刷新
            </Button>
          </Card>
        </Section>
      </div>
    </div>
  );
}
