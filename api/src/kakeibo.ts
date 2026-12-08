// 家計簿 (MyKakeibo!) のテーブルを読み書きする。kakeibo の形のまま書く (mytask・waripo と同じやり方)
//
//   USER#<sub>   TX#<日付>#<id>   明細
//   USER#<sub>   CAT#<id>         カテゴリー (読むだけ)
//
// mappy がするのは次の 3 つだけ:
//   1. 「旅行費用にする」: 明細に trip の印を付ける (kakeibo の集計では自分の負担 0 円になる)。戻すときは印を外す
//   2. 旅行の自分の負担分を、source = 'mappy' の明細として作る・消す (ほかの明細は消さない)
//   3. カテゴリーを読む
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { randomUUID } from 'node:crypto';
import type { KakeiboCategory } from '../../shared/types.js';

export const SOURCE = 'mappy';

/** kakeibo の明細に付ける「旅行費用にした」印 (kakeibo の Transaction.trip と同じ形) */
export interface TripMark {
  app: 'mappy';
  tripId: string;
  tripName: string;
  /** mappy の支出の id */
  expenseId: string;
}

/** mappy が読む kakeibo の明細の項目 */
export interface KakeiboTx {
  id: string;
  date: string;
  type: 'expense' | 'income';
  amount: number;
  merchant: string;
  source: string;
  advance?: boolean;
  split?: unknown;
  installment?: unknown;
  trip?: TripMark;
}

export interface ShareInput {
  date: string;
  amount: number;
  merchant: string;
  memo: string;
  categoryId: string | null;
}

export interface Kakeibo {
  enabled(): boolean;
  categories(sub: string): Promise<KakeiboCategory[]>;
  getTx(sub: string, txId: string): Promise<KakeiboTx | null>;
  /** 印を付ける。すでに印がある・明細がないときは false */
  markTrip(sub: string, txId: string, mark: TripMark): Promise<boolean>;
  /** 印を外す (その支出の印のときだけ)。すでに外れている・明細がないときは false */
  unmarkTrip(sub: string, txId: string, expenseId: string): Promise<boolean>;
  /** 自分の負担分の明細を作り、その id を返す */
  createShare(sub: string, s: ShareInput): Promise<string>;
  /** mappy が作った明細だけを消す。家計簿ですでに消されていたら false */
  deleteShare(sub: string, txId: string): Promise<boolean>;
}

/** kakeibo の明細の id ("YYYY-MM-DD_xxxx") → キー */
export const txKey = (sub: string, txId: string) => {
  const m = txId.match(/^(\d{4}-\d{2}-\d{2})_([A-Za-z0-9]+)$/);
  if (!m) return null;
  return { PK: `USER#${sub}`, SK: `TX#${m[1]}#${m[2]}` };
};

const conditional = async (f: () => Promise<unknown>): Promise<boolean> => {
  try {
    await f();
    return true;
  } catch (e) {
    if (e instanceof ConditionalCheckFailedException) return false;
    throw e;
  }
};

export class DynamoKakeibo implements Kakeibo {
  private db: DynamoDBDocumentClient;

  constructor(
    private table: string,
    client = new DynamoDBClient({}),
  ) {
    this.db = DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });
  }

  enabled() {
    return !!this.table;
  }

  async categories(sub: string): Promise<KakeiboCategory[]> {
    const r = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':sk': 'CAT#' },
      }),
    );
    type Cat = { id: string; name: string; type: string; parentId: string | null; icon: string; order: number };
    const expense = ((r.Items ?? []) as Cat[]).filter((c) => c.type === 'expense').sort((a, b) => a.order - b.order);
    const byId = new Map(expense.map((c) => [c.id, c]));
    return expense
      .filter((c) => !c.parentId)
      .flatMap((p) => [p, ...expense.filter((c) => c.parentId === p.id)])
      .map((c) => {
        const parent = c.parentId ? byId.get(c.parentId) : undefined;
        return { id: c.id, icon: c.icon, label: parent ? `${parent.name} > ${c.name}` : c.name };
      });
  }

  async getTx(sub: string, txId: string): Promise<KakeiboTx | null> {
    const Key = txKey(sub, txId);
    if (!Key) return null;
    const r = await this.db.send(new GetCommand({ TableName: this.table, Key }));
    return (r.Item as KakeiboTx | undefined) ?? null;
  }

  async markTrip(sub: string, txId: string, mark: TripMark): Promise<boolean> {
    const Key = txKey(sub, txId);
    if (!Key) return false;
    return conditional(() =>
      this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key,
          UpdateExpression: 'SET #t = :t',
          ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(#t)',
          ExpressionAttributeNames: { '#t': 'trip' },
          ExpressionAttributeValues: { ':t': mark },
        }),
      ),
    );
  }

  async unmarkTrip(sub: string, txId: string, expenseId: string): Promise<boolean> {
    const Key = txKey(sub, txId);
    if (!Key) return false;
    return conditional(() =>
      this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key,
          UpdateExpression: 'REMOVE #t',
          ConditionExpression: '#t.expenseId = :e',
          ExpressionAttributeNames: { '#t': 'trip' },
          ExpressionAttributeValues: { ':e': expenseId },
        }),
      ),
    );
  }

  async createShare(sub: string, s: ShareInput): Promise<string> {
    const id = `${s.date}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    await this.db.send(
      new PutCommand({
        TableName: this.table,
        Item: {
          ...txKey(sub, id)!,
          id,
          date: s.date,
          type: 'expense',
          amount: s.amount,
          categoryId: s.categoryId,
          payment: 'other',
          merchant: s.merchant,
          memo: s.memo,
          source: SOURCE,
          confirmed: !!s.categoryId,
          advance: false,
          received: null,
          createdAt: new Date().toISOString(),
        },
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
    return id;
  }

  async deleteShare(sub: string, txId: string): Promise<boolean> {
    const Key = txKey(sub, txId);
    if (!Key) return false;
    return conditional(() =>
      this.db.send(
        new DeleteCommand({
          TableName: this.table,
          Key,
          ConditionExpression: '#s = :s',
          ExpressionAttributeNames: { '#s': 'source' },
          ExpressionAttributeValues: { ':s': SOURCE },
        }),
      ),
    );
  }
}
