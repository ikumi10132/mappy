// mappy の API (HTTP API + Lambda 1 つ)
//
// 作成者 (W-SSO でログイン、グループ app-mappy か admin):
//   GET /trips                 自分の旅行の一覧 (招待リンクつき)
//   POST /trips                旅行を作る { name, members: string[] }
//   DELETE /trips/{tripId}     旅行を消す (中身もすべて。家計簿の「旅行費用」の印は外し、負担分の明細は消す)
//   POST /trips/{tripId}/link  招待リンクを作り直す (古いリンクは使えなくなる)
//
// メンバー (ログインなし、招待リンクのトークンを x-trip-token ヘッダーで送る):
//   GET /trip                              旅行の中身をまとめて取得
//   POST /members, PUT/DELETE /members/{id}
//   PUT/DELETE /pins/{id}                  id は画面で作る
//   PUT/DELETE /expenses/{id}
//   POST /transfers, DELETE /transfers/{id}
//   PUT/DELETE /plans/{id}                 しおりの予定 (id は画面で作る)
//   PUT /days                              しおりの日程 { start, end } (どちらも null で消す)
//
// 家計簿 (MyKakeibo!) と連携する人 (W-SSO でログイン、グループ app-kakeibo か admin):
//   招待リンクのトークンも送る (mappy の割り勘の画面から):
//     GET /kakeibo             連携の設定・カテゴリー・家計簿に入れた負担分
//     PUT /kakeibo             連携する { memberId, categoryId }
//     POST /kakeibo/sync       家計簿に反映する { mode: 'share' | 'manual', amount? } (旅行の最終日に 1 件。前に入れた明細は入れ直す)
//     DELETE /kakeibo          連携をやめる (家計簿に入れた明細を消す)
//   家計簿の画面から (トークンなし):
//     GET /me/trips                        「旅行費用にする」で選べる旅行 (連携している旅行)
//     POST /me/trips/{tripId}/expenses     家計簿の明細を旅行費用にする { txId }
//     POST /me/restore                     旅行費用から戻す { txId }
//
// 家計簿に入れるのは、旅行の費用 1 件だけ (旅行の最終日。金額は割り勘の自分の負担額か手入力)。「家計簿に反映」を押したときだけ入れ直す。
// 旅行費用にした明細は、家計簿の一覧・集計に入らない (kakeibo 側で処理)。
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { dayList } from '../../shared/itinerary.js';
import { memberShares } from '../../shared/split.js';
import { ADMIN_GROUP, APP_GROUP, KAKEIBO_GROUP, LIMITS, TOKEN_HEADER } from '../../shared/types.js';
import type {
  CreateTripResponse,
  Expense,
  KakeiboStatus,
  Reflected,
  ReflectMode,
  Member,
  MyTrip,
  OwnedTrip,
  TripData,
} from '../../shared/types.js';
import { DynamoKakeibo, type Kakeibo } from './kakeibo.js';
import { DAYS_ID, DynamoStore, TOTAL_ID, type Link, type Store, type StoredExpense, type StoredTripData, type TripMeta } from './store.js';
import * as v from './validate.js';
import { HttpError } from './validate.js';

type Event = APIGatewayProxyEventV2WithJWTAuthorizer;
type Result = APIGatewayProxyStructuredResultV2;

const json = (statusCode: number, body?: unknown): Result => ({
  statusCode,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  body: body === undefined ? '' : JSON.stringify(body),
});

function parseBody(event: Event): Record<string, unknown> {
  if (!event.body) return {};
  const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  try {
    const b = JSON.parse(raw) as unknown;
    if (b && typeof b === 'object' && !Array.isArray(b)) return b as Record<string, unknown>;
  } catch {
    /* 下でエラーにする */
  }
  throw new HttpError(400, '本文は JSON オブジェクトで送ってください');
}

/** 招待リンクのトークン (URL に使える 32 文字) */
export const newToken = () => randomBytes(24).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');
const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;
/** サーバーで作る id (メンバー・精算・旅行・家計簿から来た支出) */
const newId = () => randomUUID().replace(/-/g, '').slice(0, 20);

