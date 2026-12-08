// 割り勘の計算。API と画面で同じものを使う (金額は円の整数だけを扱う)
import type { Expense, Member, Transfer } from './types';

/**
 * amount 円を participants で均等に割る。割り切れない端数は、participants の先頭から 1 円ずつ足す
 * (合計は必ず amount に一致する)
 */
export function shares(amount: number, participants: string[]): Map<string, number> {
  const out = new Map<string, number>();
  const ids = [...new Set(participants)];
  if (!ids.length) return out;
  const base = Math.floor(amount / ids.length);
  const rest = amount - base * ids.length;
  ids.forEach((id, i) => out.set(id, base + (i < rest ? 1 : 0)));
  return out;
}

/** 対象者をメンバーの表示順に並べる (端数を寄せる人が、入力の順番で変わらないように) */
export function orderParticipants(participants: string[], members: Member[]): string[] {
  const rank = new Map(members.map((m) => [m.id, m.order]));
  return [...new Set(participants)].sort((a, b) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity) || (a < b ? -1 : 1));
}

/**
 * 各メンバーの差額 (プラス = もらう、マイナス = 払う)。
 * 支出: 払った人 +金額、対象者 -負担分。精算の記録: 払った人 +、受け取った人 -
 */
export function balances(members: Member[], expenses: Expense[], transfers: Transfer[] = []): Map<string, number> {
  const bal = new Map<string, number>(members.map((m) => [m.id, 0]));
  const add = (id: string, v: number) => bal.set(id, (bal.get(id) ?? 0) + v);
  for (const e of expenses) {
    const parts = orderParticipants(e.for, members);
    if (!parts.length) continue;
    add(e.payer, e.amount);
    for (const [id, share] of shares(e.amount, parts)) add(id, -share);
  }
  for (const t of transfers) {
    add(t.from, t.amount);
    add(t.to, -t.amount);
  }
  return bal;
}

export interface Settlement {
  from: string;
  to: string;
  amount: number;
}

/**
 * 差額をなくすための送金リスト。払う額・もらう額が大きい人から順に組み合わせる
 * (送金の回数は多くても「差額のある人数 - 1」回)。同じ額ならメンバーの表示順
 */
export function settle(bal: Map<string, number>, members: Member[] = []): Settlement[] {
  const rank = new Map(members.map((m) => [m.id, m.order]));
  const byAmount = (a: [string, number], b: [string, number]) =>
    Math.abs(b[1]) - Math.abs(a[1]) || (rank.get(a[0]) ?? Infinity) - (rank.get(b[0]) ?? Infinity) || (a[0] < b[0] ? -1 : 1);
  const creditors = [...bal].filter(([, v]) => v > 0).sort(byAmount);
  const debtors = [...bal].filter(([, v]) => v < 0).sort(byAmount);
  const out: Settlement[] = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const d = debtors[i]!;
    const c = creditors[j]!;
    const amount = Math.min(-d[1], c[1]);
    if (amount > 0) out.push({ from: d[0], to: c[0], amount });
    d[1] += amount;
    c[1] -= amount;
    if (d[1] === 0) i++;
    if (c[1] === 0) j++;
  }
  return out;
}

/** 各メンバーが払った合計と、負担した合計 (画面の「ひとりあたり」の表示用) */
export function totals(members: Member[], expenses: Expense[]): Map<string, { paid: number; owed: number }> {
  const out = new Map(members.map((m) => [m.id, { paid: 0, owed: 0 }]));
  const get = (id: string) => {
    let t = out.get(id);
    if (!t) out.set(id, (t = { paid: 0, owed: 0 }));
    return t;
  };
  for (const e of expenses) {
    const parts = orderParticipants(e.for, members);
    if (!parts.length) continue;
    get(e.payer).paid += e.amount;
    for (const [id, share] of shares(e.amount, parts)) get(id).owed += share;
  }
  return out;
}

/** あるメンバーの、支出ごとの負担額 (0 円の支出は入れない)。家計簿に入れる「自分の負担分」 */
export function memberShares(members: Member[], expenses: Expense[], memberId: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of expenses) {
    const share = shares(e.amount, orderParticipants(e.for, members)).get(memberId) ?? 0;
    if (share > 0) out.set(e.id, share);
  }
  return out;
}
