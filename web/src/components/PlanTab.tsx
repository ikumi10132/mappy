import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { dayList, dayNumber, isVisited, sortPlans, whereNow } from '../../../shared/itinerary';
import type { Days, Plan, TripData } from '../../../shared/types';
import type { TripApi } from '../api';
import { useChecks } from '../layout';
import { markVisited, unmarkVisited } from '../plan-actions';
import { formatDay, newId, nowTime, today, yen } from '../util';
import { BulkBar, CheckAll, shiftOf } from './BulkBar';
import { PlacePicker } from './PlacePicker';
import { Sheet } from './Sheet';

/** 時刻 (HH:MM) までの分 */
const minutesUntil = (time: string, now: string) => {
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  return m(time) - m(now);
};
const untilLabel = (min: number) => (min < 60 ? `あと ${min} 分` : `あと ${Math.floor(min / 60)} 時間${min % 60 ? ` ${min % 60} 分` : ''}`);

/**
 * しおり (旅行のトップ)。日ごとの予定と、旅行中は「いまの予定・次の予定」を上に出す。
 * 開いたときに旅行中なら、今日の日まで自動でスクロールする。
 * PC (wide) では、チェックボックスで予定を選んで、まとめて日を移したり消したりできる
 */
export function PlanTab({
  data,
  api,
  me,
  onChanged,
  onShowOnMap,
  wide,
}: {
  data: TripData;
  api: TripApi;
  me?: string;
  onChanged: () => Promise<void>;
  onShowOnMap: (p: Plan) => void;
  wide?: boolean;
}) {
  const [editing, setEditing] = useState<{ plan: Plan; isNew: boolean } | null>(null);
  const [editDays, setEditDays] = useState(false);
  const [error, setError] = useState('');
  // 1 分ごとに「いま」を更新する
  const [clock, setClock] = useState(() => ({ day: today(), time: nowTime() }));
  useEffect(() => {
    const t = window.setInterval(() => setClock({ day: today(), time: nowTime() }), 60_000);
    return () => window.clearInterval(t);
  }, []);

  const plans = useMemo(() => sortPlans(data.plans), [data.plans]);
  const days = useMemo(() => dayList(data.plans, data.days), [data.plans, data.days]);
  const now = whereNow(data.plans, data.days, clock.day, clock.time);
  const spentByDay = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of data.expenses) m.set(e.date, (m.get(e.date) ?? 0) + e.amount);
    return m;
  }, [data.expenses]);

  // 旅行中なら、今日の日まで 1 回だけスクロールする (上の「いま」のカードの下に見出しが来るように)
  const listRef = useRef<HTMLDivElement>(null);
  const nowRef = useRef<HTMLDivElement>(null);
  const scrolledRef = useRef(false);
  useLayoutEffect(() => {
    if (scrolledRef.current || now?.phase !== 'during' || now.dayNo <= 1) return;
    scrolledRef.current = true;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-day="${clock.day}"]`);
    const box = el?.closest<HTMLElement>('.scroll-box');
    if (!el || !box) return;
    const cardH = nowRef.current?.offsetHeight ?? 0;
    box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - cardH - 8;
  });

  const run = async (f: () => Promise<unknown>) => {
    setError('');
    try {
      await f();
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // PC: チェックボックスで選んでまとめて操作 (並びはしおりの順)
  const order = useMemo(() => days.flatMap((d) => plans.filter((p) => p.date === d).map((p) => p.id)), [days, plans]);
  const checks = useChecks(order);
  const picked = plans.filter((p) => checks.checked.has(p.id));
  const [bulkDate, setBulkDate] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState('');
  const bulk = async (f: (p: Plan) => Promise<unknown>) => {
    setBulkBusy(true);
    setBulkError('');
    let done = 0;
    try {
      for (const p of picked) {
        await f(p);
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

  const add = (date: string) =>
    setEditing({ isNew: true, plan: { id: newId(), date, title: '', by: me } });
  const defaultDate = now?.phase === 'during' ? clock.day : days[days.length - 1] ?? data.days?.start ?? clock.day;

  return (
    <div className="plan-tab">
      {now && <NowCard cardRef={nowRef} now={now} data={data} clock={clock} onShowOnMap={onShowOnMap} onVisit={(p) => void run(() => markVisited(api, p, me))} />}

      <div className="split-head plan-head">
        <h2>しおり</h2>
        <span className="grow" />
        <button className="secondary" onClick={() => setEditDays(true)}>
          📅 日程
        </button>
        <button className="primary" onClick={() => add(defaultDate)}>
          ＋ 予定
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {wide && <CheckAll count={checks.checked.size} total={order.length} onToggle={checks.toggleAll} />}
      {wide && (
        <BulkBar count={picked.length} error={bulkError} onClear={checks.clear}>
          <span className="bulk-group">
            <select value={bulkDate} onChange={(e) => setBulkDate(e.target.value)} aria-label="移す日">
              <option value="">移す日…</option>
              {days.map((d) => {
                const n = dayNumber(d, data.days, days);
                return (
                  <option key={d} value={d}>
                    {n ? `${n}日目 ` : ''}
                    {formatDay(d)}
                  </option>
                );
              })}
            </select>
            <button className="secondary" disabled={bulkBusy || !bulkDate} onClick={() => void bulk((p) => api.putPlan({ ...p, date: bulkDate }))}>
              に移す
            </button>
          </span>
          <button
            className="link danger"
            disabled={bulkBusy}
            onClick={() => window.confirm(`選んだ ${picked.length} 件の予定を消しますか？`) && void bulk((p) => api.removePlan(p.id))}
          >
            消す
          </button>
        </BulkBar>
      )}

      {!days.length && (
        <div className="card empty">
          <p>まだ予定がありません。</p>
          <p className="muted small">「日程」で旅行の初日と最終日を決めると、日ごとに予定を入れられます。予定に場所を付けると、地図に「予」のピンが出ます。</p>
        </div>
      )}

      <div ref={listRef}>
        {days.map((d) => {
          const list = plans.filter((p) => p.date === d);
          const n = dayNumber(d, data.days, days);
          const spent = spentByDay.get(d) ?? 0;
          return (
            <section key={d} data-day={d} className={`day${d === clock.day ? ' today' : ''}`}>
              <div className="day-head">
                <h3>
                  {n ? `${n}日目 ` : ''}
                  <span className="muted">{formatDay(d)}</span>
                  {d === clock.day && <span className="badge">今日</span>}
                </h3>
                {spent > 0 && <span className="muted small">💴 {yen(spent)}</span>}
                <button className="link" onClick={() => add(d)} aria-label={`${formatDay(d)} に予定を追加`}>
                  ＋
                </button>
              </div>
              {!list.length ? (
                <p className="muted small day-empty">予定なし</p>
              ) : (
                <ol className="timeline">
                  {list.map((p) => {
                    const visited = isVisited(p, data.pins);
                    const isNow = now?.phase === 'during' && now.current?.id === p.id;
                    const isNext = now?.phase === 'during' && now.next?.id === p.id;
                    return (
                      <li
                        key={p.id}
                        className={`${visited ? 'visited' : ''}${isNow ? ' now' : ''}${isNext ? ' next' : ''}${checks.checked.has(p.id) ? ' on' : ''}`}
                      >
                        {wide && (
                          <input
                            type="checkbox"
                            className="sel"
                            aria-label={`${p.title} を選ぶ`}
                            checked={checks.checked.has(p.id)}
                            onChange={(e) => checks.toggle(p.id, shiftOf(e))}
                          />
                        )}
                        <button className="plan-row" onClick={() => setEditing({ plan: p, isNew: false })}>
                          <span className="plan-time">{p.time ?? ''}</span>
                          <span className="plan-dot" aria-hidden />
                          <span className="grow">
                            <span className="plan-title">
                              {visited && '✓ '}
                              {p.title}
                            </span>
                            {(p.place || p.memo) && (
                              <span className="muted small plan-sub">
                                {p.place && `📍${p.place.name}`}
                                {p.place && p.memo && '・'}
                                {p.memo}
                              </span>
                            )}
                          </span>
                          {isNow && <span className="badge">いま</span>}
                          {isNext && <span className="badge next">次</span>}
                        </button>
                        {p.url && (
                          <a className="link small plan-url" href={p.url} target="_blank" rel="noreferrer noopener">
                            🔗
                          </a>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          );
        })}
      </div>

      {editing && (
        <PlanSheet
          key={editing.plan.id}
          data={data}
          plan={editing.plan}
          isNew={editing.isNew}
          onClose={() => setEditing(null)}
          onSave={async (p) => {
            await api.putPlan(p);
            setEditing(null);
            await onChanged();
          }}
          onDelete={async () => {
            await api.removePlan(editing.plan.id);
            setEditing(null);
            await onChanged();
          }}
          onVisit={async (p, visited) => {
            await (visited ? unmarkVisited(api, p) : markVisited(api, p, me));
            setEditing(null);
            await onChanged();
          }}
          onShowOnMap={(p) => {
            setEditing(null);
            onShowOnMap(p);
          }}
        />
      )}
      {editDays && (
        <DaysSheet
          days={data.days ?? (days.length ? { start: days[0]!, end: days[days.length - 1]! } : null)}
          onClose={() => setEditDays(false)}
          onSave={async (d) => {
            await api.putDays(d);
            setEditDays(false);
            await onChanged();
          }}
        />
      )}
    </div>
  );
}

/** 旅行の前・旅行中・旅行のあとで出し分ける、いちばん上のカード */
const NowCard = ({
  cardRef: ref,
  now,
  data,
  clock,
  onShowOnMap,
  onVisit,
}: {
  cardRef: Ref<HTMLDivElement>;
  now: NonNullable<ReturnType<typeof whereNow>>;
  data: TripData;
  clock: { day: string; time: string };
  onShowOnMap: (p: Plan) => void;
  onVisit: (p: Plan) => void;
}) => {
  if (now.phase === 'after') {
    const total = data.expenses.reduce((s, e) => s + e.amount, 0);
    return (
      <div ref={ref} className="card now-card">
        <strong>おつかれさまでした！</strong>
        <p className="muted small">
          行った場所 {data.pins.length} か所{total ? `・使ったお金 ${yen(total)}` : ''}
        </p>
      </div>
    );
  }
  if (now.phase === 'before') {
    return (
      <div ref={ref} className="card now-card">
        <strong>{now.daysLeft === 1 ? 'いよいよ明日から！' : `出発まで あと ${now.daysLeft} 日`}</strong>
        {now.next && (
          <p className="muted small">
            最初の予定: {formatDay(now.next.date)} {now.next.time ?? ''} {now.next.title}
          </p>
        )}
      </div>
    );
  }
  const next = now.next;
  const visitable = (p?: Plan): p is Plan => !!p?.place && !isVisited(p, data.pins);
  return (
    <div ref={ref} className="card now-card during">
      <div className="now-line">
        <strong>今日は {now.dayNo} 日目</strong>
        {now.current && <span className="muted small">いま: {now.current.title}</span>}
      </div>
      {next ? (
        <div className="now-next">
          <span className="badge next">次</span>
          <span className="grow">
            <b>
              {next.date !== clock.day && `${formatDay(next.date)} `}
              {next.time ?? ''} {next.title}
            </b>
            {next.date === clock.day && next.time && minutesUntil(next.time, clock.time) > 0 && (
              <span className="muted small"> {untilLabel(minutesUntil(next.time, clock.time))}</span>
            )}
            {next.place && <span className="muted small plan-sub">📍{next.place.name}</span>}
          </span>
        </div>
      ) : (
        <p className="muted small">今日の予定はこれで終わりです</p>
      )}
      <div className="now-actions">
        {visitable(now.current) && (
          <button className="secondary" onClick={() => onVisit(now.current!)}>
            ✓ {now.current.title} に行った
          </button>
        )}
        {next?.place && (
          <button className="secondary" onClick={() => onShowOnMap(next)}>
            🗺 次の場所を地図で
          </button>
        )}
      </div>
    </div>
  );
};

function PlanSheet({
  data,
  plan,
  isNew,
  onClose,
  onSave,
  onDelete,
  onVisit,
  onShowOnMap,
}: {
  data: TripData;
  plan: Plan;
  isNew: boolean;
  onClose: () => void;
  onSave: (p: Plan) => Promise<void>;
  onDelete: () => Promise<void>;
  onVisit: (p: Plan, visited: boolean) => Promise<void>;
  onShowOnMap: (p: Plan) => void;
}) {
  const [date, setDate] = useState(plan.date);
  const [time, setTime] = useState(plan.time ?? '');
  const [title, setTitle] = useState(plan.title);
  const [place, setPlace] = useState(plan.place);
  const [showPlace, setShowPlace] = useState(!!plan.place);
  const [url, setUrl] = useState(plan.url ?? '');
  const [memo, setMemo] = useState(plan.memo ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const visited = isVisited(plan, data.pins);

  const current = (): Plan => ({
    ...plan,
    date,
    time: time || undefined,
    title: title.trim(),
    place: place && { ...place, name: place.name.trim() || title.trim() || '予定の場所' },
    url: url.trim() || undefined,
    memo: memo.trim() || undefined,
  });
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
      title={isNew ? '予定を追加' : '予定'}
      onClose={onClose}
      footer={
        <>
          {error && <p className="error">{error}</p>}
          <div className="actions">
            {!isNew && (
              <button className="link danger" disabled={busy} onClick={() => window.confirm('この予定を消しますか？') && void run(onDelete)}>
                消す
              </button>
            )}
            <button className="primary" disabled={busy || !title.trim() || !date} onClick={() => void run(() => onSave(current()))}>
              保存
            </button>
          </div>
        </>
      }
    >
      <label>
        予定
        <input value={title} maxLength={40} placeholder="例: 清水寺 / 新幹線 のぞみ 7 号" autoFocus={isNew} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="field-row">
        <label>
          日付
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          時刻 (任意)
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
      </div>
      {showPlace ? (
        <PlacePicker value={place} title={title} pins={data.pins} onChange={setPlace} />
      ) : (
        <button type="button" className="link" onClick={() => setShowPlace(true)}>
          📍 場所を決める (地図に予定のピンが出ます)
        </button>
      )}
      <label>
        URL (予約ページなど・任意)
        <input value={url} inputMode="url" maxLength={500} placeholder="https://" onChange={(e) => setUrl(e.target.value)} />
      </label>
      <label>
        メモ
        <textarea value={memo} rows={2} maxLength={300} placeholder="予約番号・集合場所など" onChange={(e) => setMemo(e.target.value)} />
      </label>
      {!isNew && plan.place && (
        <div className="checks">
          <button type="button" className={`check${visited ? ' on' : ''}`} disabled={busy} onClick={() => void run(() => onVisit(plan, visited))}>
            {visited ? '✓ 行った (取り消す)' : '✓ 行った！ (地図にピンを立てる)'}
          </button>
          <button type="button" className="check" onClick={() => onShowOnMap(plan)}>
            🗺 地図で見る
          </button>
        </div>
      )}
    </Sheet>
  );
}

function DaysSheet({ days, onClose, onSave }: { days: Days | null; onClose: () => void; onSave: (d: Days | null) => Promise<void> }) {
  const [start, setStart] = useState(days?.start ?? today());
  const [end, setEnd] = useState(days?.end ?? days?.start ?? today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (d: Days | null) => {
    setBusy(true);
    setError('');
    try {
      await onSave(d);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Sheet
      title="日程"
      onClose={onClose}
      footer={
        <>
          {error && <p className="error">{error}</p>}
          <div className="actions">
            {days && (
              <button className="link danger" disabled={busy} onClick={() => void run(null)}>
                日程を消す
              </button>
            )}
            <button className="primary" disabled={busy || !start || !end || end < start} onClick={() => void run({ start, end })}>
              保存
            </button>
          </div>
        </>
      }
    >
      <div className="field-row">
        <label>
          初日
          <input
            type="date"
            value={start}
            onChange={(e) => {
              setStart(e.target.value);
              if (end < e.target.value) setEnd(e.target.value);
            }}
          />
        </label>
        <label>
          最終日
          <input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
        </label>
      </div>
      <p className="muted small">「◯日目」はこの初日から数えます。日程の外の予定もしおりに出ます。</p>
    </Sheet>
  );
}
