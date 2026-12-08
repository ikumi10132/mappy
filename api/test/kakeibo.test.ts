import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import type { CreateTripResponse, KakeiboStatus, MyTrip, Reflected, TripData } from '../../shared/types.js';
import { TOTAL_ID } from '../src/store.js';
import { createHandler } from '../src/handler.js';
import { MemoryKakeibo } from './memory-kakeibo.js';
import { MemoryStore } from './memory-store.js';

const AYA = 'sub-aya';
const KEN = 'sub-ken';

function setup() {
  const store = new MemoryStore();
  const kb = new MemoryKakeibo();
  const handler = createHandler(() => store, () => new Date('2026-12-08T00:00:00Z'), () => kb);
  const call = async (
    routeKey: string,
    o: { sub?: string; groups?: string; token?: string; body?: unknown; params?: Record<string, string> } = {},
  ) => {
    const r = await handler({
      routeKey,
      headers: o.token ? { 'x-trip-token': o.token } : {},
      pathParameters: o.params,
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
      isBase64Encoded: false,
      requestContext: { authorizer: o.sub ? { jwt: { claims: { sub: o.sub, 'cognito:groups': o.groups ?? '[app-kakeibo]' }, scopes: [] } } : undefined },
    } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer);
    return { status: r.statusCode!, body: r.body ? (JSON.parse(r.body) as Record<string, unknown>) : undefined };
  };
  return { store, kb, call };
}

/** 3 人の旅行を作り、あやが家計簿と連携する */
async function withLinkedTrip() {
  const s = setup();
  const r = await s.call('POST /trips', { sub: 'owner', groups: '[app-mappy]', body: { name: '京都', members: ['あや', 'けん', 'みく'] } });
  const token = (r.body as unknown as CreateTripResponse).trip.token;
  const tripId = (r.body as unknown as CreateTripResponse).trip.id;
  const trip = async () => (await s.call('GET /trip', { token })).body as unknown as TripData;
  const [aya, ken, miku] = (await trip()).members.map((m) => m.id) as [string, string, string];
  const link = await s.call('PUT /kakeibo', { sub: AYA, token, body: { memberId: aya, categoryId: 'travel' } });
  assert.equal(link.status, 200);
  return { ...s, token, tripId, trip, aya, ken, miku };
}

test('家計簿との連携は、家計簿を使える W-SSO のユーザーだけ', async () => {
  const { call, token, aya } = await withLinkedTrip();
  // 招待リンクだけ (ログインなし)
  assert.equal((await call('GET /kakeibo', { token })).status, 401);
  // ログインしていても家計簿を使えない人
  assert.equal((await call('GET /kakeibo', { sub: 'x', groups: '[app-mappy]', token })).status, 403);
  assert.equal((await call('GET /me/trips', { sub: 'x', groups: '[app-mappy]' })).status, 403);
  // admin は使える
  assert.equal((await call('GET /kakeibo', { sub: 'x', groups: '[admin]', token })).status, 200);
  // 同じ名前でほかの人は連携できない
  assert.equal((await call('PUT /kakeibo', { sub: KEN, token, body: { memberId: aya } })).status, 409);
});

test('旅行費用にした明細は家計簿の集計から外れ、旅行の支出になる (家計簿には自動では何も入らない)', async () => {
  const { call, kb, tripId, trip } = await withLinkedTrip();
  const hotel = kb.add(AYA, { date: '2026-12-01', amount: 36000, merchant: 'ホテル京都' });
  kb.add(AYA, { date: '2026-12-01', amount: 500, merchant: 'コンビニ' }); // 旅行と関係ない明細
  assert.equal(kb.total(AYA), 36500);

  // 家計簿の画面: 連携している旅行を選んで「旅行費用にする」
  const trips = (await call('GET /me/trips', { sub: AYA })).body!.trips as MyTrip[];
  assert.deepEqual(trips, [{ tripId, name: '京都', memberName: 'あや' }]);
  const r = await call('POST /me/trips/{tripId}/expenses', { sub: AYA, params: { tripId }, body: { txId: hotel.id } });
  assert.equal(r.status, 201);

  // 元の明細は旅行費用になり (集計から外れる)、反映を押すまで家計簿には何も入らない
  assert.equal(hotel.trip?.tripId, tripId);
  assert.equal(kb.total(AYA), 500);
  assert.deepEqual(kb.shares(AYA), []);

  // mappy では「あやが払った・全員の分」の支出。家計簿の持ち主や明細の id は画面に出さない
  const e = (await trip()).expenses[0]!;
  assert.equal(e.amount, 36000);
  assert.equal(e.fromKakeibo, true);
  assert.equal(e.for.length, 3);
  assert.ok(!('kakeibo' in e));

  // 2 回目は失敗する
  assert.equal((await call('POST /me/trips/{tripId}/expenses', { sub: AYA, params: { tripId }, body: { txId: hotel.id } })).status, 409);
  // 連携していない旅行には入れられない
  const other = kb.add(KEN, { date: '2026-12-01', amount: 1000 });
  assert.equal((await call('POST /me/trips/{tripId}/expenses', { sub: KEN, params: { tripId }, body: { txId: other.id } })).status, 404);
});

