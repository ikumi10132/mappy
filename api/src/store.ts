// データの保存 (DynamoDB 1 テーブル)。handler からはこのインターフェースだけを使う (テストでは MemoryStore に差し替える)
//
//   PK                SK              中身
//   TRIP#<id>         META            旅行名・作成日時・作成者 (sub)・招待リンクのトークン
//   TRIP#<id>         MEMBER#<id>     メンバー
//   TRIP#<id>         PIN#<id>        地図のピン
//   TRIP#<id>         EXP#<id>        支出
//   TRIP#<id>         XFER#<id>       精算で払った記録
//   TRIP#<id>         PLAN#<id>       しおりの予定
//   TRIP#<id>         DAYS#range      しおりの日程 (初日・最終日)
//   TOKEN#<sha256>    TRIP            招待リンク → 旅行 (トークンそのものはキーにしない)
//   OWNER#<sub>       TRIP#<id>       作成者の旅行一覧
//   TRIP#<id>         LINK#<sub>      家計簿と連携している人 (この旅行での自分のメンバー・カテゴリー)
//   TRIP#<id>         KTX#<sub>#TOTAL 家計簿に入れた旅行の費用の明細 (以前の版は KTX#<sub>#<支出> で支出ごと)
//   USER#<sub>        TRIP#<id>       家計簿と連携している旅行の一覧 (家計簿の「旅行費用にする」で選ぶ)
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import type { Days, Expense, KakeiboLink, Member, Pin, Plan, ReflectMode, TripData, TripInfo, Transfer } from '../../shared/types.js';

/** 旅行の費用の明細 (Synced の expenseId) */
export const TOTAL_ID = 'TOTAL';

/** 保存している支出。家計簿から来た支出は、元の明細 (持ち主の sub と明細の id) を覚えておく (画面には返さない) */
export interface StoredExpense extends Expense {
  kakeibo?: { sub: string; txId: string };
}
export interface StoredTripData extends TripData {
  expenses: StoredExpense[];
}

/** 家計簿と連携している人 */
export interface Link extends KakeiboLink {
  sub: string;
}

/**
 * 家計簿に入れた明細。いまは旅行の費用を 1 件だけ (expenseId = TOTAL_ID)。
 * 以前の版は支出ごとに 1 件入れていた (expenseId = 支出の id)。「家計簿に反映」で 1 件にまとめ直す
 */
export interface Synced {
  expenseId: string;
  mode?: ReflectMode;
  /** 家計簿の明細の id */
  txId: string;
  amount: number;
  date: string;
  title: string;
}

export interface UserTrip {
  tripId: string;
  name: string;
  memberId: string;
}

export interface TripMeta {
  id: string;
  name: string;
  createdAt: string;
  /** 作成者の Cognito sub */
  owner: string;
  token: string;
  tokenHash: string;
}

export type Kind = 'member' | 'pin' | 'expense' | 'transfer' | 'plan' | 'days';
/** 日程は旅行に 1 つだけ (id は DAYS_ID) */
export type DaysItem = Days & { id: string };
export const DAYS_ID = 'range';
export type KindItem = { member: Member; pin: Pin; expense: StoredExpense; transfer: Transfer; plan: Plan; days: DaysItem };

/** 保存している日程 → 画面に返す形 */
export const toDays = (d: DaysItem | undefined): Days | null => (d ? { start: d.start, end: d.end } : null);

export interface Store {
  tripIdByTokenHash(hash: string): Promise<string | null>;
  meta(tripId: string): Promise<TripMeta | null>;
  /** 旅行の中身をまとめて読む (Query 1 回) */
  load(tripId: string): Promise<StoredTripData | null>;
  ownedTrips(owner: string): Promise<TripMeta[]>;
  createTrip(meta: TripMeta, members: Member[]): Promise<void>;
  /** 招待リンクを作り直す (古いリンクは使えなくなる) */
  replaceToken(meta: TripMeta, token: string, tokenHash: string): Promise<void>;
  deleteTrip(meta: TripMeta): Promise<void>;
  put<K extends Kind>(tripId: string, kind: K, item: KindItem[K]): Promise<void>;
  remove(tripId: string, kind: Kind, id: string): Promise<void>;

  // 家計簿との連携
  links(tripId: string): Promise<Link[]>;
  putLink(trip: TripInfo, link: Link): Promise<void>;
  removeLink(tripId: string, sub: string): Promise<void>;
  userTrips(sub: string): Promise<UserTrip[]>;
  synced(tripId: string, sub: string): Promise<Synced[]>;
  putSynced(tripId: string, sub: string, s: Synced): Promise<void>;
  removeSynced(tripId: string, sub: string, expenseId: string): Promise<void>;
}

