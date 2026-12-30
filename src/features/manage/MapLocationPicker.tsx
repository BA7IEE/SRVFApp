import { errorMessage } from '@/api/errors';
import { useEffect, useId, useRef, useState } from 'react';
import {
  mapConfigured,
  openLocationMap,
  type LocationMap,
  type MapLocation,
  type MapSearchResult,
  type SavedMapLocation,
} from './amap-picker';

interface Props extends SavedMapLocation {
  address: string;
  compact?: boolean;
  onSelect: (location: MapLocation) => void;
}

export function MapLocationPicker({ address, onSelect, compact, ...saved }: Props) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<MapLocation | null>(null);
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MapSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [ready, setReady] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<LocationMap | null>(null);
  const searchGeneration = useRef({ value: 0 });
  const searchId = useId();
  const titleId = useId();
  const button = 'min-h-11 rounded-control border border-hairline-strong px-3 text-brand disabled:opacity-50';
  const { longitude, latitude, coordinateSystem } = saved;

  useEffect(() => {
    if (!open || !container.current) return;
    let active = true;
    const node = container.current;
    const searchCounter = searchGeneration.current;
    void openLocationMap(node, { longitude, latitude, coordinateSystem }, (selection, message) => {
      if (!active) return;
      setPlace(selection);
      setNotice(message ?? '');
    })
      .then((instance) => {
        if (!active) {
          instance.destroy();
          return;
        }
        map.current = instance;
        setReady(true);
      })
      .catch((error: Error) => {
        if (active) setNotice(errorMessage(error));
      });
    return () => {
      active = false;
      searchCounter.value++;
      map.current?.destroy();
      map.current = null;
    };
  }, [open, longitude, latitude, coordinateSystem]);

  function toggle() {
    setPlace(null);
    setResults([]);
    setNotice(open ? '' : '正在加载地图');
    setQuery(address);
    setReady(false);
    setSearching(false);
    setOpen(!open);
  }

  async function search() {
    if (!map.current || !query.trim()) return;
    const request = ++searchGeneration.current.value;
    setSearching(true);
    setResults([]);
    try {
      const matches = await map.current.search(query.trim());
      if (request !== searchGeneration.current.value) return;
      setResults(matches);
      if (matches.length === 1) map.current?.select(matches[0]);
      else setNotice(matches.length ? '请选择搜索结果' : '没有找到这个地点，请换个关键词');
    } catch (error) {
      if (request === searchGeneration.current.value) setNotice(errorMessage(error));
    } finally {
      if (request === searchGeneration.current.value) setSearching(false);
    }
  }

  if (!mapConfigured()) return (
    <p className="text-sm text-balance text-ink-2">
      {compact ? '地图暂不可用' : '地图暂不可用，请选择常用地点或稍后再试。'}
    </p>
  );

  return (
    <div className="space-y-2">
      <button type="button" className={button} aria-expanded={open} onClick={toggle}>
        {open ? '关闭地图' : '地图选点'}
      </button>
      {open && (
        <section aria-labelledby={titleId} className="space-y-2 rounded-card border border-hairline p-3">
          <h3 id={titleId} className="font-semibold">
            选择地点
          </h3>
          <label htmlFor={searchId} className="text-sm">
            搜索地点
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id={searchId}
              className="min-h-11 min-w-0 flex-1 rounded-control border border-hairline-strong bg-surface px-3"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                void search();
              }}
            />
            <button
              type="button"
              className={button}
              disabled={!ready || searching || !query.trim()}
              onClick={() => void search()}
            >
              {searching ? '搜索中' : '搜索'}
            </button>
          </div>
          {results.length > 1 && (
            <ul className="max-h-44 overflow-auto">
              {results.map((result) => (
                <li key={result.id}>
                  <button
                    type="button"
                    className="min-h-11 w-full text-left"
                    onClick={() => {
                      map.current?.select(result);
                      setResults([]);
                    }}
                  >
                    {result.label} <span className="text-sm text-ink-3">{result.address}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div ref={container} className="h-64 overflow-hidden rounded-control bg-surface-2" />
          <p role="status" className="text-sm text-ink-2">
            {notice || place?.address || '点击地图或拖动图钉微调'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={!ready} onClick={() => map.current?.locate()}>
              使用当前位置
            </button>
            <button
              type="button"
              className={button}
              disabled={!place}
              onClick={() => {
                if (!place) return;
                onSelect(place);
                toggle();
              }}
            >
              使用这个地点
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

export default MapLocationPicker;