function groupsFromClaim(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v !== 'string' || !v) return [];
  // HTTP API の JWT オーソライザーは配列を "[a b]" の文字列で渡す
  return v.replace(/^\[|\]$/g, '').split(/[\s,]+/).filter(Boolean);
}

/** W-SSO でログインしていて、group (か admin) に入っている人の sub */
function signedIn(event: Event, group: string, message: string): string {
  const claims = event.requestContext.authorizer?.jwt?.claims ?? {};
  const sub = typeof claims.sub === 'string' ? claims.sub : '';
  if (!sub) throw new HttpError(401, 'ログインが必要です');
  const groups = groupsFromClaim(claims['cognito:groups']);
  if (!groups.includes(group) && !groups.includes(ADMIN_GROUP)) throw new HttpError(403, message);
  return sub;
}
const owner = (event: Event) => signedIn(event, APP_GROUP, 'mappy を使う権限がありません');
const kakeiboUser = (event: Event) => signedIn(event, KAKEIBO_GROUP, '家計簿 (MyKakeibo!) を使う権限がありません');

const owned = (m: TripMeta): OwnedTrip => ({ id: m.id, name: m.name, createdAt: m.createdAt, token: m.token });

/** 画面に返す形 (家計簿の明細の持ち主・id は返さない) */
const publicExpense = ({ kakeibo, ...e }: StoredExpense): Expense => (kakeibo ? { ...e, fromKakeibo: true } : e);
const publicTrip = (d: StoredTripData): TripData => ({ ...d, expenses: d.expenses.map(publicExpense) });