const PREFIX: Record<Kind, string> = { member: 'MEMBER#', pin: 'PIN#', expense: 'EXP#', transfer: 'XFER#', plan: 'PLAN#', days: 'DAYS#' };
const tripPk = (id: string) => `TRIP#${id}`;
const ownerPk = (sub: string) => `OWNER#${sub}`;
const tokenPk = (hash: string) => `TOKEN#${hash}`;
const userPk = (sub: string) => `USER#${sub}`;
const linkSk = (sub: string) => `LINK#${sub}`;
const syncedSk = (sub: string, expenseId: string) => `KTX#${sub}#${expenseId}`;

/** DynamoDB の項目からキーなどを除いて、画面に返す形にする */
function strip<T>(item: Record<string, unknown>): T {
  const { pk: _pk, sk: _sk, ...rest } = item;
  return rest as T;
}

export class DynamoStore implements Store {
  private db: DynamoDBDocumentClient;

  constructor(
    private table: string,
    client = new DynamoDBClient({}),
  ) {
    this.db = DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });
  }

  async tripIdByTokenHash(hash: string): Promise<string | null> {
    const r = await this.db.send(new GetCommand({ TableName: this.table, Key: { pk: tokenPk(hash), sk: 'TRIP' } }));
    return typeof r.Item?.tripId === 'string' ? r.Item.tripId : null;
  }

  async meta(tripId: string): Promise<TripMeta | null> {
    const r = await this.db.send(new GetCommand({ TableName: this.table, Key: { pk: tripPk(tripId), sk: 'META' } }));
    return r.Item ? strip<TripMeta>(r.Item) : null;
  }

  /** pk の項目をすべて読む (sk の前方一致で絞れる) */
  private async queryAll(pk: string, skPrefix?: string, projection?: string): Promise<Record<string, unknown>[]> {
    const items: Record<string, unknown>[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.db.send(
        new QueryCommand({
          TableName: this.table,
          KeyConditionExpression: skPrefix ? 'pk = :pk AND begins_with(sk, :sk)' : 'pk = :pk',
          ExpressionAttributeValues: { ':pk': pk, ...(skPrefix && { ':sk': skPrefix }) },
          ProjectionExpression: projection,
          ExclusiveStartKey: start,
        }),
      );
      items.push(...(r.Items ?? []));
      start = r.LastEvaluatedKey;
    } while (start);
    return items;
  }

  async load(tripId: string): Promise<StoredTripData | null> {
    const items = await this.queryAll(tripPk(tripId));
    const meta = items.find((i) => i.sk === 'META');
    if (!meta) return null;
    const of = <T>(prefix: string) => items.filter((i) => String(i.sk).startsWith(prefix)).map((i) => strip<T>(i));
    const m = strip<TripMeta>(meta);
    return {
      trip: { id: m.id, name: m.name, createdAt: m.createdAt },
      members: of<Member>(PREFIX.member).sort((a, b) => a.order - b.order),
      pins: of<Pin>(PREFIX.pin),
      expenses: of<StoredExpense>(PREFIX.expense),
      transfers: of<Transfer>(PREFIX.transfer),
      plans: of<Plan>(PREFIX.plan),
      days: toDays(of<DaysItem>(PREFIX.days)[0]),
    };
  }

  async ownedTrips(owner: string): Promise<TripMeta[]> {
    return (await this.queryAll(ownerPk(owner))).map((i) => strip<TripMeta>(i));
  }

  async createTrip(meta: TripMeta, members: Member[]): Promise<void> {
    // 旅行・招待リンク・一覧は必ずそろって作る (メンバーは最大 30 人なので、トランザクションの上限 100 件に収まる)
    await this.db.send(
      new TransactWriteCommand({
        TransactItems: [
          { Put: { TableName: this.table, Item: { pk: tripPk(meta.id), sk: 'META', ...meta }, ConditionExpression: 'attribute_not_exists(pk)' } },
          { Put: { TableName: this.table, Item: { pk: tokenPk(meta.tokenHash), sk: 'TRIP', tripId: meta.id } } },
          { Put: { TableName: this.table, Item: { pk: ownerPk(meta.owner), sk: `TRIP#${meta.id}`, ...meta } } },
          ...members.map((m) => ({ Put: { TableName: this.table, Item: { pk: tripPk(meta.id), sk: PREFIX.member + m.id, ...m } } })),
        ],
      }),
    );
  }

  async replaceToken(meta: TripMeta, token: string, tokenHash: string): Promise<void> {
    const next = { ...meta, token, tokenHash };
    await this.db.send(
      new TransactWriteCommand({
        TransactItems: [
          { Put: { TableName: this.table, Item: { pk: tripPk(meta.id), sk: 'META', ...next } } },
          { Put: { TableName: this.table, Item: { pk: ownerPk(meta.owner), sk: `TRIP#${meta.id}`, ...next } } },
          { Delete: { TableName: this.table, Key: { pk: tokenPk(meta.tokenHash), sk: 'TRIP' } } },
          { Put: { TableName: this.table, Item: { pk: tokenPk(tokenHash), sk: 'TRIP', tripId: meta.id } } },
        ],
      }),
    );
  }

  async deleteTrip(meta: TripMeta): Promise<void> {
    // 先に招待リンクを消して、もう開けないようにしてから中身を消す
    await this.db.send(new DeleteCommand({ TableName: this.table, Key: { pk: tokenPk(meta.tokenHash), sk: 'TRIP' } }));
    const items = (await this.queryAll(tripPk(meta.id), undefined, 'pk, sk')) as { pk: string; sk: string }[];
    const keys = items.map(({ pk, sk }) => ({ pk, sk }));
    keys.push({ pk: ownerPk(meta.owner), sk: `TRIP#${meta.id}` });
    // 家計簿と連携していた人の「旅行の一覧」からも消す
    for (const { sk } of items) if (sk.startsWith('LINK#')) keys.push({ pk: userPk(sk.slice('LINK#'.length)), sk: `TRIP#${meta.id}` });
    for (let i = 0; i < keys.length; i += 25) {
      let requests: Record<string, unknown[]> | undefined = {
        [this.table]: keys.slice(i, i + 25).map((Key) => ({ DeleteRequest: { Key } })),
      };
      // 処理しきれなかった分は、少し待ってからやり直す
      for (let attempt = 0; requests && Object.keys(requests).length && attempt < 5; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 100 * 2 ** attempt));
        const r = await this.db.send(new BatchWriteCommand({ RequestItems: requests as never }));
        requests = r.UnprocessedItems as Record<string, unknown[]> | undefined;
      }
    }
  }

  async put<K extends Kind>(tripId: string, kind: K, item: KindItem[K]): Promise<void> {
    await this.db.send(new PutCommand({ TableName: this.table, Item: { pk: tripPk(tripId), sk: PREFIX[kind] + item.id, ...item } }));
  }

  async remove(tripId: string, kind: Kind, id: string): Promise<void> {
    await this.db.send(new DeleteCommand({ TableName: this.table, Key: { pk: tripPk(tripId), sk: PREFIX[kind] + id } }));
  }

  async links(tripId: string): Promise<Link[]> {
    return (await this.queryAll(tripPk(tripId), 'LINK#')).map((i) => strip<Link>(i));
  }

  async putLink(trip: TripInfo, link: Link): Promise<void> {
    await this.db.send(
      new TransactWriteCommand({
        TransactItems: [
          { Put: { TableName: this.table, Item: { pk: tripPk(trip.id), sk: linkSk(link.sub), ...link } } },
          { Put: { TableName: this.table, Item: { pk: userPk(link.sub), sk: `TRIP#${trip.id}`, tripId: trip.id, name: trip.name, memberId: link.memberId } } },
        ],
      }),
    );
  }

  async removeLink(tripId: string, sub: string): Promise<void> {
    await this.db.send(
      new TransactWriteCommand({
        TransactItems: [
          { Delete: { TableName: this.table, Key: { pk: tripPk(tripId), sk: linkSk(sub) } } },
          { Delete: { TableName: this.table, Key: { pk: userPk(sub), sk: `TRIP#${tripId}` } } },
        ],
      }),
    );
  }

  async userTrips(sub: string): Promise<UserTrip[]> {
    return (await this.queryAll(userPk(sub), 'TRIP#')).map((i) => strip<UserTrip>(i));
  }

  async synced(tripId: string, sub: string): Promise<Synced[]> {
    return (await this.queryAll(tripPk(tripId), `KTX#${sub}#`)).map((i) => strip<Synced>(i));
  }

  async putSynced(tripId: string, sub: string, s: Synced): Promise<void> {
    await this.db.send(new PutCommand({ TableName: this.table, Item: { pk: tripPk(tripId), sk: syncedSk(sub, s.expenseId), ...s } }));
  }

  async removeSynced(tripId: string, sub: string, expenseId: string): Promise<void> {
    await this.db.send(new DeleteCommand({ TableName: this.table, Key: { pk: tripPk(tripId), sk: syncedSk(sub, expenseId) } }));
  }
}
