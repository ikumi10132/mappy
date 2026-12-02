// データの保存 (DynamoDB 1 テーブル)。handler からはこのインターフェースだけを使う (テストでは MemoryStore に差し替える)
//
//   PK                SK              中身
//   TRIP#<id>         META            旅行名・作成日時・作成者 (sub)・招待リンクのトークン
//   TRIP#<id>         MEMBER#<id>     メンバー
//   TRIP#<id>         PIN#<id>        地図のピン
//   TRIP#<id>         EXP#<id>        支出
//   TRIP#<id>         XFER#<id>       精算で払った記録
//   TOKEN#<sha256>    TRIP            招待リンク → 旅行 (トークンそのものはキーにしない)
//   OWNER#<sub>       TRIP#<id>       作成者の旅行一覧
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
import type { Expense, Member, Pin, TripData, Transfer } from '../../shared/types.js';

export interface TripMeta {
  id: string;
  name: string;
  createdAt: string;
  /** 作成者の Cognito sub */
  owner: string;
  token: string;
  tokenHash: string;
}

export type Kind = 'member' | 'pin' | 'expense' | 'transfer';
export type KindItem = { member: Member; pin: Pin; expense: Expense; transfer: Transfer };

export interface Store {
  tripIdByTokenHash(hash: string): Promise<string | null>;
  meta(tripId: string): Promise<TripMeta | null>;
  /** 旅行の中身をまとめて読む (Query 1 回) */
  load(tripId: string): Promise<TripData | null>;
  ownedTrips(owner: string): Promise<TripMeta[]>;
  createTrip(meta: TripMeta, members: Member[]): Promise<void>;
  /** 招待リンクを作り直す (古いリンクは使えなくなる) */
  replaceToken(meta: TripMeta, token: string, tokenHash: string): Promise<void>;
  deleteTrip(meta: TripMeta): Promise<void>;
  put<K extends Kind>(tripId: string, kind: K, item: KindItem[K]): Promise<void>;
  remove(tripId: string, kind: Kind, id: string): Promise<void>;
}

const PREFIX: Record<Kind, string> = { member: 'MEMBER#', pin: 'PIN#', expense: 'EXP#', transfer: 'XFER#' };
const tripPk = (id: string) => `TRIP#${id}`;
const ownerPk = (sub: string) => `OWNER#${sub}`;
const tokenPk = (hash: string) => `TOKEN#${hash}`;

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

  async load(tripId: string): Promise<TripData | null> {
    const items: Record<string, unknown>[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.db.send(
        new QueryCommand({
          TableName: this.table,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': tripPk(tripId) },
          ExclusiveStartKey: start,
        }),
      );
      items.push(...(r.Items ?? []));
      start = r.LastEvaluatedKey;
    } while (start);
    const meta = items.find((i) => i.sk === 'META');
    if (!meta) return null;
    const of = <T>(prefix: string) => items.filter((i) => String(i.sk).startsWith(prefix)).map((i) => strip<T>(i));
    const m = strip<TripMeta>(meta);
    return {
      trip: { id: m.id, name: m.name, createdAt: m.createdAt },
      members: of<Member>(PREFIX.member).sort((a, b) => a.order - b.order),
      pins: of<Pin>(PREFIX.pin),
      expenses: of<Expense>(PREFIX.expense),
      transfers: of<Transfer>(PREFIX.transfer),
    };
  }

  async ownedTrips(owner: string): Promise<TripMeta[]> {
    const r = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': ownerPk(owner) },
      }),
    );
    return (r.Items ?? []).map((i) => strip<TripMeta>(i));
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
    const keys: { pk: string; sk: string }[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.db.send(
        new QueryCommand({
          TableName: this.table,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': tripPk(meta.id) },
          ProjectionExpression: 'pk, sk',
          ExclusiveStartKey: start,
        }),
      );
      keys.push(...((r.Items ?? []) as { pk: string; sk: string }[]));
      start = r.LastEvaluatedKey;
    } while (start);
    keys.push({ pk: ownerPk(meta.owner), sk: `TRIP#${meta.id}` });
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
}
