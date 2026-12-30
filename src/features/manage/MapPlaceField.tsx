import { useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { errorMessage } from '@/api/errors';
import { useManagementScope } from './managed-access';
import { useAppMutation } from '@/lib/query';
import { Field, Input } from '@/ui';
import { toast } from '@/ui/Toast';
import { locationError, type LocationPoint } from '@/lib/activity-defaults';
import { mapConfigured } from './amap-picker';
import { MapLocationPicker } from './MapLocationPicker';

interface Props {
  online: boolean;
  compact?: boolean;
  address: string;
  point: LocationPoint | null;
  supplement: string;
  error?: string;
  onPlace: (address: string, point: LocationPoint | null, supplement: string) => void;
  onSupplement: (value: string) => void;
}

const action = 'min-h-11 rounded-control border border-hairline-strong px-3 text-navy disabled:opacity-50';

export function MapPlaceField({ compact, online, address, point, supplement, error, onPlace, onSupplement }: Props) {
  const id = useId();
  const scope = useManagementScope();
  const [expanded, setExpanded] = useState(false);
  const client = useQueryClient();
  const queryKey = ['manage', 'my-places', scope.key];
  const saved = useQuery({
    queryKey,
    queryFn: async () => (await api.app.AppActivityPlacePresetsControllerList()).data,
    enabled: !online && expanded && !!scope.userId,
    gcTime: 0,
    retry: false,
  });
  const update = useAppMutation({
    mutationFn: async (removeId?: string) => {
      if (removeId) await api.app.AppActivityPlacePresetsControllerRemove(removeId);
      else if (point && !locationError(false, address, point))
        await api.app.AppActivityPlacePresetsControllerSave({
          addressText: address.trim(),
          ...point,
          instruction: supplement.trim() || undefined,
        });
      else throw new Error('请先在地图上选点');
    },
    onSuccess: (_, removeId) => {
      void client.invalidateQueries({ queryKey });
      toast.success(removeId ? '已从常用地点移除' : '已存为常用地点');
    },
  });

  if (online)
    return (
      <Field label="线上参与方式" htmlFor={id} required error={error}>
        <Input
          id={id}
          maxLength={200}
          value={address}
          placeholder="例如：在企业微信群内开会"
          onChange={(event) => onPlace(event.target.value, null, '')}
          invalid={!!error}
        />
      </Field>
    );

  const usable = point && !locationError(false, address, point);
  const selectedPreset = compact && usable && saved.data?.some((item) =>
    item.addressText === address && item.longitude === point.longitude && item.latitude === point.latitude &&
    (item.instruction ?? '') === supplement);
  const selected = usable && (
    <div className={compact ? 'min-w-0 flex-1 wrap-anywhere' : 'break-words rounded-control bg-surface-2 p-3 text-sm'}>
      <p className={compact ? 'font-medium' : undefined}>
        <span className={compact ? 'sr-only' : 'text-ink-2'}>地图标准地址 </span>
        {address}
      </p>
      {!compact && <p className="mt-1 tabular-nums"><span className="text-ink-2">经纬度 </span>{point.longitude}, {point.latitude}</p>}
    </div>
  );
  const showPlace = compact && usable && !mapConfigured();
  return (
    <section aria-label="活动地点" tabIndex={-1} className="min-w-0 space-y-2">
      {!compact && <h3 className="font-medium">线下地点（必选）</h3>}
      <div className="flex flex-wrap items-center gap-2">
        {showPlace ? selected : (
        <div className={compact ? 'min-w-0 flex-1 basis-32 has-[section]:basis-full [&>p]:text-ink-2' : 'min-w-0 has-[section]:w-full'}>
          <MapLocationPicker
            compact={compact}
            address={address}
            longitude={point?.longitude}
            latitude={point?.latitude}
            onSelect={({ address: next, longitude, latitude }) => {
              onPlace(next, { longitude, latitude }, '');
              setExpanded(false);
            }}
          />
        </div>
        )}
        <button
          type="button"
          className={compact ? 'min-h-11 shrink-0 px-1 font-medium text-navy' : action}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {compact && usable ? '更换地点' : '常用地点'}
        </button>
      </div>
      {expanded && (
        <div className="space-y-1 rounded-control border border-hairline p-2">
          {saved.isPending ? (
            <p>正在读取常用地点…</p>
          ) : saved.isError ? (
            <button type="button" className={action} onClick={() => void saved.refetch()}>
              {errorMessage(saved.error)}，点击重试
            </button>
          ) : saved.data.length === 0 ? (
            <p className="text-sm text-ink-2">还没有常用地点。地图选点后可保存。</p>
          ) : (
            saved.data.map((item) => (
              <div key={item.id} className="flex min-w-0 items-center gap-2">
                <button
                  type="button"
                  className="min-h-11 min-w-0 flex-1 break-words text-left text-navy"
                  disabled={!!locationError(false, item.addressText, item)}
                  onClick={() => {
                    onPlace(
                      item.addressText,
                      { longitude: item.longitude, latitude: item.latitude },
                      item.instruction ?? '',
                    );
                    setExpanded(false);
                  }}
                >
                  {item.addressText}
                  {item.instruction && <span className="block text-sm text-ink-2">{item.instruction}</span>}
                </button>
                <button
                  className="min-h-11 min-w-11 shrink-0 px-2 text-sm text-ink-2"
                  type="button"
                  disabled={update.isPending}
                  onClick={() => {
                    if (window.confirm('从我的常用地点移除？已创建的活动不受影响。')) update.mutate(item.id);
                  }}
                >
                  移除
                </button>
              </div>
            ))
          )}
        </div>
      )}
      {!showPlace && selected}
      {!usable && address && <p className="text-sm text-ink-2">原地点为「{address}」，请选点补全位置。</p>}
      {error && (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      )}
      <Field label="具体集合点（选填）" htmlFor={id}
        className={compact && usable ? 'grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 space-y-0!' : undefined}>
        <Input
          id={id}
          value={supplement}
          maxLength={2000}
          placeholder="例如：北门停车场、3 楼 302 室"
          onChange={(event) => onSupplement(event.target.value)}
        />
      </Field>
      {compact && usable && (
        <details className="text-sm text-ink-2">
          <summary className="min-h-11 cursor-pointer py-3">查看坐标</summary>
          <p className="pb-2 tabular-nums">经纬度 {point.longitude}, {point.latitude}</p>
        </details>
      )}
      {usable && !selectedPreset && (!showPlace || (expanded && saved.isSuccess)) && (
        <button
          type="button"
          disabled={update.isPending}
          className={action}
          onClick={() => update.mutate(undefined)}
        >
          存为常用地点
        </button>
      )}
    </section>
  );
}
