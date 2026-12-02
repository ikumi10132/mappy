import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seeded, sketchLine, visitOrder } from '../../shared/sketch.js';
import type { Pin } from '../../shared/types.js';

const pin = (id: string, lat: number, lng: number, visitedAt: string): Pin => ({ id, lat, lng, name: id, visitedAt });
const kyoto = [
  pin('p-kiyomizu', 34.9949, 135.785, '2026-12-01T10:00:00Z'),
  pin('p-fushimi', 34.9671, 135.7727, '2026-12-01T08:00:00Z'),
  pin('p-kinkaku', 35.0394, 135.7292, '2026-12-01T14:00:00Z'),
];

test('行った日時の順に並べる (同じ日時なら id 順)', () => {
  assert.deepEqual(visitOrder(kyoto).map((p) => p.id), ['p-fushimi', 'p-kiyomizu', 'p-kinkaku']);
  const same = [pin('b', 0, 0, '2026-12-01T00:00:00Z'), pin('a', 1, 1, '2026-12-01T00:00:00Z')];
  assert.deepEqual(visitOrder(same).map((p) => p.id), ['a', 'b']);
});

test('同じ文字列からは同じ数が出る', () => {
  const a = seeded('x');
  const b = seeded('x');
  const c = seeded('y');
  const xs = [a(), a(), a()];
  assert.deepEqual(xs, [b(), b(), b()]);
  assert.notDeepEqual(xs, [c(), c(), c()]);
  assert.ok(xs.every((v) => v >= 0 && v < 1));
});

test('線は行った順にピンを通り、毎回同じ形', () => {
  const line = sketchLine(kyoto, { steps: 10 });
  const ordered = visitOrder(kyoto);
  assert.equal(line.length, 1 + 10 * (ordered.length - 1));
  // 始点・各ピン・終点を通る
  ordered.forEach((p, i) => {
    const pt = line[i * 10]!;
    assert.ok(Math.abs(pt[0] - p.lat) < 1e-9 && Math.abs(pt[1] - p.lng) < 1e-9, `${p.id} を通る`);
  });
  assert.deepEqual(sketchLine([...kyoto].reverse(), { steps: 10 }), line);
});

test('線はまっすぐではなく、少しだけふくらむ', () => {
  const [a, b] = [pin('a', 35, 135, '1'), pin('b', 35, 135.1, '2')];
  const line = sketchLine([a, b], { steps: 20 });
  const maxOff = Math.max(...line.map(([lat]) => Math.abs(lat - 35)));
  assert.ok(maxOff > 0, '少しは曲がる');
  assert.ok(maxOff < 0.1 * 0.3, 'ふくらみは距離の 3 割より小さい');
});

test('ピンが 1 個以下なら線はない。同じ場所が続くときは飛ばす', () => {
  assert.deepEqual(sketchLine([]), []);
  assert.deepEqual(sketchLine([kyoto[0]!]), []);
  const dup = [pin('a', 35, 135, '1'), pin('b', 35, 135, '2')];
  assert.deepEqual(sketchLine(dup), [[35, 135]]);
});
