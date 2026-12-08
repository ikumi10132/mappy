import { useEffect, useMemo, useState } from 'react';
import type { KakeiboStatus, ReflectMode, TripData } from '../../../shared/types';
import { ApiError, kakeiboApi } from '../api';
import { formatDay, storage, yen } from '../util';

/**
 * 家計簿 (MyKakeibo!) との連携。W-SSO でログインしていて家計簿を使える人にだけ表示する (SplitTab で canUseKakeibo を確認)。
 * - 「家計簿に反映」で、旅行の費用を旅行の最終日に 1 件だけ家計簿に入れる (金額は割り勘の自分の負担額か手入力)。押すたびに入れ直す
 * - 家計簿の明細で「旅行費用にする」を押すと、その明細は家計簿の一覧・集計から外れ、この旅行の支出になる
 */
export function KakeiboCard({ data, token, me }: { data: TripData; token: string; me?: string }) {
  const api = useMemo(() => kakeiboApi(token), [token]);
  const [status, setStatus] = useState<KakeiboStatus | null>(null);
  const [hidden, setHidden] = useState(false);
  const [memberId, setMemberId] = useState(me ?? '');
  const [categoryId, setCategoryId] = useState('');
  // 金額の決め方は、この端末で旅行ごとに覚えておく
  const modeKey = `mappy.kakeibo.${data.trip.id}`;
  const [mode, setModeState] = useState<ReflectMode>(() => storage.get<ReflectMode>(modeKey, 'share'));
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const setMode = (m: ReflectMode) => {
    setModeState(m);
    storage.set(modeKey, m);
  };

  const load = async () => {
    try {
      const s = await api.status();
      setStatus(s);
      if (!s.link && !categoryId) setCategoryId(s.categories.find((c) => /旅/.test(c.label))?.id ?? '');
      if (s.reflected?.mode === 'manual' && !manual) {
        setMode('manual');
        setManual(String(s.reflected.amount));
      }
    } catch (e) {
      // ログインが切れた・権限がない (401 / 403) ときは出さない
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) setHidden(true);
      else setError((e as Error).message);
    }
  };
  // 支出や日程が変わると負担額・最終日が変わるので、読み直す
  const key = `${data.expenses.map((e) => `${e.id}:${e.amount}:${e.for.join(',')}`).join('|')}#${data.days?.end ?? ''}#${data.plans.length}`;
  useEffect(() => void load(), [key]); // eslint-disable-line react-hooks/exhaustive-deps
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
  const category = (id: string | null) => status.categories.find((c) => c.id === id);
  const manualValue = Number(manual.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[,，円\s]/g, ''));
  const manualOk = Number.isInteger(manualValue) && manualValue > 0;
  const amount = mode === 'share' ? status.share : manualOk ? manualValue : 0;
  const r = status.reflected;
  const upToDate = !!r && r.amount === amount && r.date === status.lastDay && r.mode === mode;

  return (
    <section className="card kakeibo-card">
      <h2>📒 家計簿と連携</h2>
      {!link ? (
        <>
          <p className="muted small">
            旅行の費用を、MyKakeibo! に<strong>旅行の最終日の 1 件</strong>として入れます。金額は割り勘の自分の負担額か、手入力した金額です。
            家計簿の明細で「旅行費用にする」を押すと、その明細は家計簿から外れて、この旅行の支出になります。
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
                await api.link(memberId, categoryId || null);
                return '連携しました。金額を決めて「家計簿に反映」を押してください';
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
          <fieldset className="reflect">
            <legend className="small muted">家計簿に入れる金額</legend>
            <label className="radio">
              <input type="radio" name="reflect-mode" checked={mode === 'share'} onChange={() => setMode('share')} />
              割り勘の自分の負担額 <b>{yen(status.share)}</b>
            </label>
            <label className="radio">
              <input type="radio" name="reflect-mode" checked={mode === 'manual'} onChange={() => setMode('manual')} />
              手入力
              <input
                className="reflect-amount"
                value={manual}
                inputMode="numeric"
                placeholder="金額"
                onFocus={() => setMode('manual')}
                onChange={(e) => setManual(e.target.value)}
              />
              円
            </label>
          </fieldset>
          <p className="muted small">
            入れる日: {formatDay(status.lastDay)} (旅行の最終日)・
            {r ? `いま家計簿に ${yen(r.amount)}${r.date ? ` (${formatDay(r.date)})` : ''}` : 'まだ家計簿に入れていません'}
          </p>
          <div className="actions">
            <button
              className="link danger"
              disabled={busy}
              onClick={() =>
                window.confirm('家計簿との連携をやめますか？\n家計簿に入れた旅行の費用の明細は消えます (旅行費用にした明細はそのまま)') &&
                void run(async () => {
                  await api.unlink();
                  return '連携をやめました';
                })
              }
            >
              連携をやめる
            </button>
            <button
              className="primary"
              disabled={busy || (mode === 'manual' && !manualOk) || (upToDate && !!r)}
              onClick={() =>
                void run(async () => {
                  const done = await api.reflect(mode, mode === 'manual' ? manualValue : undefined);
                  return done ? `家計簿に ${yen(done.amount)} を入れました (${formatDay(done.date)})` : '負担額が 0 円なので、家計簿の明細を消しました';
                })
              }
            >
              {upToDate ? '反映済み' : '家計簿に反映'}
            </button>
          </div>
        </>
      )}
      {message && <p className="notice">{message}</p>}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
