# mappy 🗺️

旅行の割り勘と、行った場所を地図にピンで残すアプリです (wakalabo のアプリの 1 つ)。

- **しおり** (旅行のトップ): 日ごとの予定 (時刻・場所・URL・メモ)。旅行中は「今日は ◯ 日目・次の予定・あと何分」を上に出し、今日の日まで自動でスクロールする。
  場所を付けた予定は地図に「予」のピンで出て、「行った！」を押すと本物のピンになり線でつながる。日ごとに使ったお金も見出しに出る
- **地図**: 地図をタップするか「📍 いまここ」で、行った場所にピンを立てる。ピンは行った日時の順に、手書きっぽいゆるい線でつながる
- **割り勘**: 「誰が払った・何に・いくら・誰の分」を入れると、「A → B に 3,200 円」の精算リスト (送金の回数が最小) が出る。払ったら「払った」で記録
- **招待リンク**: 旅行を作った人 (W-SSO でログイン) が招待リンクを送ると、メンバーは**ログインなし**で見て書き込める

```
[スマホ] ─▶ CloudFront + S3 (React の画面)  https://mappy.wakalabo.net
   │          ├─ 地図のタイル: OpenStreetMap (tile.openstreetmap.org)
   │          └─ しおりの場所の検索: Nominatim (nominatim.openstreetmap.org。「検索」を押したときだけ)
   │
   └─▶ API Gateway ─▶ Lambda ─▶ DynamoDB (1 テーブル)
        ├ /trips…  作成者: W-SSO のトークン (グループ app-mappy か admin)
        └ それ以外: メンバー: 招待リンクのトークン (x-trip-token ヘッダー)
```

| ディレクトリ | 内容 |
|---|---|
| `shared/` | 割り勘の計算 (`split.ts`)、線の計算 (`sketch.ts`)、しおりの並べ方 (`itinerary.ts`)、API と画面で共有する型 (`types.ts`) |
| `api/` | Lambda (TypeScript) とテスト |
| `web/` | 画面 (React + Vite + Leaflet) |
| `infra/` | AWS CDK |

## しくみ

### 招待リンク

- リンクは `https://mappy.wakalabo.net/#t=<32 文字>`。`#` 以降はサーバーに送られないので、CloudFront やアクセスログにトークンが残らない。API には `x-trip-token` ヘッダーで送る
- DynamoDB では、リンクから旅行を探すキーにトークンのハッシュ (SHA-256) を使う
- リンクを知っている人は誰でも見て書き込める (知り合い同士で使う前提)。漏れたら作成者が「リンクを作り直す」と、古いリンクは使えなくなる
- ログインなしで呼べる API があるので、API Gateway で回数を絞っている (1 秒 10 回、瞬間 20 回)
- 招待リンクで開いた旅行は、その端末のホームに「この端末で開いた旅行」として残る

### 割り勘の計算 (`shared/split.ts`)

- 金額は円の整数だけ。対象者で均等に割り、割り切れない端数はメンバーの表示順で先頭の人から 1 円ずつ寄せる (合計は必ず一致)
- 各自の差額 (払った額 − 負担する額) を出し、払う額・もらう額が大きい人から組み合わせる。送金は多くても「人数 − 1」回
- 「払った」で記録した精算も差額に入る。全員払い終わると精算リストは空になる

### 線 (`shared/sketch.ts`)

- ピンを行った日時の順に並べ、隣どうしを 3 次ベジェ曲線で少しだけふくらませてつなぐ (手書きっぽく)
- ふくらみ方はピンの id から決めるので、開くたびに形が変わることはない。道路に沿った経路は出さない (経路検索の API が要り、費用もかかるため)

### 地図

