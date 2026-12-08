# このプロジェクトについて

- mappy: 旅行の割り勘と、行った場所を地図にピンで残す wakalabo のアプリ (https://mappy.wakalabo.net)
- 構成は wakalabo の他のアプリとそろえる (npm workspaces: `api` / `web` / `infra` + 共有の `shared`、TypeScript、CDK、React + Vite)
- ログインは 2 種類
  - 作成者: W-SSO (wakalabo-apps の共通ログイン)。API の `/trips…` だけ。グループ `app-mappy` か `admin` を Lambda で確認する
  - メンバー: 招待リンクのトークン (URL の `#t=`、API には `x-trip-token` ヘッダー)。ログインなし。トークンを URL のパスやクエリに入れない (アクセスログに残るため)
- 家計簿 (kakeibo) と連携: mappy の Lambda が家計簿のテーブルに直接書く (`api/src/kakeibo.ts`)。入れるのは「家計簿に反映」を押した人の旅行の費用 1 件だけ (`source: 'mappy'`、旅行の最終日、割り勘の負担額か手入力。`Synced` の `TOTAL_ID`)。自動では入れない。家計簿の「旅行費用にする」は `/me/...` (W-SSO・`app-kakeibo` か `admin`)。旅行費用にした明細には `trip` の印を付け、家計簿の一覧・集計から外す。家計簿側の型 (`kakeibo/api/src/types.ts` の `Transaction`) と形をそろえる
- 割り勘の計算 (`shared/split.ts`) と線の計算 (`shared/sketch.ts`) は API と画面で共有する。変えたら `api/test/` のテストも直す
- 地図は Leaflet + OpenStreetMap のタイル。タイルの URL を変えたら `infra/lib/mappy-stack.ts` の `TILE_ORIGIN` (CSP) も変える
- しおり (旅行のトップ): 予定 (`Plan`) と日程 (`Days`)。並べ方・「いま・次の予定」は `shared/itinerary.ts`。場所のある予定は地図に「予」のピンで出し、「行った」で本物のピンを立てて `pinId` でつなぐ。場所の検索は Nominatim (「検索」を押したときだけ呼ぶ。使い方の決まりで自動補完はしない。URL を変えたら `GEOCODER_ORIGIN` も)
- AWS リソースには `app=mappy` のタグを付ける (Cost Explorer でアプリ別の利用料を出すため)
- リージョンは `shared/types.ts` の `REGION` (ap-southeast-2) に固定。ほかのリージョンにリソースを作らない
- DynamoDB のテーブルは削除保護つき・スタックを消しても残す (旅行のデータを失わないため)
- デプロイはユーザーが AWS CloudShell で README のコマンドを貼り付けて行う。GitHub Actions からはデプロイできない (SCP で OIDC 連携が禁止)
- リポジトリは公開 (CloudShell から認証なしで clone するため)。メールアドレスなどの個人情報や秘密情報は置かない
- 費用はできるだけ 0 円に近づける
- 古い iPad (iOS 12) でも動くようにする (`@vitejs/plugin-legacy`、`legacy-css.ts`。新しい API は存在を確かめてから使う)
- 変更したら `npm run typecheck` と `npm test` を通す
