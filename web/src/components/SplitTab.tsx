import { useMemo, useState } from 'react';
import { balances, settle, totals } from '../../../shared/split';
import { visitOrder } from '../../../shared/sketch';
import type { Expense, TripData } from '../../../shared/types';
import type { TripApi } from '../api';
import { canUseKakeibo } from '../config';
import { useChecks } from '../layout';
import { BulkBar, CheckAll, shiftOf } from './BulkBar';
import { KakeiboCard } from './KakeiboCard';
import { formatDate, newId, today, yen } from '../util';
import { Sheet } from './Sheet';

/**
 * 割り勘: 精算 (誰が誰にいくら)・支出の一覧・精算の記録。
 * PC (wide) では、左に支出の一覧 (チェックボックスでまとめて操作)、右に精算と家計簿を並べる
 */
export function SplitTab({
  data,
  api,
  token,
  me,
  wide,
  onChanged,
}: {
  data: TripData;
  api: TripApi;
  token: string;
  me?: string;
  wide?: boolean;
  onChanged: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<{ expense: Expense; isNew: boolean } | null>(null);
  const [error, setError] = useState('');
  const name = (id: string) => data.members.find((m) => m.id === id)?.name ?? '(外れた人)';

  const plan = useMemo(() => settle(balances(data.members, data.expenses, data.transfers), data.members), [data]);
  const sums = useMemo(() => totals(data.members, data.expenses), [data]);
  const total = data.expenses.reduce((s, e) => s + e.amount, 0);
  const byDate = useMemo(() => {
    const groups = new Map<string, Expense[]>();
    for (const e of [...data.expenses].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))) {
      groups.set(e.date, [...(groups.get(e.date) ?? []), e]);
    }
    return [...groups];
  }, [data.expenses]);

  // PC: チェックボックスで選んでまとめて操作
  const order = useMemo(() => byDate.flatMap(([, list]) => list.map((e) => e.id)), [byDate]);
  const checks = useChecks(order);
  const picked = data.expenses.filter((e) => checks.checked.has(e.id));
  const [bulkPayer, setBulkPayer] = useState('');
  const [bulkDate, setBulkDate] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState('');

  const run = async (f: () => Promise<unknown>) => {
    setError('');
    try {
      await f();
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /** 選んだ支出に 1 件ずつ同じ操作をする (途中で失敗したら、そこで止めて知らせる) */
  const bulk = async (f: (e: Expense) => Promise<unknown>) => {
    setBulkBusy(true);
    setBulkError('');
    let done = 0;
    try {
      for (const e of picked) {
        await f(e);
        done++;
      }
      checks.clear();
    } catch (e) {
      setBulkError(`${done} 件まで済みました。${(e as Error).message}`);
    } finally {
      setBulkBusy(false);
      await onChanged();
    }
  };

  const add = () =>
    setEditing({
      isNew: true,
      expense: { id: newId(), title: '', amount: 0, payer: me ?? data.members[0]!.id, for: data.members.map((m) => m.id), date: today() },
    });

  const settleCard = (
    <section className="card">
      <div className="split-head">
        <h2>精算</h2>
        <span className="muted small">合計 {yen(total)}</span>
      </div>
      {plan.length === 0 ? (
        <p className="muted">{data.expenses.length ? '精算はすべて終わっています 🎉' : '支出を入れると、ここに「誰が誰にいくら」が出ます'}</p>
      ) : (
        <ul className="list">
          {plan.map((s) => (
            <li key={`${s.from}>${s.to}`} className="row settle">
              <span className="grow">
                <b className={s.from === me ? 'me' : ''}>{name(s.from)}</b> → <b className={s.to === me ? 'me' : ''}>{name(s.to)}</b>
              </span>
              <span className="amount">{yen(s.amount)}</span>
              <button
                className="secondary"
                onClick={() =>
                  window.confirm(`${name(s.from)} が ${name(s.to)} に ${yen(s.amount)} 払ったことにしますか？`) &&
                  void run(() => api.addTransfer({ from: s.from, to: s.to, amount: s.amount, by: me }))
                }
              >
                払った
              </button>
            </li>
          ))}
        </ul>
      )}
      <details className="per-person" open={wide}>
        <summary className="small muted">ひとりあたり</summary>
        <table>
          <thead>
            <tr>
              <th />
              <th>払った</th>
              <th>負担</th>
            </tr>
          </thead>
          <tbody>
            {data.members.map((m) => (
              <tr key={m.id}>
                <td>{m.name}</td>
                <td>{yen(sums.get(m.id)?.paid ?? 0)}</td>
                <td>{yen(sums.get(m.id)?.owed ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      {error && <p className="error">{error}</p>}
    </section>
  );

  const expenses = (
    <section>
      <div className="split-head">
        <h2>支出</h2>
        <button className="primary" onClick={add}>
          ＋ 追加
        </button>
      </div>
      {!data.expenses.length && <p className="muted">まだありません</p>}
      {wide && <CheckAll count={checks.checked.size} total={order.length} onToggle={checks.toggleAll} />}
      {wide && (
        <BulkBar
          count={picked.length}
          summary={`合計 ${yen(picked.reduce((s, e) => s + e.amount, 0))}`}
          error={bulkError}
          onClear={checks.clear}
        >
          <span className="bulk-group">
            <select value={bulkPayer} onChange={(e) => setBulkPayer(e.target.value)} aria-label="払った人">
              <option value="">払った人…</option>
              {data.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
            <button className="secondary" disabled={bulkBusy || !bulkPayer} onClick={() => void bulk((e) => api.putExpense({ ...e, payer: bulkPayer }))}>
              にする
            </button>
          </span>
          <span className="bulk-group">
            <input type="date" value={bulkDate} onChange={(e) => setBulkDate(e.target.value)} aria-label="日付" />
            <button className="secondary" disabled={bulkBusy || !bulkDate} onClick={() => void bulk((e) => api.putExpense({ ...e, date: bulkDate }))}>
              の日にする
            </button>
          </span>
          <button
            className="secondary"
            disabled={bulkBusy}
            onClick={() => void bulk((e) => api.putExpense({ ...e, for: data.members.map((m) => m.id) }))}
          >
            全員の分にする
          </button>
          <button
            className="link danger"
            disabled={bulkBusy}
            onClick={() => window.confirm(`選んだ ${picked.length} 件の支出を消しますか？`) && void bulk((e) => api.removeExpense(e.id))}
          >
            消す
          </button>
        </BulkBar>
      )}
      {byDate.map(([date, list]) => (
        <div key={date}>
          <h3 className="date">{formatDate(date)}</h3>
          <ul className="list">
            {list.map((e) => (
              <li key={e.id} className={wide ? `check-row${checks.checked.has(e.id) ? ' on' : ''}` : undefined}>
                {wide && (
                  <input
                    type="checkbox"
                    className="sel"
                    aria-label={`${e.title} を選ぶ`}
                    checked={checks.checked.has(e.id)}
                    onChange={(ev) => checks.toggle(e.id, shiftOf(ev))}
                  />
                )}
                <button className="row expense" onClick={() => setEditing({ expense: e, isNew: false })}>
                  <span className="grow">
                    {e.title}
                    <span className="muted small">
                      {' '}
                      {name(e.payer)} が払った
                      {e.for.length === data.members.length ? '・全員' : `・${e.for.map(name).join('、')}`}
                      {e.pinId && data.pins.some((p) => p.id === e.pinId) && ` 📍${data.pins.find((p) => p.id === e.pinId)!.name}`}
                    </span>
                  </span>
                  <span className="amount">{yen(e.amount)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );

  const transfers = data.transfers.length > 0 && (
    <section>
      <h2>精算の記録</h2>
      <ul className="list">
        {[...data.transfers]
          .sort((a, b) => (a.at < b.at ? 1 : -1))
          .map((t) => (
            <li key={t.id} className="row">
              <span className="grow">
                {name(t.from)} → {name(t.to)} <span className="muted small">{formatDate(t.at.slice(0, 10))}</span>
              </span>
              <span className="amount">{yen(t.amount)}</span>
              <button className="link muted" onClick={() => window.confirm('この精算の記録を取り消しますか？') && void run(() => api.removeTransfer(t.id))}>
                取消
              </button>
            </li>
          ))}
      </ul>
    </section>
  );

  const kakeibo = canUseKakeibo() && <KakeiboCard data={data} token={token} me={me} />;

  return (
    <div className={`split-tab${wide ? ' wide' : ''}`}>
      {wide ? (
        <div className="split-cols">
          <div className="split-main">
            {expenses}
            {transfers}
          </div>
          <aside className="split-side">
            {settleCard}
            {kakeibo}
          </aside>
        </div>
      ) : (
        <>
          {settleCard}
          {expenses}
          {transfers}
          {kakeibo}
        </>
      )}

      {editing && (
        <ExpenseSheet
          key={editing.expense.id}
          data={data}
          expense={editing.expense}
          isNew={editing.isNew}
          onClose={() => setEditing(null)}
          onSave={async (e) => {
            await api.putExpense({ ...e, by: me });
            setEditing(null);
            await onChanged();
          }}
          onDelete={async () => {
            await api.removeExpense(editing.expense.id);
            setEditing(null);
            await onChanged();
          }}
        />
      )}
    </div>
  );
}

function ExpenseSheet({
  data,
  expense,
  isNew,
  onClose,
  onSave,
  onDelete,
}: {
  data: TripData;
  expense: Expense;
  isNew: boolean;
  onClose: () => void;
  onSave: (e: Expense) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [title, setTitle] = useState(expense.title);
  const [amount, setAmount] = useState(expense.amount ? String(expense.amount) : '');
  const [payer, setPayer] = useState(expense.payer);
  const [forIds, setForIds] = useState<string[]>(expense.for);
  const [date, setDate] = useState(expense.date);
  const [pinId, setPinId] = useState(expense.pinId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pins = useMemo(() => visitOrder(data.pins), [data.pins]);

  // 全角数字・カンマ・「円」も受け付ける
  const value = Number(amount.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[,，円\s]/g, ''));
  const valid = title.trim() && Number.isInteger(value) && value > 0 && forIds.length > 0 && date;
  const per = forIds.length ? Math.ceil(value / forIds.length) : 0;

  const toggle = (id: string) => setForIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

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
    <Sheet
      title={isNew ? '支出を追加' : '支出'}
      onClose={onClose}
      footer={
        <>
          {error && <p className="error">{error}</p>}
          <div className="actions">
            {!isNew && (
              <button className="link danger" disabled={busy} onClick={() => window.confirm('この支出を消しますか？') && void run(onDelete)}>
                消す
              </button>
            )}
            <button
              className="primary"
              disabled={busy || !valid}
              onClick={() =>
                void run(() =>
                  onSave({
                    ...expense,
                    title: title.trim(),
                    amount: value,
                    payer,
                    for: forIds,
                    date,
                    pinId: pinId && data.pins.some((p) => p.id === pinId) ? pinId : undefined,
                  }),
                )
              }
            >
              保存
            </button>
          </div>
        </>
      }
    >
      <label>
        内容
        <input value={title} maxLength={40} placeholder="例: 夕ごはん" autoFocus={isNew} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label>
        金額 (円)
        <input value={amount} inputMode="numeric" placeholder="3000" onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label>
        払った人
        <select value={payer} onChange={(e) => setPayer(e.target.value)}>
          {data.members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      <fieldset>
        <legend>
          誰の分？{' '}
          <button
            type="button"
            className="link small"
            onClick={() => setForIds(forIds.length === data.members.length ? [] : data.members.map((m) => m.id))}
          >
            {forIds.length === data.members.length ? 'すべて外す' : '全員'}
          </button>
        </legend>
        <div className="checks">
          {data.members.map((m) => (
            <label key={m.id} className={`check ${forIds.includes(m.id) ? 'on' : ''}`}>
              <input type="checkbox" checked={forIds.includes(m.id)} onChange={() => toggle(m.id)} />
              {m.name}
            </label>
          ))}
        </div>
        {valid && <p className="muted small">ひとり 約 {yen(per)}</p>}
      </fieldset>
      <label>
        日付
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </label>
      {pins.length > 0 && (
        <label>
          場所 (任意)
          <select value={pinId} onChange={(e) => setPinId(e.target.value)}>
            <option value="">なし</option>
            {pins.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </Sheet>
  );
}
