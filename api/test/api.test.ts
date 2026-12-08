import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import type { CreateTripResponse, TripData } from '../../shared/types.js';
import { createHandler, hashToken } from '../src/handler.js';
import { MemoryStore } from './memory-store.js';

const NOW = new Date('2026-12-02T03:00:00Z');

function setup() {
  const store = new MemoryStore();
  const handler = createHandler(() => store, () => NOW);
  const call = async (
    routeKey: string,
    o: { sub?: string; groups?: string; token?: string; body?: unknown; params?: Record<string, string> } = {},
  ) => {
    const event = {
      routeKey,
      headers: o.token ? { 'x-trip-token': o.token } : {},
      pathParameters: o.params,
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
      isBase64Encoded: false,
      requestContext: { authorizer: o.sub ? { jwt: { claims: { sub: o.sub, 'cognito:groups': o.groups ?? '[app-mappy]' }, scopes: [] } } : undefined },
    } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
    const r = await handler(event);
    return { status: r.statusCode!, body: r.body ? (JSON.parse(r.body) as Record<string, unknown>) : undefined };
  };
  return { store, call };
}

async function withTrip() {
  const s = setup();
  const r = await s.call('POST /trips', { sub: 'owner-1', body: { name: '京都', members: ['あや', 'けん', 'あや', ' ', 'みく'] } });
  assert.equal(r.status, 201);
  const trip = (r.body as unknown as CreateTripResponse).trip;
  const data = (await s.call('GET /trip', { token: trip.token })).body as unknown as TripData;
  return { ...s, trip, data, token: trip.token };
}