export function createHandler(getStore: () => Store, now: () => Date = () => new Date(), getKakeibo?: () => Kakeibo) {
  const kakeibo = () => {
    const k = getKakeibo?.();
    if (!k?.enabled()) throw new HttpError(400, '家計簿と連携していません');
    return k;
  };
  const kakeiboOn = () => !!getKakeibo?.().enabled();

  // ---------- 家計簿への反映 ----------

  /** 家計簿の明細を入れる日 = 旅行の最終日 (日程 → 予定の最後の日 → 支出の最後の日 → 今日) */
  function lastDayOf(data: StoredTripData): string {
    const days = dayList(data.plans, data.days);
    const expenseLast = data.expenses.map((e) => e.date).sort().pop();
    return days[days.length - 1] ?? expenseLast ?? new Date(now().getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  }

  /** 割り勘での自分の負担額の合計 */
  const shareOf = (data: StoredTripData, memberId: string) =>
    data.members.some((m) => m.id === memberId) ? [...memberShares(data.members, data.expenses, memberId).values()].reduce((a, b) => a + b, 0) : 0;

  /** 家計簿に入れた明細をすべて消す (以前の版の支出ごとの明細も) */
  async function clearReflected(tripId: string, sub: string): Promise<void> {
    const store = getStore();
    const k = kakeibo();
    for (const s of await store.synced(tripId, sub)) {
      await k.deleteShare(sub, s.txId);
      await store.removeSynced(tripId, sub, s.expenseId);
    }
  }

  /** 旅行の費用を、旅行の最終日に 1 件だけ家計簿に入れる (前に入れた明細は消して入れ直す)。金額が 0 なら消すだけ */
  async function reflect(data: StoredTripData, link: Link, mode: ReflectMode, amount: number): Promise<Reflected | null> {
    await clearReflected(data.trip.id, link.sub);
    if (!amount) return null;
    const date = lastDayOf(data);
    const txId = await kakeibo().createShare(link.sub, {
      date,
      amount,
      merchant: data.trip.name,
      memo: `mappy「${data.trip.name}」の旅行費用 (${mode === 'share' ? '割り勘の自分の負担額' : '手入力'})`,
      categoryId: link.categoryId,
    });
    await getStore().putSynced(data.trip.id, link.sub, { expenseId: TOTAL_ID, txId, amount, date, title: data.trip.name, mode });
    return { amount, date, mode };
  }

  /** 家計簿から来た支出の元の明細から「旅行費用」の印を外す (元の金額で家計簿の集計に戻る) */
  async function releaseImported(e: StoredExpense): Promise<void> {
    if (!e.kakeibo || !kakeiboOn()) return;
    await kakeibo().unmarkTrip(e.kakeibo.sub, e.kakeibo.txId, e.id);
  }

  // ---------- 作成者 ----------

  async function myTrip(event: Event, sub: string): Promise<TripMeta> {
    const tripId = event.pathParameters?.tripId ?? '';
    const meta = tripId ? await getStore().meta(tripId) : null;
    // 他の人の旅行も「見つからない」にする (あるかどうかを知られないように)
    if (!meta || meta.owner !== sub) throw new HttpError(404, '旅行が見つかりません');
    return meta;
  }

  async function ownerRoute(event: Event): Promise<Result> {
    const sub = owner(event);
    const store = getStore();
    switch (event.routeKey) {
      case 'GET /trips': {
        const trips = (await store.ownedTrips(sub)).map(owned).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
        return json(200, { trips });
      }
      case 'POST /trips': {
        const b = parseBody(event);
        const name = v.text(b.name, '旅行の名前', LIMITS.nameLength)!;
        const names = v.memberNames(b.members);
        if ((await store.ownedTrips(sub)).length >= LIMITS.tripsPerOwner) {
          throw new HttpError(400, `旅行は ${LIMITS.tripsPerOwner} 件までです。使わない旅行を消してください`);
        }
        const token = newToken();
        const meta: TripMeta = { id: newId(), name, createdAt: now().toISOString(), owner: sub, token, tokenHash: hashToken(token) };
        await store.createTrip(meta, names.map((n, order) => ({ id: newId(), name: n, order })));
        return json(201, { trip: owned(meta) } satisfies CreateTripResponse);
      }
      case 'DELETE /trips/{tripId}': {
        const meta = await myTrip(event, sub);
        // 家計簿: 旅行費用にした明細は元に戻し、負担分の明細は消す (旅行がなくなるので)
        if (kakeiboOn()) {
          const data = await store.load(meta.id);
          for (const e of data?.expenses ?? []) await releaseImported(e);
          for (const link of await store.links(meta.id)) {
            for (const s of await store.synced(meta.id, link.sub)) await kakeibo().deleteShare(link.sub, s.txId);
          }
        }
        await store.deleteTrip(meta);
        return json(204);
      }
      case 'POST /trips/{tripId}/link': {
        const meta = await myTrip(event, sub);
        const token = newToken();
        await store.replaceToken(meta, token, hashToken(token));
        return json(200, { trip: owned({ ...meta, token }) } satisfies CreateTripResponse);
      }
    }
    throw new HttpError(404, '見つかりません');
  }

  // ---------- メンバー (招待リンク) ----------

  /** 招待リンクのトークンから旅行を開く */
  async function openTrip(event: Event): Promise<StoredTripData> {
    const token = event.headers?.[TOKEN_HEADER] ?? '';
    const tripId = TOKEN_RE.test(token) ? await getStore().tripIdByTokenHash(hashToken(token)) : null;
    const data = tripId ? await getStore().load(tripId) : null;
    if (!data) throw new HttpError(404, 'このリンクの旅行は見つかりません。リンクが作り直されたか、旅行が消された可能性があります');
    return data;
  }

  async function memberRoute(event: Event): Promise<Result> {
    const data = await openTrip(event);
    const tripId = data.trip.id;
    const store = getStore();
    const pathId = () => v.id(event.pathParameters?.id);
    switch (event.routeKey) {
      case 'GET /trip':
        return json(200, publicTrip(data));

      case 'POST /members': {
        const name = v.text(parseBody(event).name, '名前', LIMITS.nameLength)!;
        if (data.members.length >= LIMITS.members) throw new HttpError(400, `メンバーは ${LIMITS.members} 人までです`);
        if (data.members.some((m) => m.name === name)) throw new HttpError(409, '同じ名前のメンバーがいます');
        const member: Member = { id: newId(), name, order: Math.max(-1, ...data.members.map((m) => m.order)) + 1 };
        await store.put(tripId, 'member', member);
        return json(201, member);
      }
      case 'PUT /members/{id}': {
        const current = data.members.find((m) => m.id === event.pathParameters?.id);
        if (!current) throw new HttpError(404, 'メンバーが見つかりません');
        const name = v.text(parseBody(event).name, '名前', LIMITS.nameLength)!;
        if (data.members.some((m) => m.id !== current.id && m.name === name)) throw new HttpError(409, '同じ名前のメンバーがいます');
        const member = { ...current, name };
        await store.put(tripId, 'member', member);
        return json(200, member);
      }
      case 'DELETE /members/{id}': {
        const memberId = event.pathParameters?.id ?? '';
        if (!data.members.some((m) => m.id === memberId)) return json(204);
        const used =
          data.expenses.some((e) => e.payer === memberId || e.for.includes(memberId)) ||
          data.transfers.some((t) => t.from === memberId || t.to === memberId);
        if (used) throw new HttpError(409, 'この人が入っている支出や精算があるので消せません。先に支出を直してください');
        if (data.members.length <= 1) throw new HttpError(409, 'メンバーは 1 人以上必要です');
        await store.remove(tripId, 'member', memberId);
        return json(204);
      }

      case 'PUT /pins/{id}': {
        const pinId = pathId();
        const isNew = !data.pins.some((p) => p.id === pinId);
        if (isNew && data.pins.length >= LIMITS.pins) throw new HttpError(400, `ピンは ${LIMITS.pins} 個までです`);
        const pin = v.pin(pinId, parseBody(event), data.members);
        await store.put(tripId, 'pin', pin);
        return json(isNew ? 201 : 200, pin);
      }
      case 'DELETE /pins/{id}': {
        // 支出に付いていたピンは、画面では「場所なし」として表示する
        await store.remove(tripId, 'pin', pathId());
        return json(204);
      }

      case 'PUT /plans/{id}': {
        const planId = pathId();
        const isNew = !data.plans.some((p) => p.id === planId);
        if (isNew && data.plans.length >= LIMITS.plans) throw new HttpError(400, `予定は ${LIMITS.plans} 件までです`);
        const plan = v.plan(planId, parseBody(event), data.members, data.pins.map((p) => p.id));
        await store.put(tripId, 'plan', plan);
        return json(isNew ? 201 : 200, plan);
      }
      case 'DELETE /plans/{id}': {
        // 「行った」で立てたピンは残す (行った記録なので)
        await store.remove(tripId, 'plan', pathId());
        return json(204);
      }
      case 'PUT /days': {
        const days = v.days(parseBody(event));
        if (days) await store.put(tripId, 'days', { id: DAYS_ID, ...days });
        else await store.remove(tripId, 'days', DAYS_ID);
        return json(200, { days });
      }

      case 'PUT /expenses/{id}': {
        const expenseId = pathId();
        const old = data.expenses.find((e) => e.id === expenseId);
        if (!old && data.expenses.length >= LIMITS.expenses) throw new HttpError(400, `支出は ${LIMITS.expenses} 件までです`);
        const expense: StoredExpense = v.expense(expenseId, parseBody(event), data.members, data.pins.map((p) => p.id));
        // 家計簿から来た支出は、元の明細とのつながりを残す
        if (old?.kakeibo) expense.kakeibo = old.kakeibo;
        await store.put(tripId, 'expense', expense);
        return json(old ? 200 : 201, publicExpense(expense));
      }
      case 'DELETE /expenses/{id}': {
        const old = data.expenses.find((e) => e.id === pathId());
        if (old) {
          await store.remove(tripId, 'expense', old.id);
          await releaseImported(old);
        }
        return json(204);
      }

      case 'POST /transfers': {
        if (data.transfers.length >= LIMITS.transfers) throw new HttpError(400, `精算の記録は ${LIMITS.transfers} 件までです`);
        const t = v.transfer(newId(), parseBody(event), data.members, now());
        await store.put(tripId, 'transfer', t);
        return json(201, t);
      }
      case 'DELETE /transfers/{id}': {
        await store.remove(tripId, 'transfer', event.pathParameters?.id ?? '');
        return json(204);
      }
    }
    throw new HttpError(404, '見つかりません');
  }

  // ---------- 家計簿 (mappy の割り勘の画面から。W-SSO + 招待リンク) ----------

  async function kakeiboTripRoute(event: Event): Promise<Result> {
    const sub = kakeiboUser(event);
    const data = await openTrip(event);
    const store = getStore();
    const tripId = data.trip.id;
    const myLink = async () => (await store.links(tripId)).find((l) => l.sub === sub) ?? null;
    switch (event.routeKey) {
      case 'GET /kakeibo': {
        const k = kakeibo();
        const link = await myLink();
        const synced = await store.synced(tripId, sub);
        const total = synced.find((x) => x.expenseId === TOTAL_ID);
        const status: KakeiboStatus = {
          link: link && { memberId: link.memberId, categoryId: link.categoryId },
          categories: await k.categories(sub),
          share: link ? shareOf(data, link.memberId) : 0,
          lastDay: lastDayOf(data),
          // 以前の版の支出ごとの明細だけがあるときは、合計を「入れた額」として見せる (反映で 1 件にまとまる)
          reflected: total
            ? { amount: total.amount, date: total.date, mode: total.mode ?? 'share' }
            : synced.length
              ? { amount: synced.reduce((a, x) => a + x.amount, 0), date: '', mode: 'share' }
              : null,
        };
        return json(200, status);
      }
      case 'PUT /kakeibo': {
        const k = kakeibo();
        const b = parseBody(event);
        const memberId = typeof b.memberId === 'string' && data.members.some((m) => m.id === b.memberId) ? b.memberId : null;
        if (!memberId) throw new HttpError(400, '自分の名前を選んでください');
        const others = (await store.links(tripId)).filter((l) => l.sub !== sub && l.memberId === memberId);
        if (others.length) throw new HttpError(409, 'この名前は、ほかの人が家計簿と連携しています');
        let categoryId: string | null = null;
        if (b.categoryId !== null && b.categoryId !== undefined && b.categoryId !== '') {
          if (!(await k.categories(sub)).some((c) => c.id === b.categoryId)) throw new HttpError(400, 'カテゴリーが見つかりません');
          categoryId = String(b.categoryId);
        }
        const link: Link = { sub, memberId, categoryId };
        await store.putLink(data.trip, link);
        return json(200, { link: { memberId, categoryId } });
      }
      case 'POST /kakeibo/sync': {
        // 家計簿に反映: { mode: 'share' } は割り勘の自分の負担額、{ mode: 'manual', amount } は手入力の金額
        const link = await myLink();
        if (!link) throw new HttpError(400, '先に自分の名前を選んで、家計簿と連携してください');
        const b = parseBody(event);
        const mode: ReflectMode = b.mode === 'manual' ? 'manual' : 'share';
        const amount = mode === 'share' ? shareOf(data, link.memberId) : v.amount(b.amount);
        return json(200, { reflected: await reflect(data, link, mode, amount) });
      }
      case 'DELETE /kakeibo': {
        await clearReflected(tripId, sub);
        await store.removeLink(tripId, sub);
        return json(204);
      }
    }
    throw new HttpError(404, '見つかりません');
  }

  // ---------- 家計簿の画面から (W-SSO のみ) ----------

  async function kakeiboAppRoute(event: Event): Promise<Result> {
    const sub = kakeiboUser(event);
    const store = getStore();
    const k = kakeibo();
    switch (event.routeKey) {
      case 'GET /me/trips': {
        const trips: MyTrip[] = [];
        for (const t of await store.userTrips(sub)) {
          const data = await store.load(t.tripId);
          const member = data?.members.find((m) => m.id === t.memberId);
          if (data && member) trips.push({ tripId: t.tripId, name: data.trip.name, memberName: member.name });
        }
        return json(200, { trips });
      }
      case 'POST /me/trips/{tripId}/expenses': {
        const tripId = event.pathParameters?.tripId ?? '';
        const link = tripId ? (await store.links(tripId)).find((l) => l.sub === sub) : undefined;
        const data = link ? await store.load(tripId) : null;
        if (!link || !data) throw new HttpError(404, '旅行が見つかりません。mappy の割り勘の画面で、先に家計簿と連携してください');
        if (!data.members.some((m) => m.id === link.memberId)) throw new HttpError(409, 'この旅行のメンバーに自分がいません。mappy で連携し直してください');
        if (data.expenses.length >= LIMITS.expenses) throw new HttpError(400, `支出は ${LIMITS.expenses} 件までです`);

        const txId = String(parseBody(event).txId ?? '');
        const tx = await k.getTx(sub, txId);
        if (!tx) throw new HttpError(404, '家計簿の明細が見つかりません');
        if (tx.type !== 'expense') throw new HttpError(400, '収入は旅行費用にできません');
        if (tx.trip) throw new HttpError(409, 'この明細は、もう旅行費用になっています');
        if (tx.source === 'mappy') throw new HttpError(400, 'mappy が入れた負担分の明細は、旅行費用にできません');
        if (tx.split || tx.advance || tx.installment) throw new HttpError(400, '割り勘・立て替え・分割払いの明細は、旅行費用にできません');

        // 先に家計簿の明細に印を付ける (同時に 2 回押されても、旅行の支出が 2 つできないように)
        const expenseId = newId();
        const marked = await k.markTrip(sub, tx.id, { app: 'mappy', tripId, tripName: data.trip.name, expenseId });
        if (!marked) throw new HttpError(409, 'この明細は、もう旅行費用になっています');
        // 自分が払った、全員の分の支出として入れる (誰の分かは mappy で直せる)
        const expense: StoredExpense = {
          id: expenseId,
          title: (tx.merchant || '家計簿から').slice(0, LIMITS.nameLength),
          amount: tx.amount,
          payer: link.memberId,
          for: data.members.map((m) => m.id),
          date: tx.date,
          by: link.memberId,
          kakeibo: { sub, txId: tx.id },
        };
        try {
          await store.put(tripId, 'expense', expense);
        } catch (e) {
          await k.unmarkTrip(sub, tx.id, expenseId);
          throw e;
        }
        return json(201, { expense: publicExpense(expense), tripName: data.trip.name });
      }
      case 'POST /me/restore': {
        const tx = await k.getTx(sub, String(parseBody(event).txId ?? ''));
        if (!tx) throw new HttpError(404, '家計簿の明細が見つかりません');
        if (!tx.trip || tx.trip.app !== 'mappy') return json(200, { restored: false });
        const { tripId, expenseId } = tx.trip;
        const data = await store.load(tripId);
        const expense = data?.expenses.find((e) => e.id === expenseId && e.kakeibo?.sub === sub && e.kakeibo.txId === tx.id);
        if (expense) await store.remove(tripId, 'expense', expense.id);
        await k.unmarkTrip(sub, tx.id, expenseId);
        return json(200, { restored: true });
      }
    }
    throw new HttpError(404, '見つかりません');
  }

  return async (event: Event): Promise<Result> => {
    try {
      const path = event.routeKey.split(' ')[1] ?? '';
      if (path.startsWith('/trips')) return await ownerRoute(event);
      if (path.startsWith('/kakeibo')) return await kakeiboTripRoute(event);
      if (path.startsWith('/me/')) return await kakeiboAppRoute(event);
      return await memberRoute(event);
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { message: e.message });
      console.error(e);
      return json(500, { message: 'サーバーでエラーが起きました。少し待ってからやり直してください' });
    }
  };
}

let store: Store | undefined;
let kakeiboClient: Kakeibo | undefined;
export const handler = createHandler(
  () => (store ??= new DynamoStore(process.env.TABLE_NAME ?? '')),
  () => new Date(),
  () => (kakeiboClient ??= new DynamoKakeibo(process.env.KAKEIBO_TABLE ?? '')),
);
