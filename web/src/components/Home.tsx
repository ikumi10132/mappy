import { useEffect, useState } from 'react';
import type { OwnedTrip } from '../../../shared/types';
import { ownerApi } from '../api';
import { forgetTrip, recentTrips, shareLink, type RecentTrip } from '../util';
import { logView } from '../wakalabo-log';
import { isLoggedIn, login, logout } from '../wsso-client';

const open = (token: string) => (location.hash = `t=${token}`);

/** ホーム: この端末で開いた旅行と、(ログインしていれば) 自分が作った旅行 */
export function Home() {
  const [recent, setRecent] = useState<RecentTrip[]>(recentTrips);
  const loggedIn = isLoggedIn();
  useEffect(() => logView('ホーム'), []);

  return (
    <div className="page">
      <header className="top">
        <h1>
          <span className="logo">🗺</span> mappy
        </h1>
        {loggedIn && (
          <button className="link" onClick={logout}>
            ログアウト
          </button>
        )}
      </header>
      <p className="muted lead">旅行の割り勘と、行った場所の地図。招待リンクを送れば、みんなで書き込めます。</p>

      {recent.length > 0 && (
        <section>
          <h2>この端末で開いた旅行</h2>
          <ul className="list">
            {recent.map((r) => (
              <li key={r.token} className="row">
                <button className="row-main" onClick={() => open(r.token)}>
                  {r.name}
                </button>
                <button
                  className="link muted"
                  onClick={() => {
                    forgetTrip(r.token);
                    setRecent(recentTrips());
                  }}
                >
                  一覧から外す
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {loggedIn ? (
        <OwnerTrips />
      ) : (
        <section className="card">
          <h2>旅行を作る</h2>
          <p className="muted">旅行を作るには wakalabo のアカウントでログインします。メンバーはログインなしで、招待リンクから参加できます。</p>
          <button className="primary" onClick={login}>
            ログイン
          </button>
        </section>
      )}
    </div>
  );
}

function OwnerTrips() {
  const [trips, setTrips] = useState<OwnedTrip[] | null>(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [members, setMembers] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  const load = () =>
    ownerApi
      .list()
      .then(setTrips)
      .catch((e: Error) => setError(e.message));
  useEffect(() => void load(), []);

  const create = async () => {
    setBusy(true);
    setError('');
    try {
      const names = members.split(/[\n,、，]/).map((s) => s.trim()).filter(Boolean);
      const trip = await ownerApi.create(name, names);
      setName('');
      setMembers('');
      open(trip.token);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const share = async (t: OwnedTrip) => {
    const r = await shareLink(t.name, t.token);
    if (r === 'copied') setNotice('招待リンクをコピーしました');
  };

  const relink = async (t: OwnedTrip) => {
    if (!window.confirm(`「${t.name}」の招待リンクを作り直しますか？\n今のリンクは使えなくなります (メンバーには新しいリンクを送り直してください)`)) return;
    try {
      const next = await ownerApi.relink(t.id);
      forgetTrip(t.token);
      await load();
      await share(next);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const remove = async (t: OwnedTrip) => {
    if (!window.confirm(`「${t.name}」を消しますか？\nピン・支出・精算の記録もすべて消え、元に戻せません`)) return;
    try {
      await ownerApi.remove(t.id);
      forgetTrip(t.token);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <>
      <section>
        <h2>作った旅行</h2>
        {trips === null && !error && <p className="muted">読み込み中…</p>}
        {trips?.length === 0 && <p className="muted">まだありません</p>}
        <ul className="list">
          {trips?.map((t) => (
            <li key={t.id} className="row">
              <button className="row-main" onClick={() => open(t.token)}>
                {t.name}
              </button>
              <button className="link" onClick={() => void share(t)}>
                招待
              </button>
              <details className="more">
                <summary aria-label="その他">…</summary>
                <div className="menu">
                  <button onClick={() => void relink(t)}>リンクを作り直す</button>
                  <button className="danger" onClick={() => void remove(t)}>
                    旅行を消す
                  </button>
                </div>
              </details>
            </li>
          ))}
        </ul>
        {notice && <p className="notice">{notice}</p>}
      </section>

      <section className="card">
        <h2>旅行を作る</h2>
        <label>
          旅行の名前
          <input value={name} maxLength={40} placeholder="例: 京都 冬旅" onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          メンバー (改行かカンマで区切る。自分も入れる)
          <textarea value={members} rows={3} placeholder={'あや\nけん\nみく'} onChange={(e) => setMembers(e.target.value)} />
        </label>
        {error && <p className="error">{error}</p>}
        <button className="primary" disabled={busy || !name.trim() || !members.trim()} onClick={() => void create()}>
          作る
        </button>
      </section>
    </>
  );
}
