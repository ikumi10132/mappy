// テストとローカルの動作確認用: 家計簿 (kakeibo) のテーブルの代わり
import type { KakeiboCategory } from '../../shared/types.js';
import { SOURCE, type Kakeibo, type KakeiboTx, type ShareInput, type TripMark } from '../src/kakeibo.js';

export interface MemoryTx extends KakeiboTx {
  categoryId: string | null;
  memo: string;
  confirmed: boolean;
}

export class MemoryKakeibo implements Kakeibo {
  /** sub → 明細 */
  txs = new Map<string, Map<string, MemoryTx>>();
  cats: KakeiboCategory[] = [{ id: 'travel', label: '旅行', icon: '✈️' }];
  private seq = 0;

  enabled() {
    return true;
  }
  /** テスト用: 明細を足す */
  add(sub: string, tx: Partial<MemoryTx> & Pick<MemoryTx, 'amount' | 'date'>): MemoryTx {
    const t: MemoryTx = { id: `${tx.date}_t${++this.seq}`, type: 'expense', merchant: '', source: 'shortcut', categoryId: null, memo: '', confirmed: true, ...tx };
    this.of(sub).set(t.id, t);
    return t;
  }
  of(sub: string) {
    let m = this.txs.get(sub);
    if (!m) this.txs.set(sub, (m = new Map()));
    return m;
  }
  /** 家計簿の集計に入る額 (kakeibo の ownAmount と同じ考え方: 旅行費用にした明細は 0 円) */
  total(sub: string) {
    return [...this.of(sub).values()].filter((t) => t.type === 'expense' && !t.trip).reduce((s, t) => s + t.amount, 0);
  }
  shares(sub: string) {
    return [...this.of(sub).values()].filter((t) => t.source === SOURCE);
  }
  async categories() {
    return this.cats;
  }
  async getTx(sub: string, txId: string) {
    return this.of(sub).get(txId) ?? null;
  }
  async markTrip(sub: string, txId: string, mark: TripMark) {
    const t = this.of(sub).get(txId);
    if (!t || t.trip) return false;
    t.trip = mark;
    return true;
  }
  async unmarkTrip(sub: string, txId: string, expenseId: string) {
    const t = this.of(sub).get(txId);
    if (!t || t.trip?.expenseId !== expenseId) return false;
    delete t.trip;
    return true;
  }
  async createShare(sub: string, s: ShareInput) {
    const t = this.add(sub, { ...s, source: SOURCE, confirmed: !!s.categoryId });
    return t.id;
  }
  async deleteShare(sub: string, txId: string) {
    const t = this.of(sub).get(txId);
    if (!t || t.source !== SOURCE) return false;
    this.of(sub).delete(txId);
    return true;
  }
}
