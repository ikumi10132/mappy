import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import type { CreateTripResponse, KakeiboStatus, MyTrip, TripData } from '../../shared/types.js';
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

test('旅行費用にすると、家計簿には自分の負担分だけが残る', async () => {
  const { call, kb, token, tripId, trip } = await withLinkedTrip();
  const hotel = kb.add(AYA, { date: '2026-12-01', amount: 36000, merchant: 'ホテル京都' });
  kb.add(AYA, { date: '2026-12-01', amount: 500, merchant: 'コンビニ' }); // 旅行と関係ない明細
  assert.equal(kb.total(AYA), 36500);

  // 家計簿の画面: 連携している旅行を選んで「旅行費用にする」
  const trips = (await call('GET /me/trips', { sub: AYA })).body!.trips as MyTrip[];
  assert.deepEqual(trips, [{ tripId, name: '京都', memberName: 'あや' }]);
  const r = await call('POST /me/trips/{tripId}/expenses', { sub: AYA, params: { tripId }, body: { txId: hotel.id } });
  assert.equal(r.status, 201);

  // 元の明細は旅行費用になり (集計から外れ)、負担分 36000 / 3 = 12000 円が入る
  assert.equal(hotel.trip?.tripId, tripId);
  assert.equal(kb.total(AYA), 12000 + 500);
  assert.deepEqual(kb.shares(AYA).map((t) => [t.amount, t.merchant, t.categoryId, t.confirmed]), [[12000, 'ホテル京都', 'travel', true]]);

  // mappy では「あやが払った・全員の分」の支出。家計簿の持ち主や明細の id は画面に出さない
  const e = (await trip()).expenses[0]!;
  assert.equal(e.amount, 36000);
  assert.equal(e.fromKakeibo, true);
  assert.equal(e.for.length, 3);
  assert.ok(!('kakeibo' in e));

  // 2 回目は失敗する
  assert.equal((await call('POST /me/trips/{tripId}/expenses', { sub: AYA, params: { tripId }, body: { txId: hotel.id } })).status, 409);
  // mappy が入れた負担分の明細は旅行費用にできない
  const share = kb.shares(AYA)[0]!;
  assert.equal((await call('POST /me/trips/{tripId}/expenses', { sub: AYA, params: { tripId }, body: { txId: share.id } })).status, 400);
  // 連携していない旅行には入れられない
  const other = kb.add(KEN, { date: '2026-12-01', amount: 1000 });
  assert.equal((await call('POST /me/trips/{tripId}/expenses', { sub: KEN, params: { tripId }, body: { txId: other.id } })).status, 404);
});

test('ほかの人の支出が増えたり変わったりすると、負担分も自動で直る', async () => {
  const { call, kb, token, trip, aya, ken, miku } = await withLinkedTrip();
  const put = (id: string, body: unknown) => call('PUT /expenses/{id}', { token, params: { id }, body });
  // けんが払った湯豆腐 7400 円 (3 人): あやは表示順が先頭なので端数を持って 2467 円
  await put('exp-tofu01', { title: '湯豆腐', amount: 7400, payer: ken, for: [aya, ken, miku], date: '2026-12-01' });
  assert.deepEqual(kb.shares(AYA).map((t) => t.amount), [2467]);
  // 対象を 2 人にすると 3700 円に作り直す
  await put('exp-tofu01', { title: '湯豆腐', amount: 7400, payer: ken, for: [aya, ken], date: '2026-12-01' });
  assert.deepEqual(kb.shares(AYA).map((t) => t.amount), [3700]);
  // あやが対象でない支出は入れない
  await put('exp-taxi01', { title: 'タクシー', amount: 2000, payer: aya, for: [ken, miku], date: '2026-12-02' });
  assert.deepEqual(kb.shares(AYA).map((t) => t.amount), [3700]);
  // 支出を消すと負担分も消える
  await call('DELETE /expenses/{id}', { token, params: { id: 'exp-tofu01' } });
  assert.deepEqual(kb.shares(AYA), []);
  assert.equal((await trip()).expenses.length, 1);
  // 精算の記録 (送金) は家計簿に入れない
  await call('POST /transfers', { token, body: { from: ken, to: aya, amount: 1000 } });
  assert.deepEqual(kb.shares(AYA), []);
});

test('家計簿の「旅行費用から戻す」で、元の金額に戻り、旅行からも消える', async () => {
  const { call, kb, tripId, trip } = await withLinkedTrip();
  const hotel = kb.add(AYA, { date: '2026-12-01', amount: 36000, merchant: 'ホテル' });
  await call('POST /me/trips/{tripId}/expenses', { sub: AYA, params: { tripId }, body: { txId: hotel.id } });
  assert.equal(kb.total(AYA), 12000);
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
  // 2 人の分に直す → 負担分 18000、元の明細は旅行費用のまま
  await call('PUT /expenses/{id}', { token, params: { id }, body: { title: 'ホテル', amount: 36000, payer: aya, for: [aya, ken], date: '2026-12-01' } });
  assert.equal(kb.total(AYA), 18000);
  assert.ok(hotel.trip);
  assert.equal((await trip()).expenses[0]!.fromKakeibo, true);
  // 消す → 元の明細は 36000 円に戻る
  await call('DELETE /expenses/{id}', { token, params: { id } });
  assert.equal(hotel.trip, undefined);
  assert.equal(kb.total(AYA), 36000);
});

test('連携をやめると負担分が消える。旅行を消すと、旅行費用の印も外れる', async () => {
  const { call, kb, token, tripId } = await withLinkedTrip();
  const hotel = kb.add(AYA, { date: '2026-12-01', amount: 30000, merchant: 'ホテル' });
  await call('POST /me/trips/{tripId}/expenses', { sub: AYA, params: { tripId }, body: { txId: hotel.id } });
  const status = (await call('GET /kakeibo', { sub: AYA, token })).body as unknown as KakeiboStatus;
  assert.equal(status.synced.length, 1);
  assert.equal(status.link?.categoryId, 'travel');

  assert.equal((await call('DELETE /kakeibo', { sub: AYA, token })).status, 204);
  assert.deepEqual(kb.shares(AYA), []);
  assert.deepEqual((await call('GET /me/trips', { sub: AYA })).body, { trips: [] });

  // もう一度連携してから旅行を消す
  const members = ((await call('GET /trip', { token })).body as unknown as TripData).members;
  await call('PUT /kakeibo', { sub: AYA, token, body: { memberId: members[0]!.id } });
  assert.equal(kb.shares(AYA).length, 1);
  assert.equal((await call('DELETE /trips/{tripId}', { sub: 'owner', groups: '[app-mappy]', params: { tripId } })).status, 204);
  assert.equal(hotel.trip, undefined);
  assert.deepEqual(kb.shares(AYA), []);
  assert.equal(kb.total(AYA), 30000);
});