- Leaflet + OpenStreetMap のタイル (API キー不要・無料)。地図の右下にクレジット表記が必要 (表示済み)
- OpenStreetMap のタイルは [利用規約](https://operations.osmfoundation.org/policies/tiles/) があり、大量のアクセスは不可。知り合いで使う規模なら問題ない。たくさんの人に使うなら、Amazon Location Service などに切り替える
- 場所の名前での検索はない (無料の検索サービスは入力しながらの候補表示が禁止のため)。ピンの名前は手で入れる

## データ (DynamoDB 1 テーブル、オンデマンド)

| PK | SK | 中身 |
|---|---|---|
| `TRIP#<id>` | `META` | 旅行名・作成日時・作成者 (sub)・招待リンク |
| `TRIP#<id>` | `MEMBER#<id>` / `PIN#<id>` / `EXP#<id>` / `XFER#<id>` | メンバー・ピン・支出・精算の記録 |
| `TOKEN#<sha256>` | `TRIP` | 招待リンク → 旅行 |
| `OWNER#<sub>` | `TRIP#<id>` | 作成者の旅行一覧 |

旅行の画面は Query 1 回で全部そろう。テーブルは削除保護つきで、スタックを消しても残る。

上限: メンバー 30 人、ピン 500 個、支出 1,000 件、精算の記録 500 件、1 人が作れる旅行 100 件。

## デプロイ (CloudShell)

GitHub Actions からのデプロイは、このアカウントの制限 (SCP) で使えないため、AWS コンソールの **CloudShell** から行います。
リージョンは `ap-southeast-2` に固定しています (`shared/types.ts` の `REGION`)。

### 初回

1. **wakalabo-apps を先にデプロイし直す** (`shared/apps.ts` に mappy を追加済み)。
   Cognito のグループ `app-mappy` ができ、W-SSO がログイン後に mappy へ戻れるようになる
2. 独自ドメイン `mappy.wakalabo.net` の証明書を us-east-1 で申請し (kakeibo と同じ手順)、`ISSUED` になったら
   `infra/cdk.json` の `domainName` と `certificateArn` に書いて commit する
3. 下のコマンドでデプロイし、お名前.com で `mappy` の CNAME を出力の `Mappy.CloudFrontDomain` に向ける
4. ダッシュボードの「ユーザー管理」で、旅行を作る人に mappy を使えるように設定する (メンバーは設定不要)

W-SSO は `shared/apps.ts` の URL (`https://mappy.wakalabo.net`) にしか戻らないので、独自ドメインを設定するまでは旅行を作れません
(招待リンクで開く側は、CloudFront の URL でも動きます)。

```bash
source ~/.nvm/nvm.sh && nvm use 22 >/dev/null \
  && cd /tmp && rm -rf mappy && git clone --depth 1 https://github.com/ikumi10132/mappy.git && cd mappy \
  && npm ci && npm run build && cd infra && npx cdk deploy Mappy --require-approval never
```

(`nvm: command not found` と出たら、先に `curl -so- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash && source ~/.nvm/nvm.sh && nvm install 22`)

CloudShell から認証なしで clone するため、リポジトリは公開にします。メールアドレスなどの個人情報や秘密情報は置かないでください。

### 家計簿 (MyKakeibo!) との連携

`infra/cdk.json` の `"kakeibo": true` で有効です (家計簿のテーブルを SSM `/wakalabo/kakeibo/table-name`・`table-arn` から読むので、家計簿がデプロイ済みであること)。

- 割り勘のタブの「家計簿と連携」で、自分のメンバーと家計簿のカテゴリーを選び、「家計簿に反映」を押すと、**旅行の費用が旅行の最終日に 1 件だけ**家計簿に入る
  (記録元「mappy」。金額は割り勘の自分の負担額か手入力。押すたびに入れ直す。精算の送金は入れない。最終日は日程 → 予定の最後の日 → 支出の最後の日)
- 家計簿の明細で「旅行費用にする」を押すと、その明細は家計簿の集計から外れ、この旅行の支出 (自分が払った・全員の分) になる。「旅行費用から戻す」で元に戻る
- この欄は W-SSO でログインしていて、家計簿を使える人 (`app-kakeibo` か `admin`) にだけ出る。API も同じ確認をする。招待リンクだけのメンバーには出ない

デプロイの順番: **家計簿 → mappy → 家計簿をもう一度** (家計簿は mappy の API の URL を SSM `/wakalabo/mappy/api-url` から読む)。
家計簿と連携しないときは `npx cdk deploy Mappy -c kakeibo=false ...` でデプロイできます。

## 費用の目安

DynamoDB (オンデマンド)・Lambda・API Gateway・CloudFront・S3 は、知り合いで使う規模ならほぼ無料枠内です。
旅行 1 件のデータは数十 KB 程度。地図のタイルは OpenStreetMap から直接読むので AWS の費用はかかりません。
すべてのリソースに `app=mappy` のタグを付けているので、ダッシュボードの「AWS」でアプリ別の利用料に出ます。

## 開発

```bash
npm ci
npm run typecheck
npm test
```

画面をローカルで動かすときは `web/public/config.example.json` を `web/public/config.json` にコピーして API の URL などを書き、
`npm run dev`。ローカルの画面から API を呼ぶには `npx cdk deploy -c localDev=true` でデプロイする (http://localhost:5173 を許可する)。

`web/src/wsso-client.ts`・`web/src/wakalabo-log.ts`・`web/legacy-css.ts`・`infra/lib/csp.ts` は wakalabo-apps からのコピー
(`csp.ts` だけ、地図のタイルを許可する `img` を足している)。