test('旅行を作ると、招待リンクで中身を開ける (重複・空のメンバー名は除く)', async () => {
  const { trip, data, store } = await withTrip();
  assert.match(trip.token, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(data.trip.name, '京都');
  assert.deepEqual(data.members.map((m) => m.name), ['あや', 'けん', 'みく']);
  // トークンそのものはキーにせず、ハッシュで引く
  assert.ok(store.tokens.has(hashToken(trip.token)));
  assert.ok(!store.tokens.has(trip.token));
});

test('作成者の操作には mappy の権限が必要', async () => {
  const { call } = setup();
  assert.equal((await call('GET /trips', { sub: 'u', groups: '[app-kakeibo]' })).status, 403);
  assert.equal((await call('GET /trips', { sub: 'u', groups: '[admin]' })).status, 200);
  assert.equal((await call('GET /trips')).status, 401);
});

test('他の人の旅行は消せない・リンクも作り直せない', async () => {
  const { call, trip } = await withTrip();
  assert.equal((await call('DELETE /trips/{tripId}', { sub: 'owner-2', params: { tripId: trip.id } })).status, 404);
  assert.equal((await call('POST /trips/{tripId}/link', { sub: 'owner-2', params: { tripId: trip.id } })).status, 404);
  const list = await call('GET /trips', { sub: 'owner-2' });
  assert.deepEqual(list.body, { trips: [] });
});

test('リンクを作り直すと、古いリンクは使えなくなる', async () => {
  const { call, trip } = await withTrip();
  const r = await call('POST /trips/{tripId}/link', { sub: 'owner-1', params: { tripId: trip.id } });
  const next = (r.body as unknown as CreateTripResponse).trip.token;
  assert.notEqual(next, trip.token);
  assert.equal((await call('GET /trip', { token: trip.token })).status, 404);
  assert.equal((await call('GET /trip', { token: next })).status, 200);
  const list = (await call('GET /trips', { sub: 'owner-1' })).body as { trips: { token: string }[] };
  assert.equal(list.trips[0]!.token, next);
});

test('おかしなトークンは 404', async () => {
  const { call } = await withTrip();
  assert.equal((await call('GET /trip')).status, 404);
  assert.equal((await call('GET /trip', { token: 'x'.repeat(32) })).status, 404);
  assert.equal((await call('GET /trip', { token: '../../etc' })).status, 404);
});

test('ピンを立てる・直す・消す', async () => {
  const { call, token, data } = await withTrip();
  const body = { lat: 34.99491234567, lng: 135.785, name: '清水寺', visitedAt: '2026-12-01T10:00:00+09:00', by: data.members[0]!.id };
  const r = await call('PUT /pins/{id}', { token, params: { id: 'pin-00001' }, body });
  assert.equal(r.status, 201);
  assert.equal(r.body!.lat, 34.994912);
  assert.equal(r.body!.visitedAt, '2026-12-01T01:00:00.000Z');
  assert.equal((await call('PUT /pins/{id}', { token, params: { id: 'pin-00001' }, body: { ...body, name: '清水の舞台' } })).status, 200);
  let d = (await call('GET /trip', { token })).body as unknown as TripData;
  assert.deepEqual(d.pins.map((p) => p.name), ['清水の舞台']);
  assert.equal((await call('DELETE /pins/{id}', { token, params: { id: 'pin-00001' } })).status, 204);
  d = (await call('GET /trip', { token })).body as unknown as TripData;
  assert.equal(d.pins.length, 0);
});

test('ピンの値の確認', async () => {
  const { call, token } = await withTrip();
  const ok = { lat: 35, lng: 135, name: 'a', visitedAt: '2026-12-01T10:00:00Z' };
  const put = (id: string, b: unknown) => call('PUT /pins/{id}', { token, params: { id }, body: b });
  assert.equal((await put('short', ok)).status, 400);
  assert.equal((await put('pin-00001', { ...ok, lat: 91 })).status, 400);
  assert.equal((await put('pin-00001', { ...ok, lng: '135' })).status, 400);
  assert.equal((await put('pin-00001', { ...ok, name: '   ' })).status, 400);
  assert.equal((await put('pin-00001', { ...ok, visitedAt: 'きのう' })).status, 400);
  assert.equal((await put('pin-00001', { ...ok, name: 'あ'.repeat(41) })).status, 400);
});

test('しおり: 予定を入れる・直す・消す。「行った」のピンが消えたら行っていない扱い', async () => {
  const { call, token, data } = await withTrip();
  const body = {
    date: '2026-12-20',
    time: '09:30',
    title: '清水寺',
    memo: '朝いちばん',
    url: 'https://www.kiyomizudera.or.jp/',
    place: { name: '清水寺', lat: 34.994912345, lng: 135.785 },
    by: data.members[0]!.id,
  };
  const r = await call('PUT /plans/{id}', { token, params: { id: 'plan-0001' }, body });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body!.place, { name: '清水寺', lat: 34.994912, lng: 135.785 });
  // 行った: ピンを立ててから、予定にピンを付ける
  await call('PUT /pins/{id}', { token, params: { id: 'pin-00001' }, body: { lat: 34.99, lng: 135.78, name: '清水寺', visitedAt: '2026-12-20T00:40:00Z' } });
  assert.equal((await call('PUT /plans/{id}', { token, params: { id: 'plan-0001' }, body: { ...body, pinId: 'pin-00001' } })).body!.pinId, 'pin-00001');
  // ないピンは付けない
  assert.equal((await call('PUT /plans/{id}', { token, params: { id: 'plan-0002' }, body: { ...body, pinId: 'nothing-1' } })).body!.pinId, undefined);
  let d = (await call('GET /trip', { token })).body as unknown as TripData;
  assert.equal(d.plans.length, 2);
  assert.equal((await call('DELETE /plans/{id}', { token, params: { id: 'plan-0002' } })).status, 204);
  // 予定を消しても「行った」ピンは残る
  await call('DELETE /plans/{id}', { token, params: { id: 'plan-0001' } });
  d = (await call('GET /trip', { token })).body as unknown as TripData;
  assert.deepEqual([d.plans.length, d.pins.length], [0, 1]);
});

test('しおり: 値の確認と日程', async () => {
  const { call, token } = await withTrip();
  const ok = { date: '2026-12-20', title: '朝ごはん' };
  const put = (b: unknown) => call('PUT /plans/{id}', { token, params: { id: 'plan-0001' }, body: b });
  assert.equal((await put(ok)).status, 201);
  assert.equal((await put({ ...ok, time: '25:00' })).status, 400);
  assert.equal((await put({ ...ok, date: '12/20' })).status, 400);
  assert.equal((await put({ ...ok, url: 'javascript:alert(1)' })).status, 400);
  assert.equal((await put({ ...ok, place: { name: 'x', lat: 100, lng: 0 } })).status, 400);
  assert.equal((await put({ ...ok, title: '' })).status, 400);

  const days = (b: unknown) => call('PUT /days', { token, body: b });
  assert.deepEqual((await days({ start: '2026-12-20', end: '2026-12-22' })).body, { days: { start: '2026-12-20', end: '2026-12-22' } });
  let d = (await call('GET /trip', { token })).body as unknown as TripData;
  assert.deepEqual(d.days, { start: '2026-12-20', end: '2026-12-22' });
  assert.equal((await days({ start: '2026-12-22', end: '2026-12-20' })).status, 400);
  assert.equal((await days({ start: '2026-01-01', end: '2026-12-31' })).status, 400);
  await days({ start: null, end: null });
  d = (await call('GET /trip', { token })).body as unknown as TripData;
  assert.equal(d.days, null);
});

