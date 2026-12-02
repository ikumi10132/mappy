// mappy の API (HTTP API + Lambda 1 つ)
//
// 作成者 (W-SSO でログイン、グループ app-mappy か admin):
//   GET /trips                 自分の旅行の一覧 (招待リンクつき)
//   POST /trips                旅行を作る { name, members: string[] }
//   DELETE /trips/{tripId}     旅行を消す (中身もすべて)
//   POST /trips/{tripId}/link  招待リンクを作り直す (古いリンクは使えなくなる)
//
// メンバー (ログインなし、招待リンクのトークンを x-trip-token ヘッダーで送る):
//   GET /trip                              旅行の中身をまとめて取得
//   POST /members, PUT/DELETE /members/{id}
//   PUT/DELETE /pins/{id}                  id は画面で作る (オフラインで作っても重ならないように)
//   PUT/DELETE /expenses/{id}
//   POST /transfers, DELETE /transfers/{id}
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { ADMIN_GROUP, APP_GROUP, LIMITS, TOKEN_HEADER } from '../../shared/types.js';
import type { CreateTripResponse, Member, OwnedTrip, TripData } from '../../shared/types.js';
import { DynamoStore, type Store, type TripMeta } from './store.js';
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
/** サーバーで作る id (メンバー・精算・旅行) */
const newId = () => randomUUID().replace(/-/g, '').slice(0, 20);

function groupsFromClaim(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v !== 'string' || !v) return [];
  // HTTP API の JWT オーソライザーは配列を "[a b]" の文字列で渡す
  return v.replace(/^\[|\]$/g, '').split(/[\s,]+/).filter(Boolean);
}

/** 作成者 (W-SSO でログインし、mappy を使えるユーザー) の sub */
function owner(event: Event): string {
  const claims = event.requestContext.authorizer?.jwt?.claims ?? {};
  const sub = typeof claims.sub === 'string' ? claims.sub : '';
  if (!sub) throw new HttpError(401, 'ログインが必要です');
  const groups = groupsFromClaim(claims['cognito:groups']);
  if (!groups.includes(APP_GROUP) && !groups.includes(ADMIN_GROUP)) throw new HttpError(403, 'mappy を使う権限がありません');
  return sub;
}

const owned = (m: TripMeta): OwnedTrip => ({ id: m.id, name: m.name, createdAt: m.createdAt, token: m.token });

export function createHandler(getStore: () => Store, now: () => Date = () => new Date()) {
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
        await store.deleteTrip(await myTrip(event, sub));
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

  /** 招待リンクのトークンから旅行を開く */
  async function openTrip(event: Event): Promise<TripData> {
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
        return json(200, data);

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

      case 'PUT /expenses/{id}': {
        const expenseId = pathId();
        const isNew = !data.expenses.some((e) => e.id === expenseId);
        if (isNew && data.expenses.length >= LIMITS.expenses) throw new HttpError(400, `支出は ${LIMITS.expenses} 件までです`);
        const expense = v.expense(expenseId, parseBody(event), data.members, data.pins.map((p) => p.id));
        await store.put(tripId, 'expense', expense);
        return json(isNew ? 201 : 200, expense);
      }
      case 'DELETE /expenses/{id}': {
        await store.remove(tripId, 'expense', pathId());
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

  return async (event: Event): Promise<Result> => {
    try {
      const path = event.routeKey.split(' ')[1] ?? '';
      return path.startsWith('/trips') ? await ownerRoute(event) : await memberRoute(event);
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { message: e.message });
      console.error(e);
      return json(500, { message: 'サーバーでエラーが起きました。少し待ってからやり直してください' });
    }
  };
}

let store: Store | undefined;
export const handler = createHandler(() => (store ??= new DynamoStore(process.env.TABLE_NAME ?? '')));