test('家計簿に反映: 割り勘の負担額か手入力の金額を、旅行の最終日に 1 件だけ入れる (押すたびに入れ直す)', async () => {
  const { call, kb, token, aya, ken, miku } = await withLinkedTrip();
  const put = (id: string, body: unknown) => call('PUT /expenses/{id}', { token, params: { id }, body });
  const reflect = async (body: unknown) => (await call('POST /kakeibo/sync', { sub: AYA, token, body })).body!.reflected as Reflected | null;
  const status = async () => (await call('GET /kakeibo', { sub: AYA, token })).body as unknown as KakeiboStatus;

  // けんが払った湯豆腐 7400 円 (3 人): あやは表示順が先頭なので端数を持って 2467 円。ホテル 30000 円はあやが払った (3 人で 10000 円)
  await put('exp-tofu01', { title: '湯豆腐', amount: 7400, payer: ken, for: [aya, ken, miku], date: '2026-12-01' });
  await put('exp-hotel1', { title: 'ホテル', amount: 30000, payer: aya, for: [aya, ken, miku], date: '2026-12-02' });
  // 支出が変わっても、自動では入れない
  assert.deepEqual(kb.shares(AYA), []);
  let st = await status();
  assert.deepEqual([st.share, st.lastDay, st.reflected], [12467, '2026-12-02', null]);

  // 日程があれば最終日に入れる
  await call('PUT /days', { token, body: { start: '2026-12-01', end: '2026-12-03' } });
  assert.deepEqual(await reflect({ mode: 'share' }), { amount: 12467, date: '2026-12-03', mode: 'share' });
  assert.deepEqual(kb.shares(AYA).map((t) => [t.date, t.amount, t.merchant, t.categoryId]), [['2026-12-03', 12467, '京都', 'travel']]);

  // 手入力にすると、1 件のまま金額が変わる
  assert.deepEqual(await reflect({ mode: 'manual', amount: 20000 }), { amount: 20000, date: '2026-12-03', mode: 'manual' });
  assert.deepEqual(kb.shares(AYA).map((t) => t.amount), [20000]);
  assert.equal((await call('POST /kakeibo/sync', { sub: AYA, token, body: { mode: 'manual', amount: 0 } })).status, 400);
  st = await status();
  assert.deepEqual(st.reflected, { amount: 20000, date: '2026-12-03', mode: 'manual' });

  // 精算の記録 (送金) は関係ない。支出が全部なくなって負担額 0 で反映すると、家計簿の明細は消える
  await call('POST /transfers', { token, body: { from: ken, to: aya, amount: 1000 } });
  await call('DELETE /expenses/{id}', { token, params: { id: 'exp-tofu01' } });
  await call('DELETE /expenses/{id}', { token, params: { id: 'exp-hotel1' } });
  assert.equal(await reflect({ mode: 'share' }), null);
  assert.deepEqual(kb.shares(AYA), []);
});