test('支出を入れると精算に反映され、メンバー以外は入れられない', async () => {
  const { call, token, data } = await withTrip();
  const [a, b, c] = data.members.map((m) => m.id) as [string, string, string];
  const ok = { title: '湯豆腐', amount: 9000, payer: a, for: [a, b, c], date: '2026-12-01' };
  assert.equal((await call('PUT /expenses/{id}', { token, params: { id: 'exp-00001' }, body: ok })).status, 201);
  assert.equal((await call('PUT /expenses/{id}', { token, params: { id: 'exp-00002' }, body: { ...ok, payer: 'someone' } })).status, 400);
  assert.equal((await call('PUT /expenses/{id}', { token, params: { id: 'exp-00002' }, body: { ...ok, for: [] } })).status, 400);
  assert.equal((await call('PUT /expenses/{id}', { token, params: { id: 'exp-00002' }, body: { ...ok, amount: 10.5 } })).status, 400);
  assert.equal((await call('PUT /expenses/{id}', { token, params: { id: 'exp-00002' }, body: { ...ok, amount: 0 } })).status, 400);
  assert.equal((await call('PUT /expenses/{id}', { token, params: { id: 'exp-00002' }, body: { ...ok, date: '12/1' } })).status, 400);
  assert.equal((await call('PUT /expenses/{id}', { token, params: { id: 'exp-00002' }, body: { ...ok, pinId: 'nope-0001' } })).status, 400);

  // 精算の記録
  const t = await call('POST /transfers', { token, body: { from: b, to: a, amount: 3000 } });
  assert.equal(t.status, 201);
  assert.equal(t.body!.at, NOW.toISOString());
  assert.equal((await call('POST /transfers', { token, body: { from: a, to: a, amount: 1 } })).status, 400);
});

test('支出や精算に入っているメンバーは消せない', async () => {
  const { call, token, data } = await withTrip();
  const [a, b, c] = data.members.map((m) => m.id) as [string, string, string];
  await call('PUT /expenses/{id}', { token, params: { id: 'exp-00001' }, body: { title: 'x', amount: 100, payer: a, for: [a, b], date: '2026-12-01' } });
  assert.equal((await call('DELETE /members/{id}', { token, params: { id: b } })).status, 409);
  assert.equal((await call('DELETE /members/{id}', { token, params: { id: c } })).status, 204);
});

test('メンバーの追加と名前の変更 (同じ名前は不可)', async () => {
  const { call, token, data } = await withTrip();
  const r = await call('POST /members', { token, body: { name: 'りょう' } });
  assert.equal(r.status, 201);
  assert.equal(r.body!.order, 3);
  assert.equal((await call('POST /members', { token, body: { name: 'りょう' } })).status, 409);
  assert.equal((await call('PUT /members/{id}', { token, params: { id: data.members[0]!.id }, body: { name: 'けん' } })).status, 409);
  assert.equal((await call('PUT /members/{id}', { token, params: { id: data.members[0]!.id }, body: { name: 'あやか' } })).status, 200);
});

test('旅行を消すと、リンクでも開けなくなる', async () => {
  const { call, trip, token } = await withTrip();
  assert.equal((await call('DELETE /trips/{tripId}', { sub: 'owner-1', params: { tripId: trip.id } })).status, 204);
  assert.equal((await call('GET /trip', { token })).status, 404);
});

test('壊れた本文は 400', async () => {
  const { call, token } = await withTrip();
  const r = await createHandler(() => new MemoryStore())({
    routeKey: 'POST /trips',
    headers: {},
    body: '{',
    requestContext: { authorizer: { jwt: { claims: { sub: 'x', 'cognito:groups': '[app-mappy]' }, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer);
  assert.equal(r.statusCode, 400);
  assert.equal((await call('POST /members', { token, body: [] })).status, 400);
});
