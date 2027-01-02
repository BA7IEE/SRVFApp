import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { qk } from '@/api/query';
import { useSession } from '@/auth/session';
import { useAppMutation } from '@/lib/query';
import { asText } from '@/lib/nullable';
import { MEMBER_STATUS, labelOf, toneOf } from '@/lib/labels';
import {
  Button,
  Card,
  ErrorState,
  Field,
  Input,
  KeyValue,
  List,
  ListRow,
  Section,
  Sheet,
  Skeleton,
  StatusBadge,
  TopBar,
} from '@/ui';
import { useMyProfile } from './api';
import { AvatarSetting } from './AvatarSetting';

const NICKNAME_MAX = 50;

/** 短设置只在底部抽屉里编辑；initial 变化时由父组件用 key 重新挂载。 */
function NicknameSheet({ initial, onClose }: { initial: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const reloadIdentity = useSession((state) => state.reloadIdentity);
  const [nickname, setNickname] = useState(initial);

  const save = useAppMutation({
    mutationFn: async (value: string) =>
      (await api.app.AppMeControllerUpdateMyProfile({ nickname: value })).data,
    successMessage: '昵称已保存',
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: qk.profile });
      await queryClient.invalidateQueries({ queryKey: qk.me });
      // 身份卡上的昵称来自会话里的 /me，一起刷新。
      await reloadIdentity().catch(() => undefined);
    },
  });

  const trimmed = nickname.trim();
  const unchanged = trimmed === initial;
  const tooLong = trimmed.length > NICKNAME_MAX;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (unchanged || tooLong) return;
    save.mutate(trimmed, { onSuccess: onClose });
  };

  return (
    <Sheet
      open
      onClose={() => {
        if (!save.isPending) onClose();
      }}
      title="修改昵称"
      description="活动名单使用队内称呼。留空可清除账号昵称。"
    >
      <form className="space-y-4" onSubmit={submit}>
        <Field
          label="昵称"
          htmlFor="profile-nickname"
          hint={`最多 ${NICKNAME_MAX} 个字符`}
          error={tooLong ? `昵称不能超过 ${NICKNAME_MAX} 个字符` : undefined}
        >
          <Input
            id="profile-nickname"
            value={nickname}
            onChange={(event) => setNickname(event.target.value)}
            maxLength={NICKNAME_MAX}
            autoComplete="nickname"
            placeholder="例如：海哥"
            invalid={tooLong}
            disabled={save.isPending}
          />
        </Field>
        <Button type="submit" block loading={save.isPending} disabled={unchanged || tooLong}>
          保存昵称
        </Button>
      </form>
    </Sheet>
  );
}

export default function ProfilePage() {
  const profile = useMyProfile();
  const [editingNickname, setEditingNickname] = useState(false);
  const displayName = profile.data
    ? profile.data.realName || asText(profile.data.nickname) || profile.data.username
    : '';

  return (
    <div>
      <TopBar title="个人资料" back="/me" />

      {profile.isPending ? (
        <div className="space-y-3 px-4 pt-4" aria-hidden>
          <Skeleton className="h-40 rounded-card" />
          <Skeleton className="h-32 rounded-card" />
        </div>
      ) : profile.isError ? (
        <ErrorState title="读不到个人资料" error={profile.error} onRetry={() => void profile.refetch()} />
      ) : (
        <div className="space-y-6 pt-4 pb-8">
          <Section title="我的资料" hint="头像和昵称可以随时改。">
            <List>
              <AvatarSetting name={displayName} />
              <ListRow
                title="昵称"
                subtitle="账号昵称，活动名单使用队内称呼"
                meta={asText(profile.data.nickname) || '未设置'}
                onClick={() => setEditingNickname(true)}
              />
            </List>
          </Section>

          <Section title="队员信息">
            <Card>
              <KeyValue
                items={[
                  { label: '姓名', value: profile.data.realName },
                  { label: '队员编号', value: <span className="tabular">{profile.data.memberNo}</span> },
                  { label: '身份标签', value: profile.data.memberLabel },
                  {
                    label: '队员状态',
                    value: (
                      <StatusBadge tone={toneOf(MEMBER_STATUS, profile.data.memberStatus)}>
                        {labelOf(MEMBER_STATUS, profile.data.memberStatus)}
                      </StatusBadge>
                    ),
                  },
                  { label: '登录账号', value: profile.data.username },
                  { label: '队员档案', value: profile.data.hasMemberProfile ? '已建立' : '尚未建立' },
                ]}
              />
              <p className="mt-3 border-t border-hairline pt-3 text-sm text-ink-2">
                {profile.data.hasMemberProfile
                  ? '如需补充或更正档案资料，请联系管理员。'
                  : '如需建立个人档案，请联系管理员。没有档案也可以报名无相关资料要求的活动。'}
              </p>
            </Card>
          </Section>
        </div>
      )}
      {editingNickname && profile.data && (
        <NicknameSheet
          key={asText(profile.data.nickname) ?? ''}
          initial={asText(profile.data.nickname) ?? ''}
          onClose={() => setEditingNickname(false)}
        />
      )}
    </div>
  );
}
