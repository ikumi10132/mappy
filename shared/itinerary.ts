// しおり (予定) の並べ方と「いま・次の予定」の計算。画面とテストで共有する
import { LIMITS } from './types';
import type { Days, Pin, Plan } from './types';

const DAY_MS = 86_400_000;
const toTime = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`);
const fromTime = (t: number) => new Date(t).toISOString().slice(0, 10);

/** a から b まで何日あるか (同じ日なら 0) */
export const daysBetween = (a: string, b: string) => Math.round((toTime(b) - toTime(a)) / DAY_MS);
export const addDays = (ymd: string, n: number) => fromTime(toTime(ymd) + n * DAY_MS);

/** 予定の並び順: 日付 → 時刻 (時刻なしはその日の最初) → id */
export function sortPlans(plans: Plan[]): Plan[] {
  const key = (p: Plan) => `${p.date} ${p.time ?? '     '} ${p.id}`;
  return [...plans].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/**
 * しおりに出す日の一覧。日程があれば初日〜最終日、なければ予定の最初の日〜最後の日。
 * 日程の外にある予定の日も入れる (多くても LIMITS.days 日まで)
 */
export function dayList(plans: Plan[], days: Days | null): string[] {
  const dates = new Set(plans.map((p) => p.date));
  const sorted = [...dates].sort();
  const first = days?.start ?? sorted[0];
  const last = days?.end ?? sorted[sorted.length - 1];
  if (first && last) {
    const n = Math.min(daysBetween(first, last) + 1, LIMITS.days);
    for (let i = 0; i < n; i++) dates.add(addDays(first, i));
  }
  return [...dates].sort();
}

/** 「◯日目」(初日より前の日は null) */
export function dayNumber(date: string, days: Days | null, list: string[]): number | null {
  const first = days?.start ?? list[0];
  if (!first) return null;
  const n = daysBetween(first, date) + 1;
  return n >= 1 ? n : null;
}

/** 「行った」で立てたピンがまだあるか */
export const isVisited = (p: Plan, pins: Pin[]) => !!p.pinId && pins.some((x) => x.id === p.pinId);

export type Now =
  | { phase: 'before'; daysLeft: number; next?: Plan }
  | { phase: 'during'; dayNo: number; current?: Plan; next?: Plan }
  | { phase: 'after' };

/**
 * いまが旅行のどこか。today は端末の日付 (YYYY-MM-DD)、time は端末の時刻 (HH:MM)。
 * 旅行中は「いまの予定」(今日の、時刻が過ぎた最後の予定) と「次の予定」(まだ来ていない最初の予定) を返す
 */
export function whereNow(plans: Plan[], days: Days | null, today: string, time: string): Now | null {
  const list = dayList(plans, days);
  if (!list.length) return null;
  const first = list[0]!;
  const last = list[list.length - 1]!;
  const sorted = sortPlans(plans);
  if (today < first) return { phase: 'before', daysLeft: daysBetween(today, first), next: sorted[0] };
  if (today > last) return { phase: 'after' };
  // 時刻なしの予定は、その日の 0:00 の予定として扱う
  const at = (p: Plan) => `${p.date} ${p.time ?? '00:00'}`;
  const nowKey = `${today} ${time}`;
  const todays = sorted.filter((p) => p.date === today);
  const current = [...todays].reverse().find((p) => at(p) <= nowKey);
  const next = sorted.find((p) => at(p) > nowKey);
  return { phase: 'during', dayNo: dayNumber(today, days, list) ?? 1, current, next };
}
