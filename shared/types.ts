// API と画面で共有する型と上限

/** shared/apps.ts (wakalabo-apps) の id。AWS リソースの app タグ、Cognito のグループ (app-mappy) にも使う */
export const APP_ID = 'mappy';
export const APP_GROUP = `app-${APP_ID}`;
export const ADMIN_GROUP = 'admin';
/** 家計簿 (MyKakeibo!) を使えるグループ。家計簿との連携は、このグループ (か admin) の人にだけ見せる */
export const KAKEIBO_GROUP = 'app-kakeibo';
/** プロジェクトのリージョン (wakalabo-apps の shared/apps.ts の REGION と同じ)。ほかのリージョンには作らない */
export const REGION = 'ap-southeast-2';

/** 招待リンクのトークンを API に渡すヘッダー (URL に入れるとアクセスログに残るため) */
export const TOKEN_HEADER = 'x-trip-token';

export const LIMITS = {
  nameLength: 40,
  memoLength: 300,
  members: 30,
  pins: 500,
  expenses: 1000,
  transfers: 500,
  plans: 500,
  urlLength: 500,
  /** しおりの日数の上限 */
  days: 60,
  /** 1 件の支出・精算の上限 (円) */
  amount: 10_000_000,
  /** 1 人が作れる旅行の数 */
  tripsPerOwner: 100,
} as const;

export interface Member {
  id: string;
  name: string;
  /** 表示順 (割り切れない端数を寄せる順番にも使う) */
  order: number;
}

/** 地図のピン (行った場所) */
export interface Pin {
  id: string;
  lat: number;
  lng: number;
  name: string;
  /** 行った日時 (ISO 8601)。この順に線を引く */
  visitedAt: string;
  memo?: string;
  /** 立てた人 (メンバーの id) */
  by?: string;
}

/** しおりの予定の場所 (行く予定の場所。地図に「予定ピン」で出す) */
export interface Place {
  name: string;
  lat: number;
  lng: number;
}

/** しおりの予定 */
export interface Plan {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM (任意。なければその日の最初に並べる) */
  time?: string;
  title: string;
  memo?: string;
  /** 予約ページなど (http / https) */
  url?: string;
  place?: Place;
  /** 「行った」で立てたピン (地図の線に入る)。ピンが消されたら、まだ行っていない扱い */
  pinId?: string;
  by?: string;
}

/** 旅行の日程 (しおりの「◯日目」に使う。なければ予定の日付から決める) */
export interface Days {
  start: string;
  end: string;
}

/** 立て替えた支出 */
export interface Expense {
  id: string;
  title: string;
  /** 円 (整数) */
  amount: number;
  /** 払った人 (メンバーの id) */
  payer: string;
  /** 誰の分か (メンバーの id)。この人たちで均等に割る */
  for: string[];
  /** YYYY-MM-DD */
  date: string;
  /** どこで払ったか (ピンの id、任意) */
  pinId?: string;
  by?: string;
  /** 家計簿の明細から「旅行費用にする」で入った支出 */
  fromKakeibo?: boolean;
}

/** 精算で実際に払った記録 (from が to に amount 円払った) */
export interface Transfer {
  id: string;
  from: string;
  to: string;
  amount: number;
  /** ISO 8601 */
  at: string;
  by?: string;
}

export interface TripInfo {
  id: string;
  name: string;
  createdAt: string;
}

/** 招待リンクで開いた旅行の中身 (GET /trip) */
export interface TripData {
  trip: TripInfo;
  members: Member[];
  pins: Pin[];
  expenses: Expense[];
  transfers: Transfer[];
  plans: Plan[];
  days: Days | null;
}

/** 作成者の旅行一覧 (GET /trips) */
export interface OwnedTrip extends TripInfo {
  /** 招待リンクのトークン */
  token: string;
}

export interface CreateTripResponse {
  trip: OwnedTrip;
}

// ---------- 家計簿 (MyKakeibo!) との連携 ----------

export interface KakeiboCategory {
  id: string;
  /** 親 > 子 の表示名 */
  label: string;
  icon: string;
}

/** 家計簿と連携している人の設定 (W-SSO のユーザーごと・旅行ごと) */
export interface KakeiboLink {
  /** この旅行での自分 (メンバーの id) */
  memberId: string;
  /** 負担分の明細に付けるカテゴリー (null なら家計簿の「未確認」に入る) */
  categoryId: string | null;
}

/** 家計簿に入れる金額: 割り勘の自分の負担額 (share) か、手入力した金額 (manual) */
export type ReflectMode = 'share' | 'manual';

/** 家計簿に入れた旅行の費用 (旅行の最終日に 1 件) */
export interface Reflected {
  amount: number;
  /** 家計簿の明細の日付 (旅行の最終日) */
  date: string;
  mode: ReflectMode;
}

/** GET /kakeibo */
export interface KakeiboStatus {
  link: KakeiboLink | null;
  categories: KakeiboCategory[];
  /** いまの割り勘での自分の負担額 (連携していなければ 0) */
  share: number;
  /** 家計簿の明細を入れる日 (旅行の最終日) */
  lastDay: string;
  reflected: Reflected | null;
}

/** 家計簿の画面に出す「旅行費用にできる旅行」(GET /me/trips) */
export interface MyTrip {
  tripId: string;
  name: string;
  memberName: string;
}
