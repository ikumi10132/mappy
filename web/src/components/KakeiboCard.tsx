import { useEffect, useMemo, useState } from 'react';
import { memberShares } from '../../../shared/split';
import type { KakeiboStatus, TripData } from '../../../shared/types';
import { ApiError, kakeiboApi } from '../api';
import { yen } from '../util';

/**
 * 家計簿 (MyKakeibo!) との連携。W-SSO でログインしていて家計簿を使える人にだけ表示する (TripView で canUseKakeibo を確認)。
 * - 自分の名前を選んで連携すると、この旅行での「自分の負担分」だけが家計簿に入る (支出が変わるたびに自動で直る)
 * - 家計簿の明細で「旅行費用にする」を押すと、その明細は家計簿の集計から外れ、この旅行の支出になる
 */
export function KakeiboCard({ data, token, me }: { data: TripData; token: string; me?: string }) {
  const api = useMemo(() => kakeiboApi(token), [token]);
  const [status, setStatus] = useState<KakeiboStatus | null>(null);
  const [hidden, setHidden] = useState(false);
  const [memberId, setMemberId] = useState(me ?? '');
  const [categoryId, setCategoryId] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = async () => {
    try {
      const s = await api.status();
      setStatus(s);
      if (!s.link && !categoryId) setCategoryId(s.categories.find((c) => /旅/.test(c.label))?.id ?? '');
    } catch (e) {
      // ログインが切れた・権限がない (401 / 403) ときは出さない
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) setHidden(true);
      else setError((e as Error).message);
    }
  };
  // 支出が変わると、サーバーが負担分を家計簿に反映し直すので、表示も読み直す
  const expenseKey = data.expenses.map((e) => `${e.id}:${e.amount}:${e.for.join(',')}`).join('|');
  useEffect(() => void load(), [expenseKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!memberId && me) setMemberId(me);
  }, [me, memberId]);

  const run = async (f: () => Promise<string>) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      setMessage(await f());
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (hidden || !status) return null;
  const link = status.link;
  const name = (id: string) => data.members.find((m) => m.id === id)?.name ?? '(外れた人)';
  const myShare = link ? [...memberShares(data.members, data.expenses, link.memberId).values()].reduce((s, v) => s + v, 0) : 0;
  const synced = status.synced.reduce((s, v) => s + v.amount, 0);
  const category = (id: string | null) => status.categories.find((c) => c.id === id);

  return (
    <section className="card kakeibo-card">
      <h2>📒 家計簿と連携</h2>
      {!link ? (
        <>
          <p className="muted small">
            この旅行での<strong>あなたの負担分だけ</strong>が、MyKakeibo! に入ります。家計簿の明細で「旅行費用にする」を押すと、その明細は家計簿の集計から外れて、この旅行の支出になります。
          </p>
          <label>
            この旅行でのあなた
            <select value={memberId} onChange={(e) => setMemberId(e.target.value)}>
              <option value="">選んでください</option>
              {data.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            家計簿のカテゴリー
            <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">あとで選ぶ (家計簿の「未確認」に入る)</option>
              {status.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.icon} {c.label}
                </option>
              ))}
            </select>
          </label>
          <button
            className="primary"
            disabled={busy || !memberId}
            onClick={() =>
              void run(async () => {
                const r = await api.link(memberId, categoryId || null);
                return `連携しました (${r.added} 件を家計簿に入れました)`;
              })
            }
          >
            連携する
          </button>
        </>
      ) : (
        <>
          <p className="small">
            <b>{name(link.memberId)}</b> として連携中・カテゴリー {category(link.categoryId)?.label ?? '未確認'}
          </p>
          <p className="kakeibo-sum">
            家計簿に入っている負担分 <b>{yen(synced)}</b>
            <span className="muted small">（{status.synced.length} 件）</span>
          </p>
          {synced !== myShare && <p className="muted small">いまの負担分は {yen(myShare)} です。「今すぐ反映」で家計簿を合わせられます。</p>}
          <p className="muted small">家計簿の明細で「旅行費用にする」を押すと、この旅行の支出 (あなたが払った・全員の分) になります。</p>
          <div className="actions">
            <button
              className="link danger"
              disabled={busy}
              onClick={() =>
                window.confirm('家計簿との連携をやめますか？\n家計簿に入れた負担分の明細は消えます (旅行費用にした明細はそのまま)') &&
                void run(async () => {
                  await api.unlink();
                  return '連携をやめました';
                })
              }
            >
              連携をやめる
            </button>
            <button
              className="secondary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const r = await api.sync();
                  return r.added + r.updated + r.removed ? `反映しました (追加 ${r.added}・変更 ${r.updated}・削除 ${r.removed})` : '家計簿はもう最新です';
                })
              }
            >
              今すぐ反映
            </button>
          </div>
        </>
      )}
      {message && <p className="notice">{message}</p>}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
