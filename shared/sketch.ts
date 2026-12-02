// 行った場所を、行った順に「手書きっぽいゆるい線」でつなぐための計算。
// 隣り合うピンの間を、少しだけ左右にふくらませた曲線 (3 次ベジェ) にする。
// ふくらみ方はピンの id から決めるので、開くたびに線の形が変わることはない。
import type { Pin } from './types';

export type LatLng = [number, number];

/** 文字列から 0 以上 1 未満の数を作る (同じ文字列なら必ず同じ数) */
export function seeded(s: string): () => number {
  // FNV-1a で種を作り、mulberry32 で続きの数を出す
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 行った順 (同じ日時なら id 順) */
export function visitOrder(pins: Pin[]): Pin[] {
  return [...pins].sort((a, b) => (a.visitedAt < b.visitedAt ? -1 : a.visitedAt > b.visitedAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export interface SketchOptions {
  /** ふくらみの大きさ (2 点の距離に対する割合の最大値) */
  wobble?: number;
  /** 1 区間を何個の点で描くか */
  steps?: number;
}

/**
 * ピンを行った順につなぐ線の点列。
 * 計算は「経度 × cos(緯度)」と緯度の平面で行う (旅行の範囲なら見た目の歪みは小さい)
 */
export function sketchLine(pins: Pin[], opts: SketchOptions = {}): LatLng[] {
  const wobble = opts.wobble ?? 0.18;
  const steps = Math.max(2, opts.steps ?? 16);
  const ordered = visitOrder(pins);
  if (ordered.length < 2) return [];
  const k = Math.cos((ordered[0]!.lat * Math.PI) / 180) || 1;
  const toXY = (p: Pin): [number, number] => [p.lng * k, p.lat];
  const out: LatLng[] = [[ordered[0]!.lat, ordered[0]!.lng]];
  for (let i = 1; i < ordered.length; i++) {
    const a = ordered[i - 1]!;
    const b = ordered[i]!;
    const [ax, ay] = toXY(a);
    const [bx, by] = toXY(b);
    const dx = bx - ax;
    const dy = by - ay;
    if (dx === 0 && dy === 0) continue; // 同じ場所
    // 進む向きに直角な向き (長さは 2 点の距離と同じ)
    const nx = -dy;
    const ny = dx;
    const rand = seeded(`${a.id}>${b.id}`);
    const r1 = (rand() * 2 - 1) * wobble;
    // 2 つ目の制御点は、1 つ目と同じ側か反対側か (S 字) をランダムに
    const r2 = (rand() * 2 - 1) * wobble;
    const c1: [number, number] = [ax + dx / 3 + nx * r1, ay + dy / 3 + ny * r1];
    const c2: [number, number] = [ax + (dx * 2) / 3 + nx * r2, ay + (dy * 2) / 3 + ny * r2];
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const u = 1 - t;
      const x = u * u * u * ax + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * bx;
      const y = u * u * u * ay + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * by;
      out.push([y, x / k]);
    }
  }
  return out;
}
