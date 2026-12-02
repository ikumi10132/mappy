import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { sketchLine, visitOrder } from '../../../shared/sketch';
import type { Pin, TripData } from '../../../shared/types';
import type { TripApi } from '../api';
import { formatVisited, fromLocalInput, newId, toLocalInput, yen } from '../util';
import { Sheet } from './Sheet';

/** ピンがまだないときの表示 (日本全体) */
const JAPAN: L.LatLngTuple = [36.2, 138.25];
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>';

type Draft = { pin: Pin; isNew: boolean };

const numberIcon = (n: number, active: boolean) =>
  L.divIcon({
    className: '',
    html: `<div class="pin${active ? ' active' : ''}">${n}</div>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  });

export function MapTab({ data, api, me, onChanged }: { data: TripData; api: TripApi; me?: string; onChanged: () => Promise<void> }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const fittedRef = useRef(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState('');
  const ordered = useMemo(() => visitOrder(data.pins), [data.pins]);

  // 新しいピンの下書き (地図をタップした場所 / いまいる場所)
  const startNew = (lat: number, lng: number) =>
    setDraft({ isNew: true, pin: { id: newId(), lat, lng, name: '', visitedAt: new Date().toISOString(), by: me } });
  const startNewRef = useRef(startNew);
  startNewRef.current = startNew;

  // 地図を作る (最初の 1 回)
  useEffect(() => {
    if (!boxRef.current) return;
    const map = L.map(boxRef.current, { zoomControl: false, attributionControl: true }).setView(JAPAN, 5);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    L.tileLayer(TILE_URL, { maxZoom: 19, attribution: ATTRIBUTION }).addTo(map);
    map.attributionControl.setPrefix(false);
    map.on('click', (e: L.LeafletMouseEvent) => startNewRef.current(e.latlng.lat, e.latlng.lng));
    layerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    // 画面の大きさが変わったら地図を合わせる (ResizeObserver がない古い Safari は画面の回転などで)
    const fit = () => map.invalidateSize();
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
    if (resize) resize.observe(boxRef.current);
    else window.addEventListener('resize', fit);
    return () => {
      if (resize) resize.disconnect();
      else window.removeEventListener('resize', fit);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // ピンと線を描き直す
  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();
    const line = sketchLine(ordered);
    if (line.length > 1) {
      // 下に太い白、上に色の線を重ねて、マーカーで描いたような線にする
      L.polyline(line, { color: '#fff', weight: 8, opacity: 0.7, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(layer);
      L.polyline(line, { color: '#e4572e', weight: 4, opacity: 0.85, lineCap: 'round', lineJoin: 'round', dashArray: '1 9', interactive: false }).addTo(layer);
      L.polyline(line, { color: '#e4572e', weight: 2.5, opacity: 0.6, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(layer);
    }
    ordered.forEach((p, i) => {
      L.marker([p.lat, p.lng], { icon: numberIcon(i + 1, draft?.pin.id === p.id), title: p.name })
        .on('click', () => setDraft({ isNew: false, pin: p }))
        .addTo(layer);
    });
    if (!fittedRef.current && ordered.length) {
      fittedRef.current = true;
      fitAll();
    }
    // fitAll は map と ordered だけを使う
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ordered, draft?.pin.id]);

  function fitAll() {
    const map = mapRef.current;
    if (!map || !ordered.length) return;
    const fit = () => {
      if (ordered.length === 1) map.setView([ordered[0]!.lat, ordered[0]!.lng], 15);
      else map.fitBounds(L.latLngBounds(ordered.map((p) => [p.lat, p.lng] as L.LatLngTuple)), { padding: [40, 40] });
    };
    // ズームのアニメーション中 (「いまここ」の直後など) は Leaflet が次のズームを無視するので、終わってから合わせる
    if ((map as L.Map & { _animatingZoom?: boolean })._animatingZoom) map.once('zoomend', fit);
    else {
      map.stop();
      fit();
    }
  }

  const locate = () => {
    if (!navigator.geolocation) return setError('この端末では現在地を使えません');
    setLocating(true);
    setError('');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const { latitude, longitude } = pos.coords;
        mapRef.current?.setView([latitude, longitude], Math.max(mapRef.current.getZoom(), 15));
        startNew(latitude, longitude);
      },
      (e) => {
        setLocating(false);
        setError(e.code === e.PERMISSION_DENIED ? '位置情報の利用が許可されていません (設定で許可するか、地図をタップしてください)' : '現在地がわかりませんでした');
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 30_000 },
    );
  };

  const focus = (p: Pin) => {
    mapRef.current?.setView([p.lat, p.lng], Math.max(mapRef.current.getZoom(), 15));
    setDraft({ isNew: false, pin: p });
  };

  return (
    <div className="map-tab">
      <div className="map-wrap">
        <div ref={boxRef} className="map" />
        <div className="map-actions">
          <button className="primary" disabled={locating} onClick={locate}>
            {locating ? '現在地を確認中…' : '📍 いまここ'}
          </button>
          {ordered.length > 1 && (
            <button className="secondary" onClick={fitAll}>
              全体
            </button>
          )}
        </div>
        {!ordered.length && <p className="map-hint">地図をタップするか「いまここ」で、行った場所にピンを立てよう</p>}
      </div>
      {error && <p className="error">{error}</p>}

      {ordered.length > 0 && (
        <ol className="pin-list">
          {ordered.map((p, i) => (
            <li key={p.id}>
              <button onClick={() => focus(p)}>
                <span className="pin small">{i + 1}</span>
                <span className="grow">{p.name}</span>
                <span className="muted small">{formatVisited(p.visitedAt)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}

      {draft && (
        <PinSheet
          key={draft.pin.id}
          draft={draft}
          spent={data.expenses.filter((e) => e.pinId === draft.pin.id).reduce((s, e) => s + e.amount, 0)}
          onClose={() => setDraft(null)}
          onSave={async (p) => {
            await api.putPin({ ...p, by: draft.isNew ? me : p.by });
            setDraft(null);
            await onChanged();
          }}
          onDelete={async () => {
            await api.removePin(draft.pin.id);
            setDraft(null);
            await onChanged();
          }}
        />
      )}
    </div>
  );
}

function PinSheet({
  draft,
  spent,
  onClose,
  onSave,
  onDelete,
}: {
  draft: Draft;
  spent: number;
  onClose: () => void;
  onSave: (p: Pin) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [name, setName] = useState(draft.pin.name);
  const [when, setWhen] = useState(toLocalInput(new Date(draft.pin.visitedAt)));
  const [memo, setMemo] = useState(draft.pin.memo ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await f();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Sheet title={draft.isNew ? 'ピンを立てる' : 'ピン'} onClose={onClose}>
      <label>
        場所の名前
        <input value={name} maxLength={40} placeholder="例: 清水寺" autoFocus={draft.isNew} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        行った日時 (この順に線でつなぎます)
        <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
      </label>
      <label>
        メモ
        <textarea value={memo} rows={2} maxLength={300} onChange={(e) => setMemo(e.target.value)} />
      </label>
      {spent > 0 && <p className="muted small">ここで使ったお金: {yen(spent)}</p>}
      {error && <p className="error">{error}</p>}
      <div className="actions">
        {!draft.isNew && (
          <button className="link danger" disabled={busy} onClick={() => window.confirm('このピンを消しますか？') && void run(onDelete)}>
            消す
          </button>
        )}
        <button
          className="primary"
          disabled={busy || !name.trim()}
          onClick={() =>
            void run(async () => {
              const visitedAt = fromLocalInput(when);
              if (!visitedAt) throw new Error('日時を入力してください');
              await onSave({ ...draft.pin, name: name.trim(), visitedAt, memo: memo.trim() || undefined });
            })
          }
        >
          {draft.isNew ? '立てる' : '保存'}
        </button>
      </div>
    </Sheet>
  );
}
