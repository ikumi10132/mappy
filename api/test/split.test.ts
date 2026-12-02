import assert from 'node:assert/strict';
import { test } from 'node:test';
import { balances, settle, shares, totals } from '../../shared/split.js';
import type { Expense, Member, Transfer } from '../../shared/types.js';

const members: Member[] = [
  { id: 'a', name: 'あ', order: 0 },
  { id: 'b', name: 'い', order: 1 },
  { id: 'c', name: 'う', order: 2 },
  { id: 'd', name: 'え', order: 3 },
];
const exp = (payer: string, amount: number, forIds: string[], id = `${payer}${amount}`): Expense => ({
  id,
  title: 'x',
  amount,
  payer,
  for: forIds,
  date: '2026-12-01',
});
const sum = (m: Map<string, number>) => [...m.values()].reduce((s, v) => s + v, 0);

test('均等に割り、端数は先頭の人から 1 円ずつ寄せる', () => {
  assert.deepEqual([...shares(1000, ['a', 'b', 'c'])], [['a', 334], ['b', 333], ['c', 333]]);
  assert.deepEqual([...shares(1001, ['a', 'b', 'c'])], [['a', 334], ['b', 334], ['c', 333]]);
  assert.deepEqual([...shares(900, ['a', 'b', 'c'])], [['a', 300], ['b', 300], ['c', 300]]);
  assert.deepEqual([...shares(1, ['a', 'b'])], [['a', 1], ['b', 0]]);
  assert.equal(shares(100, []).size, 0);
  // 同じ人が 2 回入っていても 1 人分
  assert.deepEqual([...shares(100, ['a', 'a', 'b'])], [['a', 50], ['b', 50]]);
});

test('端数を寄せる人は、入力の順番ではなくメンバーの表示順で決まる', () => {
  const b1 = balances(members, [exp('a', 1000, ['c', 'b', 'a'])]);
  const b2 = balances(members, [exp('a', 1000, ['a', 'b', 'c'])]);
  assert.deepEqual([...b1], [...b2]);
  assert.equal(b1.get('a'), 1000 - 334);
});

test('差額の合計は必ず 0 になる', () => {
  const bal = balances(members, [exp('a', 1000, ['a', 'b', 'c']), exp('b', 777, ['a', 'b', 'c', 'd']), exp('d', 1, ['a', 'b'])]);
  assert.equal(sum(bal), 0);
});

test('精算: 送金の結果、全員の差額が 0 になり、回数は人数 - 1 以下', () => {
  const expenses = [exp('a', 12000, ['a', 'b', 'c', 'd']), exp('b', 3000, ['b', 'c']), exp('c', 801, ['a', 'b', 'c', 'd'])];
  const bal = balances(members, expenses);
  const list = settle(bal, members);
  assert.ok(list.length <= members.length - 1);
  const after = new Map(bal);
  for (const s of list) {
    assert.ok(s.amount > 0);
    after.set(s.from, after.get(s.from)! + s.amount);
    after.set(s.to, after.get(s.to)! - s.amount);
  }
  assert.ok([...after.values()].every((v) => v === 0));
});

test('精算: 2 人なら 1 回の送金', () => {
  const bal = balances(members.slice(0, 2), [exp('a', 5000, ['a', 'b'])]);
  assert.deepEqual(settle(bal, members), [{ from: 'b', to: 'a', amount: 2500 }]);
});

test('精算の記録を入れると、その分だけ差額が減る', () => {
  const expenses = [exp('a', 6000, ['a', 'b', 'c'])];
  const paid: Transfer[] = [{ id: 't1', from: 'b', to: 'a', amount: 2000, at: '2026-12-02T00:00:00Z' }];
  const list = settle(balances(members, expenses, paid), members);
  assert.deepEqual(list, [{ from: 'c', to: 'a', amount: 2000 }]);
  // 全員払い終わったら空
  paid.push({ id: 't2', from: 'c', to: 'a', amount: 2000, at: '2026-12-02T00:00:00Z' });
  assert.deepEqual(settle(balances(members, expenses, paid), members), []);
});

test('支出がない・自分だけの支出なら精算はない', () => {
  assert.deepEqual(settle(balances(members, []), members), []);
  assert.deepEqual(settle(balances(members, [exp('a', 500, ['a'])]), members), []);
});

test('対象者がいない支出は計算に入れない', () => {
  assert.deepEqual(settle(balances(members, [exp('a', 500, [])]), members), []);
});

test('同じ額なら表示順の早い人から組み合わせる (結果が毎回同じ)', () => {
  const bal = balances(members, [exp('a', 400, ['a', 'b', 'c', 'd'])]);
  assert.deepEqual(settle(bal, members), [
    { from: 'b', to: 'a', amount: 100 },
    { from: 'c', to: 'a', amount: 100 },
    { from: 'd', to: 'a', amount: 100 },
  ]);
});

test('払った合計と負担した合計', () => {
  const t = totals(members, [exp('a', 1000, ['a', 'b', 'c']), exp('b', 300, ['a', 'b'])]);
  assert.deepEqual(t.get('a'), { paid: 1000, owed: 334 + 150 });
  assert.deepEqual(t.get('b'), { paid: 300, owed: 333 + 150 });
  assert.deepEqual(t.get('d'), { paid: 0, owed: 0 });
});
