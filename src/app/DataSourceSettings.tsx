import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { showDataSourceSettings, useSettings } from '@/api/settings';
import { queryClient } from '@/api/query';
import { useSession } from '@/auth/session';
import { Button, Field, Input, Segmented, toast } from '@/ui';

/**
 * 数据源与会话设置：登录页和「我的 → 设置」共用。
 * 切换数据源或会话方式会清掉当前登录态（见 auth/session.ts 的订阅）。
 */
export function DataSourceSettings() {
  const source = useSettings((state) => state.source);
  const sessionMode = useSettings((state) => state.sessionMode);
  const baseUrl = useSettings((state) => state.baseUrl);
  const mockLatency = useSettings((state) => state.mockLatency);
  const setSource = useSettings((state) => state.setSource);
  const setSessionMode = useSettings((state) => state.setSessionMode);
  const setBaseUrl = useSettings((state) => state.setBaseUrl);
  const setMockLatency = useSettings((state) => state.setMockLatency);
  const [url, setUrl] = useState(baseUrl);

  if (!showDataSourceSettings) return null;

  const resetDemo = () => {
    // Mock 引擎按需加载，设置页不把它打进主包。
    void import('@/mock/engine').then((engine) => engine.resetDb());
    queryClient.clear();
    useSession.getState().reset();
    toast.success('演示数据已重置', '活动、报名和时长记录已恢复为初始状态');
  };

  return (
    <div className="space-y-5">
      <Field label="数据源" hint={source === 'mock' ? '所有数据都在浏览器里，不请求任何服务器。' : '使用下方地址提供的服务。'}>
        <Segmented
          options={[
            { value: 'mock', label: '内置演示数据' },
            { value: 'real', label: '实际服务' },
          ]}
          value={source}
          onChange={setSource}
          ariaLabel="数据源"
        />
      </Field>

      {source === 'real' ? (
        <>
          <Field label="服务地址" hint="留空使用当前网站地址。">
            <Input
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              onBlur={() => setBaseUrl(url)}
              placeholder="https://api.example.com"
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
            />
          </Field>
          <Field
            label="会话方式"
            hint={
              sessionMode === 'h5'
                ? '使用当前网站保持登录，请通过安全链接打开。'
                : '在本机保持登录，支持全部登录方式。'
            }
          >
            <Segmented
              options={[
                { value: 'token', label: '本机登录' },
                { value: 'h5', label: '网页登录' },
              ]}
              value={sessionMode}
              onChange={setSessionMode}
              ariaLabel="会话方式"
            />
          </Field>
        </>
      ) : (
        <>
          <Field label="模拟网络延迟" hint="调慢可以看清加载态；0 为无延迟。">
            <Segmented
              options={[
                { value: '0', label: '无' },
                { value: '160', label: '正常' },
                { value: '800', label: '慢' },
              ]}
              value={String(mockLatency)}
              onChange={(value) => setMockLatency(Number(value))}
              ariaLabel="模拟网络延迟"
            />
          </Field>
          <Button variant="secondary" block icon={<RotateCcw size={16} />} onClick={resetDemo}>
            重置演示数据
          </Button>
        </>
      )}
    </div>
  );
}
