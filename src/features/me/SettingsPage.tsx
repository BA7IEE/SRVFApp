import { useState } from 'react';
import { LogOut, ShieldAlert } from 'lucide-react';
import { errorMessage } from '@/api/errors';
import { lockRuntimeSettings, useSettings, type ThemePref } from '@/api/settings';
import { useMe, useSession } from '@/auth/session';
import { DataSourceSettings } from '@/app/DataSourceSettings';
import { APP_ACCESS_REASON, labelOf } from '@/lib/labels';
import { Button, Card, ConfirmDialog, KeyValue, Section, Segmented, toast, TopBar } from '@/ui';
import { CONTRACT_VERSION } from './api';
import pkg from '../../../package.json';

const THEME_OPTIONS = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
] as const satisfies readonly { value: ThemePref; label: string }[];

export default function SettingsPage() {
  const me = useMe();
  const logout = useSession((state) => state.logout);
  const logoutAll = useSession((state) => state.logoutAll);
  const theme = useSettings((state) => state.theme);
  const setTheme = useSettings((state) => state.setTheme);
  const source = useSettings((state) => state.source);
  const sessionMode = useSettings((state) => state.sessionMode);
  const [confirm, setConfirm] = useState<'logout' | 'logout-all' | null>(null);
  const [busy, setBusy] = useState(false);

  const runLogout = async () => {
    setBusy(true);
    try {
      const confirmed = await logout();
      if (!confirmed) toast.info('已退出本机', '服务端没有确认退出，登录凭证可能仍然有效');
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  const runLogoutAll = async () => {
    setBusy(true);
    try {
      const revoked = await logoutAll();
      toast.success(
        '已退出全部设备',
        sessionMode === 'token' ? `撤销了 ${revoked} 个登录凭证` : '当前会话方式只退出本机',
      );
    } catch (error) {
      toast.error(errorMessage(error), '退出没有成功，请稍后重试');
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  const denied = !!me && !me.canUseApp;

  return (
    <div>
      <TopBar title="设置" back="/me" />

      <div className="space-y-6 pt-4">
        {denied && (
          <Section>
            <Card>
              <div className="flex items-start gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-warn-tint text-warn">
                  <ShieldAlert size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-base font-medium text-ink">当前账号无法使用队员端</p>
                  <p className="mt-0.5 text-sm text-ink-2">
                    {labelOf(APP_ACCESS_REASON, me?.appAccessReason)}。请联系管理员处理，或换一个账号登录。
                  </p>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mt-3"
                    icon={<LogOut size={16} />}
                    onClick={() => setConfirm('logout')}
                  >
                    退出登录
                  </Button>
                </div>
              </div>
            </Card>
          </Section>
        )}

        <Section title="外观">
          <Card>
            <Segmented options={THEME_OPTIONS} value={theme} onChange={setTheme} ariaLabel="外观" />
            <p className="mt-2.5 text-sm text-ink-2">跟随系统时会按设备的深浅色设置自动切换。</p>
          </Card>
        </Section>

        {!lockRuntimeSettings && <Section title="数据源与会话" hint="切换数据源或会话方式会退出当前登录。">
          <Card>
            <DataSourceSettings />
          </Card>
        </Section>}

        <Section title="关于">
          <Card>
            <KeyValue
              items={[
                { label: '应用版本', value: <span className="tabular">{pkg.version}</span> },
                ...(!lockRuntimeSettings ? [
                  { label: '后端契约版本', value: <span className="tabular">{CONTRACT_VERSION}</span> },
                  { label: '数据源', value: source === 'mock' ? '内置演示数据' : '真实 API' },
                  { label: '会话方式', value: sessionMode === 'token' ? 'Token' : 'H5 Cookie' },
                ] : []),
              ]}
            />
          </Card>
        </Section>

        <Section title="登录">
          <Card className="space-y-2">
            <Button
              variant="secondary"
              block
              icon={<LogOut size={17} />}
              onClick={() => setConfirm('logout')}
            >
              退出登录
            </Button>
            {sessionMode === 'token' && (
              <Button
                variant="danger"
                block
                icon={<LogOut size={17} />}
                onClick={() => setConfirm('logout-all')}
              >
                退出全部设备
              </Button>
            )}
            <p className="text-sm text-ink-2">
              {sessionMode === 'token'
                ? '退出全部设备会撤销所有设备上的登录凭证，需要重新登录。'
                : '退出登录只影响当前设备。'}
            </p>
          </Card>
        </Section>
      </div>

      <ConfirmDialog
        open={confirm === 'logout'}
        title="退出登录"
        description="退出后需要重新登录才能查看报名与账本。"
        confirmLabel="退出登录"
        danger
        loading={busy}
        onConfirm={() => void runLogout()}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'logout-all'}
        title="退出全部设备"
        description={
          sessionMode === 'token'
            ? '所有设备上的登录凭证都会失效，需要重新登录。'
            : '当前会话方式下只会退出本机。'
        }
        confirmLabel="退出全部设备"
        danger
        loading={busy}
        onConfirm={() => void runLogoutAll()}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}
