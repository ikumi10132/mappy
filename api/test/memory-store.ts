// テストとローカルの動作確認用: メモリに保存する Store
import type { Member, TripData } from '../../shared/types.js';
import type { Kind, KindItem, Store, TripMeta } from '../src/store.js';

/** テスト用: メモリに保存する */
export class MemoryStore implements Store {
  metas = new Map<string, TripMeta>();
  tokens = new Map<string, string>();
  items = new Map<string, Map<string, { kind: Kind; item: KindItem[Kind] }>>();

  async tripIdByTokenHash(hash: string) {
    return this.tokens.get(hash) ?? null;
  }
  async meta(tripId: string) {
    return this.metas.get(tripId) ?? null;
  }
  async load(tripId: string): Promise<TripData | null> {
    const m = this.metas.get(tripId);
    if (!m) return null;
    const all = [...(this.items.get(tripId)?.values() ?? [])];
    const of = <K extends Kind>(k: K) => all.filter((i) => i.kind === k).map((i) => i.item as KindItem[K]);
    return {
      trip: { id: m.id, name: m.name, createdAt: m.createdAt },
      members: of('member').sort((a, b) => a.order - b.order),
      pins: of('pin'),
      expenses: of('expense'),
      transfers: of('transfer'),
    };
  }
  async ownedTrips(owner: string) {
    return [...this.metas.values()].filter((m) => m.owner === owner);
  }
  async createTrip(meta: TripMeta, members: Member[]) {
    this.metas.set(meta.id, meta);
    this.tokens.set(meta.tokenHash, meta.id);
    this.items.set(meta.id, new Map(members.map((m) => [`member#${m.id}`, { kind: 'member' as const, item: m }])));
  }
  async replaceToken(meta: TripMeta, token: string, tokenHash: string) {
    this.tokens.delete(meta.tokenHash);
    this.tokens.set(tokenHash, meta.id);
    this.metas.set(meta.id, { ...meta, token, tokenHash });
  }
  async deleteTrip(meta: TripMeta) {
    this.tokens.delete(meta.tokenHash);
    this.metas.delete(meta.id);
    this.items.delete(meta.id);
  }
  async put<K extends Kind>(tripId: string, kind: K, item: KindItem[K]) {
    this.items.get(tripId)!.set(`${kind}#${item.id}`, { kind, item });
  }
  async remove(tripId: string, kind: Kind, id: string) {
    this.items.get(tripId)?.delete(`${kind}#${id}`);
  }
}
