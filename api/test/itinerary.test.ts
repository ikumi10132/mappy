import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayList, dayNumber, isVisited, sortPlans, whereNow } from '../../shared/itinerary.js';
import type { Plan } from '../../shared/types.js';

const plan = (id: string, date: string, time?: string): Plan => ({ id, date, time, title: id });
const plans = [plan('lunch', '2026-12-20', '12:00'), plan('hotel', '2026-12-21'), plan('fly', '2026-12-20', '09:00'), plan('memo', '2026-12-20')];

test('予定は日付 → 時刻の順 (時刻なしはその日の最初)', () => {
  assert.deepEqual(sortPlans(plans).map((p) => p.id), ['memo', 'fly', 'lunch', 'hotel']);
});

test('しおりの日: 日程があれば初日〜最終日、なければ予定の最初〜最後 (間の日も出す)', () => {
  assert.deepEqual(dayList([plan('a', '2026-12-20'), plan('b', '2026-12-22')], null), ['2026-12-20', '2026-12-21', '2026-12-22']);
  const days = { start: '2026-12-19', end: '2026-12-21' };
  // 日程の外の予定の日も入る
  assert.deepEqual(dayList([plan('a', '2026-12-25')], days), ['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-25']);
  assert.deepEqual(dayList([], null), []);
  const list = dayList(plans, days);
  assert.equal(dayNumber('2026-12-19', days, list), 1);
  assert.equal(dayNumber('2026-12-21', days, list), 3);
  assert.equal(dayNumber('2026-12-18', days, list), null);
  // 月をまたいでも数えられる
  assert.equal(dayNumber('2027-01-02', { start: '2026-12-30', end: '2027-01-03' }, []), 4);
});

test('いま・次の予定', () => {
  assert.deepEqual(whereNow(plans, null, '2026-12-17', '10:00'), { phase: 'before', daysLeft: 3, next: plans[3] });
  const morning = whereNow(plans, null, '2026-12-20', '10:30');
  assert.equal(morning?.phase, 'during');
  if (morning?.phase !== 'during') return;
  assert.equal(morning.dayNo, 1);
  assert.equal(morning.current?.id, 'fly');
  assert.equal(morning.next?.id, 'lunch');
  // 今日の予定が終わったら、次の日の最初の予定
  const night = whereNow(plans, null, '2026-12-20', '22:00');
  assert.equal(night?.phase === 'during' && night.next?.id, 'hotel');
  assert.deepEqual(whereNow(plans, null, '2026-12-22', '10:00'), { phase: 'after' });
  assert.equal(whereNow([], null, '2026-12-22', '10:00'), null);
});

test('行ったかどうかは、ピンが残っているかで決まる', () => {
  const p = { ...plan('a', '2026-12-20'), pinId: 'pin1' };
  assert.ok(isVisited(p, [{ id: 'pin1', lat: 0, lng: 0, name: 'x', visitedAt: '' }]));
  assert.ok(!isVisited(p, []));
});
