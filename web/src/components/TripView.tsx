import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TripData } from '../../../shared/types';
import { ApiError, tripApi } from '../api';
import { rememberTrip, shareLink, storage } from '../util';
import { useWide } from '../layout';
import { logView } from '../wakalabo-log';
import { MapTab, type MapFocus } from './MapTab';
import { Members } from './Members';
import { PlanTab } from './PlanTab';
import { Sheet } from './Sheet';
import { SplitTab } from './SplitTab';

type Tab = 'plan' | 'map' | 'split';
const TAB_NAMES: Record<Tab, string> = { plan: 'しおり', map: '地図', split: '割り勘' };
const POLL_MS = 30_000;

/**
 * 招待リンクで開いた旅行 (しおり・地図・割り勘のタブ)。
 * PC (広い画面) では、タブを上に出し、しおりの横に地図をいつも出す
 */
export function TripView({ token, onClose }: { token: string; onClose: () => void }) {
  const api = useMemo(() => tripApi(token), [token]);
  const [data, setData] = useState<TripData | null>(null);
  const [error, setError] = useState('');
  // 旅行を開いたら、いつもしおりから
  const [tab, setTab] = useState<Tab>('plan');
  const [focus, setFocus] = useState<MapFocus | undefined>();
  const [me, setMeState] = useState<string | undefined>();
  const [showMembers, setShowMembers] = useState(false);
  /** 「あなたは誰？」を閉じたら、この画面ではもう聞かない */
  const [askMe, setAskMe] = useState(true);
  const [notice, setNotice] = useState('');
  const wide = useWide();

  const reload = useCallback(async () => {
    try {
      const d = await api.get();
      setData(d);
      setError('');
      rememberTrip({ token, name: d.trip.name });
      setMeState((cur) => cur ?? storage.get<string | undefined>(`mappy.me.${d.trip.id}`, undefined));
    } catch (e) {
      // 通信できないだけなら、今の表示のまま
      if (e instanceof ApiError && e.status !== 0) setError(e.message);
      else if (!data) setError((e as Error).message);
    }
    // data は初回の判定にしか使わない
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, token]);

  useEffect(() => {
    void reload();
    // 30 秒ごとと、アプリに戻ってきたときに読み直す (ほかの人の書き込みを反映する)
    const timer = window.setInterval(() => document.visibilityState === 'visible' && void reload(), POLL_MS);
    const onVisible = () => document.visibilityState === 'visible' && void reload();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reload]);

  useEffect(() => {
    logView(TAB_NAMES[tab]);
  }, [tab]);

  const setMe = (id: string) => {
    if (!data) return;
    storage.set(`mappy.me.${data.trip.id}`, id);
    setMeState(id);
  };

  if (error && !data) {
    return (
      <div className="page">
        <p className="error">{error}</p>
        <button className="link" onClick={onClose}>
          ホームへ
        </button>
      </div>
    );
  }
  if (!data) return <div className="center muted">読み込み中…</div>;

  const meValid = me && data.members.some((m) => m.id === me) ? me : undefined;

  const tabButtons = (
    <>
      <button className={tab === 'plan' ? 'on' : ''} onClick={() => setTab('plan')}>
        📖 しおり
      </button>
      <button
        className={tab === 'map' ? 'on' : ''}
        onClick={() => {
          setFocus(undefined);
          setTab('map');
        }}
      >
        🗺 地図
      </button>
      <button className={tab === 'split' ? 'on' : ''} onClick={() => setTab('split')}>
        💴 割り勘
      </button>
    </>
  );

  const planTab = (
    <PlanTab
      data={data}
      api={api}
      me={meValid}
      wide={wide}
      onChanged={reload}
      onShowOnMap={(p) => {
        if (!p.place) return;
        setFocus({ lat: p.place.lat, lng: p.place.lng, planId: p.id, key: Date.now() });
        // PC では横の地図を動かすだけ
        if (!wide) setTab('map');
      }}
    />
  );

  return (
    <div className={`trip${wide ? ' wide' : ''}`}>
      <header className="top trip-top">
        <button className="icon-btn" onClick={onClose} aria-label="ホームへ">
          ‹
        </button>
        <h1 className="trip-name">{data.trip.name}</h1>
        {wide && <nav className="top-tabs">{tabButtons}</nav>}
        <button
          className="link"
          onClick={async () => {
            if ((await shareLink(data.trip.name, token)) === 'copied') {
              setNotice('招待リンクをコピーしました');
              window.setTimeout(() => setNotice(''), 2500);
            }
          }}
        >
          招待
        </button>
        <button className="chip" onClick={() => setShowMembers(true)}>
          👥 {data.members.find((m) => m.id === meValid)?.name ?? 'あなたは？'}
        </button>
      </header>
      {notice && <p className="toast">{notice}</p>}
      {error && <p className="error banner">{error}</p>}

      {wide && tab === 'plan' ? (
        <main className="trip-main panes">
          <div className="pane-list scroll-box">{planTab}</div>
          <div className="pane-map">
            <MapTab data={data} api={api} me={meValid} onChanged={reload} focusOn={focus} compact />
          </div>
        </main>
      ) : (
        <main className={`trip-main scroll-box tab-${tab}`}>
          {tab === 'plan' ? (
            planTab
          ) : tab === 'map' ? (
            <MapTab data={data} api={api} me={meValid} onChanged={reload} focusOn={focus} />
          ) : (
            <SplitTab data={data} api={api} token={token} me={meValid} wide={wide} onChanged={reload} />
          )}
        </main>
      )}

      {!wide && <nav className="tabs">{tabButtons}</nav>}

      {(showMembers || (!meValid && askMe)) && (
        <Sheet
          title={meValid ? 'メンバー' : 'あなたは誰ですか？'}
          onClose={() => {
            setShowMembers(false);
            setAskMe(false);
          }}
        >
          <Members
            data={data}
            api={api}
            me={meValid}
            onPick={(id) => {
              setMe(id);
              setShowMembers(false);
            }}
            onChanged={reload}
          />
        </Sheet>
      )}
    </div>
  );
}
