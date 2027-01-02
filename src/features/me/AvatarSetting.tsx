import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { AccountAvatarDto } from '@/api/generated/app/types';
import { useAppMutation } from '@/lib/query';
import { Avatar, Button, ConfirmDialog, ListRow, Sheet, Skeleton, toast } from '@/ui';
import { meKeys, useMyAvatar } from './api';

/** 头像原图上限 10 MiB（后端 multipart limits）。 */
const AVATAR_MAX_BYTES = 10 * 1024 * 1024;

/**
 * 头像设置行：放在列表第一行，点击打开底部操作菜单。
 *
 * 更换直接唤起系统选图（隐藏的文件输入），不出现 PC 式虚线上传框；
 * 删除是独立操作并保留确认。接口、类型与大小校验沿用原实现，一次操作只写一次。
 */
export function AvatarSetting({ name }: { name: string }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  const avatar = useMyAvatar();
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const upload = useAppMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.set('file', file);
      return (await api.form<AccountAvatarDto>('/api/app/v1/me/avatar', form)).data;
    },
    successMessage: '头像已更新',
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: meKeys.avatar });
    },
  });

  const clear = useAppMutation({
    mutationFn: async () => {
      await api.app.AppMeControllerClearMyAvatar();
    },
    successMessage: '头像已删除',
    onSuccess: async () => {
      setConfirmClear(false);
      setMenuOpen(false);
      await queryClient.invalidateQueries({ queryKey: meKeys.avatar });
    },
  });

  const writing = upload.isPending || clear.isPending;
  const hasAvatar = !!avatar.data?.accessUrl;

  const pick = (file: File) => {
    if (!file.type.startsWith('image/')) {
      toast.error('请选择图片文件', '头像只接受图片格式');
      return;
    }
    if (file.size > AVATAR_MAX_BYTES) {
      toast.error('图片太大', '头像原图不能超过 10 MB');
      return;
    }
    upload.mutate(file);
  };

  return (
    <>
      <ListRow
        title="头像"
        subtitle={hasAvatar ? '点击更换或删除' : '点击设置头像'}
        leading={
          avatar.isPending ? (
            <Skeleton className="size-14 shrink-0 rounded-full" />
          ) : (
            <Avatar src={avatar.data?.accessUrl ?? null} name={name} size="lg" />
          )
        }
        meta={upload.isPending ? '上传中' : clear.isPending ? '删除中' : undefined}
        disabled={writing}
        onClick={() => setMenuOpen(true)}
      />
      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        hidden
        aria-label="头像图片文件"
        disabled={writing}
        onChange={(event) => {
          const file = event.target.files?.[0];
          // 选完就收起菜单，上传结果由这一行和提示反馈。
          setMenuOpen(false);
          if (file) pick(file);
          event.target.value = '';
        }}
      />
      <Sheet
        open={menuOpen}
        onClose={() => {
          if (!writing) setMenuOpen(false);
        }}
        title="头像"
        description="照片会显示在名单和签到二维码上，上传后去除拍摄位置等信息。"
      >
        <div className="space-y-2.5">
          <Button block disabled={writing} onClick={() => fileInput.current?.click()}>
            更换头像
          </Button>
          {hasAvatar && (
            <Button block variant="danger" disabled={writing} onClick={() => setConfirmClear(true)}>
              删除头像
            </Button>
          )}
          <p className="pt-1 text-xs text-ink-2">支持 JPG、PNG 等图片，10 MB 以内。</p>
        </div>
      </Sheet>
      <ConfirmDialog
        open={confirmClear}
        title="删除头像"
        description="删除后签到二维码与名单里会显示姓名首字。"
        confirmLabel="删除头像"
        danger
        loading={clear.isPending}
        onConfirm={() => clear.mutate()}
        onCancel={() => setConfirmClear(false)}
      />
    </>
  );
}