test('以前の版で支出ごとに入れた明細は、反映で 1 件にまとめ直す', async () => {
  const { call, kb, store, token, tripId, aya, ken } = await withLinkedTrip();
  await call('PUT /expenses/{id}', { token, params: { id: 'exp-tofu01' }, body: { title: '湯豆腐', amount: 6000, payer: ken, for: [aya, ken], date: '2026-12-01' } });
  // 以前の版の記録 (支出ごと)
  const txId = await kb.createShare(AYA, { date: '2026-12-01', amount: 3000, merchant: '湯豆腐', memo: '', categoryId: 'travel' });
  await store.putSynced(tripId, AYA, { expenseId: 'exp-tofu01', txId, amount: 3000, date: '2026-12-01', title: '湯豆腐' });
  const st = (await call('GET /kakeibo', { sub: AYA, token })).body as unknown as KakeiboStatus;
  assert.equal(st.reflected?.amount, 3000);
  await call('POST /kakeibo/sync', { sub: AYA, token, body: { mode: 'share' } });
  assert.deepEqual(kb.shares(AYA).map((t) => t.amount), [3000]);
  assert.deepEqual((await store.synced(tripId, AYA)).map((x) => x.expenseId), [TOTAL_ID]);
});

test('家計簿の「旅行費用から戻す」で、元の金額に戻り、旅行からも消える', async () => {
  const { call, kb, tripId, trip } = await withLinkedTrip();
  const hotel = kb.add(AYA, { date: '2026-12-01', amount: 36000, merchant: 'ホテル' });
  await call('POST /me/trips/{tripId}/expenses', { sub: AYA, params: { tripId }, body: { txId: hotel.id } });
  assert.equal(kb.total(AYA), 0);
  const r = await call('POST /me/restore', { sub: AYA, body: { txId: hotel.id } });
  assert.deepEqual(r.body, { restored: true });
  assert.equal(hotel.trip, undefined);
  assert.equal(kb.total(AYA), 36000);
  assert.equal((await trip()).expenses.length, 0);
});

test('mappy で家計簿から来た支出を消すと、家計簿の明細は元に戻る。直しても連携は残る', async () => {
  const { call, kb, token, tripId, trip, aya, ken } = await withLinkedTrip();
  const hotel = kb.add(AYA, { date: '2026-12-01', amount: 36000, merchant: 'ホテル' });
  await call('POST /me/trips/{tripId}/expenses', { sub: AYA, params: { tripId }, body: { txId: hotel.id } });
  const id = (await trip()).expenses[0]!.id;
  await call('PUT /expenses/{id}', { token, params: { id }, body: { title: 'ホテル', amount: 36000, payer: aya, for: [aya, ken], date: '2026-12-01' } });
  assert.ok(hotel.trip);
  assert.equal((await trip()).expenses[0]!.fromKakeibo, true);
  // 消す → 元の明細は 36000 円に戻る
  await call('DELETE /expenses/{id}', { token, params: { id } });
  assert.equal(hotel.trip, undefined);
  assert.equal(kb.total(AYA), 36000);
});

test('連携をやめると反映した明細が消える。旅行を消すと、旅行費用の印も外れる', async () => {
  const { call, kb, token, tripId } = await withLinkedTrip();
  const hotel = kb.add(AYA, { date: '2026-12-01', amount: 30000, merchant: 'ホテル' });
  await call('POST /me/trips/{tripId}/expenses', { sub: AYA, params: { tripId }, body: { txId: hotel.id } });
  await call('POST /kakeibo/sync', { sub: AYA, token, body: { mode: 'share' } });
  assert.deepEqual(kb.shares(AYA).map((t) => t.amount), [10000]);
  const status = (await call('GET /kakeibo', { sub: AYA, token })).body as unknown as KakeiboStatus;
  assert.equal(status.link?.categoryId, 'travel');

  assert.equal((await call('DELETE /kakeibo', { sub: AYA, token })).status, 204);
  assert.deepEqual(kb.shares(AYA), []);
  assert.deepEqual((await call('GET /me/trips', { sub: AYA })).body, { trips: [] });

  // もう一度連携・反映してから旅行を消す
  const members = ((await call('GET /trip', { token })).body as unknown as TripData).members;
  await call('PUT /kakeibo', { sub: AYA, token, body: { memberId: members[0]!.id } });
  await call('POST /kakeibo/sync', { sub: AYA, token, body: { mode: 'manual', amount: 5000 } });
  assert.equal(kb.shares(AYA).length, 1);
  assert.equal((await call('DELETE /trips/{tripId}', { sub: 'owner', groups: '[app-mappy]', params: { tripId } })).status, 204);
  assert.equal(hotel.trip, undefined);
  assert.deepEqual(kb.shares(AYA), []);
  assert.equal(kb.total(AYA), 30000);
});
