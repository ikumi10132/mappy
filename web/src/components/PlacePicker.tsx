import L from 'leaflet';
import { useEffect, useRef, useState } from 'react';
import type { Pin, Place } from '../../../shared/types';
import { ATTRIBUTION, TILE_URL } from '../map';

/** 地名検索 (OpenStreetMap の Nominatim)。使い方の決まりで、入力のたびではなく「検索」を押したときだけ呼ぶ */
export const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';

interface Hit {
  name: string;
  detail: string;
  lat: number;
  lng: number;
}

async function search(q: string): Promise<Hit[]> {
  const url = `${NOMINATIM_URL}?format=jsonv2&limit=5&accept-language=ja&q=${encodeURIComponent(q)}`;
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    throw new Error('検索できませんでした。電波のよいところでやり直すか、地図をタップしてください');
  }
  if (!res.ok) throw new Error(`検索できませんでした (${res.status})。地図をタップして決めてください`);
  const list = (await res.json()) as { name?: string; display_name: string; lat: string; lon: string }[];
  return list.map((r) => {
    const parts = r.display_name.split(',').map((s) => s.trim());
    return { name: r.name || parts[0] || q, detail: parts.slice(1, 4).join(' '), lat: Number(r.lat), lng: Number(r.lon) };
  });
}

/**
 * 予定の場所を決める: 地名で検索するか、小さな地図をタップする。
 * 地図は、決まっている場所 → 行った場所 (ピン) → 日本全体 の順で表示する
 */
export function PlacePicker({ value, title, pins, onChange }: { value?: Place; title: string; pins: Pin[]; onChange: (p: Place | undefined) => void }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const [q, setQ] = useState(value?.name ?? title);
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const latest = useRef({ value, title, onChange });
  latest.current = { value, title, onChange };

  useEffect(() => {
    if (!boxRef.current) return;
    const map = L.map(boxRef.current, { zoomControl: false, attributionControl: true });
    L.tileLayer(TILE_URL, { maxZoom: 19, attribution: ATTRIBUTION }).addTo(map);
    map.attributionControl.setPrefix(false);
    const last = pins[pins.length - 1];
    if (value) map.setView([value.lat, value.lng], 15);
    else if (last) map.setView([last.lat, last.lng], 13);
    else map.setView([36.2, 138.25], 5);
    map.on('click', (e: L.LeafletMouseEvent) => {
      const { value: v, title: t, onChange: set } = latest.current;
      set({ name: v?.name || t.trim() || '予定の場所', lat: e.latlng.lat, lng: e.latlng.lng });
    });
    mapRef.current = map;
    // シートが開くアニメーションのあとに大きさを合わせる
    const timer = window.setTimeout(() => map.invalidateSize(), 300);
    return () => {
      window.clearTimeout(timer);
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
    // 地図は最初の 1 回だけ作る
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 決まった場所に印を付ける
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    markerRef.current?.remove();
    markerRef.current = null;
    if (!value) return;
    markerRef.current = L.marker([value.lat, value.lng], {
      icon: L.divIcon({ className: '', html: '<div class="pin plan">予</div>', iconSize: [30, 30], iconAnchor: [15, 15] }),
    }).addTo(map);
  }, [value]);

  const run = async () => {
    if (!q.trim()) return;
    setBusy(true);
    setError('');
    try {
      const list = await search(q.trim());
      setHits(list);
      if (!list.length) setError('見つかりませんでした。別の言い方で探すか、地図をタップしてください');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const pick = (h: Hit) => {
    onChange({ name: h.name.slice(0, 40), lat: h.lat, lng: h.lng });
    setHits(null);
    mapRef.current?.setView([h.lat, h.lng], 15);
  };

  return (
    <div className="place-picker">
      <div className="inline-form">
        <input
          value={q}
          placeholder="場所の名前で探す (例: 清水寺)"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void run();
            }
          }}
        />
        <button type="button" disabled={busy || !q.trim()} onClick={() => void run()}>
          {busy ? '…' : '検索'}
        </button>
      </div>
      {hits && hits.length > 0 && (
        <ul className="list hits">
          {hits.map((h, i) => (
            <li key={i}>
              <button type="button" className="row" onClick={() => pick(h)}>
                <span className="grow">
                  {h.name}
                  <span className="muted small"> {h.detail}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="error small">{error}</p>}
      <div ref={boxRef} className="mini-map" />
      <p className="muted small">
        {value ? (
          <>
            📍 {value.name}{' '}
            <button type="button" className="link small" onClick={() => onChange(undefined)}>
              場所をはずす
            </button>
          </>
        ) : (
          '地図をタップしても場所を決められます'
        )}
      </p>
      {value && (
        <label>
          場所の名前
          <input value={value.name} maxLength={40} onChange={(e) => onChange({ ...value, name: e.target.value })} />
        </label>
      )}
    </div>
  );
}
