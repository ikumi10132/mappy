// テストとローカルの動作確認用: メモリに保存する Store
import type { Member, TripInfo } from '../../shared/types.js';
import { toDays, type Kind, type KindItem, type Link, type Store, type StoredTripData, type Synced, type TripMeta, type UserTrip } from '../src/store.js';

/** テスト用: メモリに保存する */
export class MemoryStore implements Store {
  metas = new Map<string, TripMeta>();
  tokens = new Map<string, string>();
  items = new Map<string, Map<string, { kind: Kind; item: KindItem[Kind] }>>();
  linkMap = new Map<string, Link>(); // tripId#sub
  userTripMap = new Map<string, UserTrip>(); // sub#tripId
  syncedMap = new Map<string, Synced>(); // tripId#sub#expenseId

  async tripIdByTokenHash(hash: string) {
    return this.tokens.get(hash) ?? null;
  }
  async meta(tripId: string) {
    return this.metas.get(tripId) ?? null;
  }
  async load(tripId: string): Promise<StoredTripData | null> {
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
      plans: of('plan'),
      days: toDays(of('days')[0]),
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
    for (const l of await this.links(meta.id)) await this.removeLink(meta.id, l.sub);
    for (const k of [...this.syncedMap.keys()]) if (k.startsWith(`${meta.id}#`)) this.syncedMap.delete(k);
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

  async links(tripId: string) {
    return [...this.linkMap.entries()].filter(([k]) => k.startsWith(`${tripId}#`)).map(([, l]) => l);
  }
  async putLink(trip: TripInfo, link: Link) {
    this.linkMap.set(`${trip.id}#${link.sub}`, link);
    this.userTripMap.set(`${link.sub}#${trip.id}`, { tripId: trip.id, name: trip.name, memberId: link.memberId });
  }
  async removeLink(tripId: string, sub: string) {
    this.linkMap.delete(`${tripId}#${sub}`);
    this.userTripMap.delete(`${sub}#${tripId}`);
  }
  async userTrips(sub: string) {
    return [...this.userTripMap.entries()].filter(([k]) => k.startsWith(`${sub}#`)).map(([, t]) => t);
  }
  async synced(tripId: string, sub: string) {
    return [...this.syncedMap.entries()].filter(([k]) => k.startsWith(`${tripId}#${sub}#`)).map(([, s]) => s);
  }
  async putSynced(tripId: string, sub: string, s: Synced) {
    this.syncedMap.set(`${tripId}#${sub}#${s.expenseId}`, s);
  }
  async removeSynced(tripId: string, sub: string, expenseId: string) {
    this.syncedMap.delete(`${tripId}#${sub}#${expenseId}`);
  }
}
