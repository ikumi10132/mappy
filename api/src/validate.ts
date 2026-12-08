// 画面から届いた値の確認。おかしな値は HttpError (400) にする
import { LIMITS } from '../../shared/types.js';
import type { Days, Expense, Member, Pin, Place, Plan, Transfer } from '../../shared/types.js';

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const bad = (message: string) => new HttpError(400, message);

/** 画面で作る id (ピン・支出)。英数字・ハイフン・アンダースコアで 8〜40 文字 */
export const ID_RE = /^[A-Za-z0-9_-]{8,40}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function id(v: unknown, label = 'id'): string {
  if (typeof v !== 'string' || !ID_RE.test(v)) throw bad(`${label} が正しくありません`);
  return v;
}

/** 前後の空白と制御文字を取り除いた文字列 */
export function text(v: unknown, label: string, max: number, required = true): string | undefined {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`${label}を入力してください`);
    return undefined;
  }
  if (typeof v !== 'string') throw bad(`${label}が正しくありません`);
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!s) {
    if (required) throw bad(`${label}を入力してください`);
    return undefined;
  }
  if ([...s].length > max) throw bad(`${label}は ${max} 文字までです`);
  return s;
}

export function amount(v: unknown, label = '金額'): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > LIMITS.amount) {
    throw bad(`${label}は 1 円以上 ${LIMITS.amount.toLocaleString('ja-JP')} 円以下の整数で入力してください`);
  }
  return v;
}

export function date(v: unknown): string {
  if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw bad('日付が正しくありません');
  return v;
}

export function dateTime(v: unknown): string {
  if (typeof v !== 'string' || v.length > 40) throw bad('日時が正しくありません');
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw bad('日時が正しくありません');
  return new Date(t).toISOString();
}

function memberRef(v: unknown, members: Member[], label: string): string {
  if (typeof v !== 'string' || !members.some((m) => m.id === v)) throw bad(`${label}がメンバーにいません`);
  return v;
}

/** 誰が操作したか (任意)。メンバーにいなければ記録しない */
const by = (v: unknown, members: Member[]) => (typeof v === 'string' && members.some((m) => m.id === v) ? v : undefined);

function latLng(b: Record<string, unknown>): { lat: number; lng: number } {
  const lat = b.lat;
  const lng = b.lng;
  if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) throw bad('緯度が正しくありません');
  if (typeof lng !== 'number' || !Number.isFinite(lng) || lng < -180 || lng > 180) throw bad('経度が正しくありません');
  // 小数 6 桁 (約 10 cm) あれば十分
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
}

function place(v: unknown): Place | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object') throw bad('場所が正しくありません');
  const b = v as Record<string, unknown>;
  return { name: text(b.name, '場所の名前', LIMITS.nameLength)!, ...latLng(b) };
}

function url(v: unknown): string | undefined {
  const s = text(v, 'URL', LIMITS.urlLength, false);
  if (s === undefined) return undefined;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw bad('URL が正しくありません');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw bad('URL は http か https で始まるものにしてください');
  return u.toString();
}

export function plan(planId: string, b: Record<string, unknown>, members: Member[], pinIds: string[]): Plan {
  const time = b.time === undefined || b.time === null || b.time === '' ? undefined : b.time;
  if (time !== undefined && (typeof time !== 'string' || !TIME_RE.test(time))) throw bad('時刻が正しくありません');
  // 消されたピンは「まだ行っていない」に戻す
  const pinId = typeof b.pinId === 'string' && pinIds.includes(b.pinId) ? b.pinId : undefined;
  return {
    id: planId,
    date: date(b.date),
    time,
    title: text(b.title, '予定', LIMITS.nameLength)!,
    memo: text(b.memo, 'メモ', LIMITS.memoLength, false),
    url: url(b.url),
    place: place(b.place),
    pinId,
    by: by(b.by, members),
  };
}

export function days(b: Record<string, unknown>): Days | null {
  if (b.start === null && b.end === null) return null;
  const start = date(b.start);
  const end = date(b.end);
  if (end < start) throw bad('最終日が初日より前になっています');
  const n = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1;
  if (n > LIMITS.days) throw bad(`日程は ${LIMITS.days} 日までです`);
  return { start, end };
}

export function pin(pinId: string, b: Record<string, unknown>, members: Member[]): Pin {
  return {
    id: pinId,
    ...latLng(b),
    name: text(b.name, '場所の名前', LIMITS.nameLength)!,
    visitedAt: dateTime(b.visitedAt),
    memo: text(b.memo, 'メモ', LIMITS.memoLength, false),
    by: by(b.by, members),
  };
}

export function expense(expenseId: string, b: Record<string, unknown>, members: Member[], pinIds: string[]): Expense {
  if (!Array.isArray(b.for) || !b.for.length) throw bad('誰の分かを選んでください');
  const forIds = [...new Set(b.for.map((v) => memberRef(v, members, '対象の人')))];
  const pinId = b.pinId === undefined || b.pinId === null || b.pinId === '' ? undefined : String(b.pinId);
  if (pinId !== undefined && !pinIds.includes(pinId)) throw bad('場所 (ピン) が見つかりません');
  return {
    id: expenseId,
    title: text(b.title, '内容', LIMITS.nameLength)!,
    amount: amount(b.amount),
    payer: memberRef(b.payer, members, '払った人'),
    for: forIds,
    date: date(b.date),
    pinId,
    by: by(b.by, members),
  };
}

export function transfer(transferId: string, b: Record<string, unknown>, members: Member[], now: Date): Transfer {
  const from = memberRef(b.from, members, '払った人');
  const to = memberRef(b.to, members, '受け取った人');
  if (from === to) throw bad('払った人と受け取った人が同じです');
  return { id: transferId, from, to, amount: amount(b.amount), at: now.toISOString(), by: by(b.by, members) };
}

/** 旅行を作るときのメンバー名 (重複は 1 人にまとめる) */
export function memberNames(v: unknown): string[] {
  if (!Array.isArray(v) || !v.length) throw bad('メンバーを 1 人以上入力してください');
  const names = [...new Set(v.map((n) => text(n, 'メンバーの名前', LIMITS.nameLength, false)).filter((n): n is string => !!n))];
  if (!names.length) throw bad('メンバーを 1 人以上入力してください');
  if (names.length > LIMITS.members) throw bad(`メンバーは ${LIMITS.members} 人までです`);
  return names;
}
