import { useMemo, useState } from 'react';
import { balances, settle, totals } from '../../../shared/split';
import { visitOrder } from '../../../shared/sketch';
import type { Expense, TripData } from '../../../shared/types';
import type { TripApi } from '../api';
import { canUseKakeibo } from '../config';
import { KakeiboCard } from './KakeiboCard';
import { formatDate, newId, today, yen } from '../util';
import { Sheet } from './Sheet';

/** 割り勘: 精算 (誰が誰にいくら)・支出の一覧・精算の記録 */
export function SplitTab({
  data,
  api,
  token,
  me,
  onChanged,
}: {
  data: TripData;
  api: TripApi;
  token: string;
  me?: string;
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

  const run = async (f: () => Promise<unknown>) => {
    setError('');
    try {
      await f();
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const add = () =>
    setEditing({
      isNew: true,
      expense: { id: newId(), title: '', amount: 0, payer: me ?? data.members[0]!.id, for: data.members.map((m) => m.id), date: today() },
    });

  return (
    <div className="split-tab">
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
        <details className="per-person">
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
      </section>
      {error && <p className="error">{error}</p>}

      <section>
        <div className="split-head">
          <h2>支出</h2>
          <button className="primary" onClick={add}>
            ＋ 追加
          </button>
        </div>
        {!data.expenses.length && <p className="muted">まだありません</p>}
        {byDate.map(([date, list]) => (
          <div key={date}>
            <h3 className="date">{formatDate(date)}</h3>
            <ul className="list">
              {list.map((e) => (
                <li key={e.id}>
                  <button className="row expense" onClick={() => setEditing({ expense: e, isNew: false })}>
                    <span className="grow">
                      {e.title}
                      <span className="muted small">
                        {' '}
                        {name(e.payer)} が払った
                        {e.for.length === data.members.length ? '・全員' : `・${e.for.map(name).join('、')}`}
                        {e.pinId && data.pins.some((p) => p.id === e.pinId) && ` 📍${data.pins.find((p) => p.id === e.pinId)!.name}`}
                        {e.fromKakeibo && ' 📒家計簿から'}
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

      {data.transfers.length > 0 && (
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
      )}

      {canUseKakeibo() && <KakeiboCard data={data} token={token} me={me} />}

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
    <Sheet title={isNew ? '支出を追加' : '支出'} onClose={onClose}>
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
    </Sheet>
  );
}
