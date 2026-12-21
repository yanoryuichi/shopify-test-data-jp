# アーキテクチャ

状態: 実装済みの構成を記載する。設計時の検討や調査の記録には、Issue番号や日付を付けて残す。

## 基本方針

Shopify管理画面に埋め込まれるアプリとして、React Router Framework Modeを使用する。フロントエンドとバックエンドを統合したモノリスで、MVPの検証環境はFly.ioの単一Machineで稼働する。長時間の生成処理はHTTPリクエストから切り離す。

```mermaid
flowchart TD
  A[Shopify管理画面 / React / Polaris] -->|HTTPS / Loader・Action| B[React Router サーバー]
  B --> C[サービス層]
  C --> D[SQLite / Drizzle]
  D --> E[Node.js ジョブ実行処理]
  E --> F[Faker.js 生成処理]
  E -->|HTTPS / Admin GraphQL| G[Shopify]
  E --> D
  G -->|Webhook| B
```

アプリ、ジョブ実行処理、SQLiteは同一Machine上に配置する。ジョブ実行処理はWebサーバーと同じプロセスで動き、サーバーの起動時に開始する（`app/entry.server.tsx`）。Workerのプロセス分離は将来候補とする。

## 技術選定

| 技術 | 選定理由 |
|---|---|
| React Router Framework Mode | Shopify公式テンプレート、認証SDK、App Bridgeとの親和性。Next.js固有のSEO・画像最適化等は初期要件に不要 |
| @react-router/serve | 標準HTTPサーバーを使用し、ExpressやFastifyを独自に実装しない |
| Drizzle ORM / Drizzle Kit | TypeScriptでのスキーマ管理、SQLに近いクエリ、コード生成に依存しない構成 |
| SQLite | 小規模な履歴・認証・ジョブ管理に十分と想定。外部DB不要で低コスト |
| Valibot | 型安全でモジュール化された入力検証。Zod v4でも十分だが軽量さを重視 |
| Faker.js | AIや実データを必要とせず、架空データを生成可能 |
| @napi-rs/canvas | テスト商品の文字画像（PNG）の生成（#44）。文字幅の計測・描画・PNG出力を単一ライブラリで行う |
| Vitest | TypeScript/Vite環境との親和性 |
| Fly.io / Fly Volume | Dockerで実行可能。永続ストレージを利用して単一Machineで完結 |
| GitHub Actions | PRの品質チェックと、手動起動によるFly.ioへのデプロイ |

Neon/Supabaseは将来PostgreSQLが必要になった場合の候補。現段階では外部DBを設けない。SQLiteからPostgreSQLへの移行にはスキーマ・SQL・マイグレーションの調整が必要となる。

## 通信と認証

| 区間 | 方式 |
|---|---|
| ブラウザ → アプリ | Loader / Action / Form / useFetcher |
| アプリ → Shopify | Admin GraphQL API |
| Shopify → アプリ | 認証付きWebhook（Resource Route） |
| アプリ → DB | Drizzle / SQLite |

独立したREST API、OpenAPI、tRPCは初期段階で導入しない。外部向けHTTPエンドポイントが必要な場合はResource Routeを使用する。Loader/Actionは認証と入力検証を行い、サービス層に処理を委譲する。セッションからストアを特定し、すべてのDB操作をストア単位で制限する。

生成・削除のActionは、認証済みセッションに紐づくAdmin GraphQLクライアントで `shop.plan.partnerDevelopment` を確認する。`true` の場合に処理を続け、`false` は403、APIの失敗や判定情報の欠落は503で拒否する。照会は実行のたびに行う。顧客生成・注文生成・生成履歴の各Actionに共通ガードを適用し、商品生成、テスト顧客の登録・解除にも適用し、ジョブの実行側でも同じストア判定を使用する。 [Shopify Admin API 2026-07のShopPlan](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/ShopPlan)

バックグラウンドジョブは、ブラウザのセッションに依存せず利用可能なShopifyオフライン認証情報を使用する。トークンはSDKが有効期限に応じて更新し、有効なセッションを取得できない場合はジョブを停止する。アンインストール時の処理は[ジョブの設計](#ジョブの設計)に記載する。

## ディレクトリ構成

```text
shopify-test-data-jp/
  app/
    routes/             # UI、Loader、Action、Webhook、ヘルスチェック
    components/         # 共通UI
    services/           # ユースケース、データ生成、ジョブ実行（generation-worker）
      shopify/          # Admin GraphQL APIへのアクセス
    db/                 # Drizzleスキーマ、テーブルごとのDBアクセス
    *.ts                # 画面とサーバーで共有する入力検証・集計（Valibotを使用）
    db.server.ts
    entry.server.tsx    # サーバーの入口。ワーカーを開始
    shopify.server.ts   # Shopify公式SDKの設定
  assets/fonts/         # 商品画像用フォント
  drizzle/              # Drizzleマイグレーション
  scripts/migrate.mjs   # マイグレーションの実行
  tests/                # Vitest
  docs/
  extensions/           # Shopify拡張機能用（未使用）
  .github/workflows/    # CI、Fly.ioへの手動デプロイ
  shopify.app.toml      # ローカル開発用のアプリ設定
  shopify.app.flyio.toml # Fly.io環境用のアプリ設定
  shopify.web.toml
  Dockerfile
  fly.toml
  package.json
```

リポジトリ直下にShopifyアプリを配置する。サブプロジェクト化・モノレポ化は行わない。

## DB設計

スキーマは `app/db/schema.ts` を正とする。

| テーブル | 主な項目 |
|---|---|
| `session` | Shopify SDKに必要なセッションID、shop、アクセストークン、リフレッシュトークン、有効期限等（公式アダプターの仕様に従う） |
| `generation_job` | shop、実行ID、種別（顧客・注文・商品）、状態、実行モード、停止理由、キュー登録時刻、確定した生成条件 |
| `generated_customer` | 顧客生成のストア、実行ID、実行内の連番、記録作成時刻、顧客GID、処理状態、削除結果 |
| `generated_order` | 注文生成のストア、実行ID、実行内の連番、注文GID、割り当てた顧客GID、最終試行時刻、処理状態、拒否理由、削除結果 |
| `generated_product` | 商品生成のストア、実行ID、記録作成時刻、商品GID、作成と画像処理の状態、拒否理由、削除結果（#44） |
| `test_customer` | テスト用に登録した既存顧客のストア、顧客GID、登録日時（#79） |

`generation_job` はストアと実行ID、`generated_customer` と `generated_order` はストア・実行ID・連番、`generated_product` はストアと実行ID、`test_customer` はストアと顧客GIDの組を主キーとする。履歴専用のテーブルは設けず、ジョブと生成データの記録から表示する。

Shopify上の顧客・注文データ全体はDBに複製しない。種別ごとのテーブルに生成したIDを記録し、認証済みストアの記録だけを照会・削除の対象とする。DBにはアクセストークンと、再開に必要な生成条件を保存するため、ファイルへのアクセスを制限する。公開用環境での暗号化とバックアップは #95 で扱う。

顧客生成はストアと実行IDで識別する1〜10件を順次処理する。別名アドレスを使う実行は、指定されたアドレスを `generation_job.baseEmail` に保存し、実行IDの先頭8桁を別名の識別子にする。全件が住所まで登録済み・作成失敗・削除済みのいずれかになった時点で `baseEmail` を消去する。結果不明などが残る間は保持する。Loaderはこの値を画面に返さない。表示用には方法だけを `emailSource`（`example` / `alias`）に記録し、`baseEmail` を消去した後も残す。この列を追加する前の実行は、`baseEmail` が残っているか `baseEmailErased` が立っているものだけを `alias` とし、それ以外は判別できないため空（画面では「不明」）とする。ジョブと対象件数分の `generated_customer` を同一トランザクションで保存する。同じ実行IDの再送時は記録済みの結果を返す。顧客作成後はGIDを保存してから住所を登録し、件ごとの状態から進捗を集計する。ジョブ導入前の顧客IDと実行記録はそのまま参照できる。

## ジョブの設計

Actionは認証済みストアのジョブを登録し、実行IDを含む顧客生成画面へリダイレクトする。画面は実行待ち・実行中に認証付きLoaderから進捗を再取得する。ジョブの状態は `pending`、`running`、`completed`、`partial_failed`、`failed` とする。

Webと同じプロセスの常駐ワーカーを単一Machineで動かす。ワーカーはジョブをトランザクション内で取得し、1件ずつ実行する。起動時に中断された `running` を `pending` に戻す。Shopify SDKで対象ストアのオフラインセッションを取得し、SDKが有効期限に応じて更新する。ワーカーは各ジョブの開始・再試行・再開時に開発ストア判定と顧客へのアクセスを確認し、失敗時は停止理由を保存する。

Shopifyへの書き込み前に対象行の状態を保存する。中断・通信断などで結果が不明な場合は、同じストア内で顧客の識別タグと生成したメールアドレスが一致する1件を照合する。住所は記録済みの顧客IDと既定のテスト住所が一致した場合に完了とする。検索結果が空、複数件、または照合できない場合は結果不明を保持し、作成や住所登録を再送しない。未送信の処理、明示的に拒否された住所登録、実行前と判定できたスロットリングは再試行可能とする。認証エラーやスロットリングで停止した場合は画面から再開する。注文ジョブ（#16）と商品ジョブ（#44）も同じキューとワーカーで処理する。

`app/uninstalled` Webhookは、認証済みの配信ごとにセッションの有無にかかわらず次を1トランザクションで行う。対象はWebhookのストアに限る。基準時刻は `X-Shopify-Triggered-At`（SDKの `triggeredAt`）で、欠落・不正・未来の値は受信時刻とする。

- 基準時刻以前に作成した顧客生成の `baseEmail` を消去し、`baseEmailErased` を立てる。
- 基準時刻以前に登録・再登録した `pending` / `running` のジョブを `failed`（停止理由 `uninstalled`）にする。実行中のワーカーの終了処理は `running` の行だけを更新するため、停止を上書きしない。
- 基準時刻以前に登録した既存顧客の登録（`test_customer`）を削除する（#79）。この削除はジョブの停止と別の文で行い、再送でも同じ結果になる。再インストール後の登録は残る。

ワーカーは顧客・注文の作成、住所登録、照合の各データの処理を始める前と、同じデータで追加の書き込みを送る直前に、DB上のジョブが `running` か確認し、そうでなければ処理を終える。送信済みの要求の結果と生成したIDは通常どおり記録する。確認とAPI呼び出しの間の競合の排除と、送信済みの要求の取り消しは行わない。

同じ配信の再送は同じ結果になる。再インストール後に遅れて届いた配信は、基準時刻より後に始めた実行や再開したジョブに影響しない。`baseEmailErased` の実行では、未作成の顧客の作成と、メールアドレスによる照合を行わない。アドレスが空でも `example.com` に切り替えない。これらが残る間は再開・照合を受け付けず、画面に理由を表示する。住所登録の再試行はメールアドレスを使わないため実行できる。この場合、ジョブは停止理由 `email_erased` で終了する。注文ジョブはメールアドレスを保存しないため、再インストール後に画面から再開できる。

## Shopify API

Admin GraphQLと型生成は `2026-07`、Webhookは `2027-01`、SDKの配布設定は `AppDistribution.AppStore` を使用する。アクセススコープは `write_customers`、`write_products`、`write_orders`、`read_shipping` とする。アプリ設定では `app/scopes_update` と `app/uninstalled` を購読する。App Storeの公開要件への適合は #91・#92、必須のコンプライアンスWebhookは #93 で扱う。

| 用途 | Mutation | 方針 |
|---|---|---|
| 顧客生成 | customerCreate / customerAddressCreate | 採用済み |
| 顧客削除 | customerDelete | 開発ストア向けMVPで採用（#18） |
| 注文生成・削除 | orderCreate / orderDelete | 開発ストア向けMVPで採用（#14） |
| 将来の下書き注文 | draftOrderCreate / draftOrderDelete | 候補 |
| 商品生成・削除 | stagedUploadsCreate / productSet / productDelete | 開発ストア向けMVPで採用（#44）。開発ストアで作成・注文での利用・削除を確認済み |

### テスト注文の調査結果

#16のMVPでは、商品バリエーションをID順で先頭の1種類に固定し、数量1で作成する。DBに生成完了の記録があり、Shopifyに存在する同じストアの顧客から選ぶ。候補が不足した場合は生成画面に案内を表示する。新規作成では #77 で商品バリエーションと数量を選ぶ方式に変え、自動選択は #77 以前に受け付けた実行の再開にだけ使う（[商品バリエーションと数量の指定](#商品バリエーションと数量の指定77)）。

顧客を指定しない場合（#56）、ワーカーは最初の注文の前に、記録済みの顧客IDを `Math.random` によるFisher–Yatesシャッフルで並べ替え、`nodes` で50件ずつ存在を照会する。保留中の注文がすべて、その実行でまだ使っていない顧客を得られた時点で照会をやめる。割り当てた顧客は `generated_order.customerId` に保存し、再開時は利用可能なままの顧客を引き継ぐ。記録された顧客が削除などで使えなくなった注文と、記録のない注文（#56以前の実行）には、未使用の顧客を優先して割り当て、足りなければ一巡した後に重複して使う。顧客が1人もいなければ `missing_customer` で停止する。配送先が `customer` の場合は、同じ照会で氏名と `defaultAddress` を読み、既定の住所がある顧客だけを候補にする。存在する顧客がいても住所がある顧客がいなければ `customer_address` で停止する。

顧客の指定は任意とする（#39）。検索は読み取り専用のAction（`/app/orders/customers`）で行い、検索語をURLやアクセスログに残さないようにPOSTで送る。氏名・メールアドレス・検索語はDBに保存しない。#80で顧客選択ダイアログに移し、検索語・検索対象（`filter`）・続きの位置（`after`）を受け取るようにした。応答は顧客ごとに氏名・メールアドレス・区分（`generated` / `registered` / `unregistered`）・選択可否と、続きがある場合のカーソルを返す。

- `target`（画面の表記は「テスト顧客」）: 認証済みストアの登録した既存顧客と利用可能な生成済み顧客のID一覧（登録顧客を先頭）を `nodes` で100件ずつ照会し、氏名とメールアドレスの部分一致をサーバー側で判定して20人ずつ返す。NFKC正規化し、大文字・小文字と空白の違いは無視する。カーソルは一覧上の21人目の該当者の位置で、次の該当者が見つかった場合だけ返す。一覧はDBの記録から毎回作るため、読み込みの間に顧客が生成・登録・解除されると位置がずれ、重複や読み飛ばしが起こり得る。重複は画面で除き、読み飛ばしは検索し直しで解消する。生成済み顧客が多いと、該当者を探す照会に時間がかかる。
- `all`（画面の表記は「すべて」）・`normal`（画面の表記は「通常顧客」）: #79と同じShopifyの顧客検索（`customers`、各語の前方一致）を20人ずつ行い、`pageInfo.endCursor` をカーソルにする。区分はアプリの生成記録と登録で判定し、選択可否は `target` と同じ対象（利用可能な生成済み顧客と登録した既存顧客）とする。住所登録が完了していないなど利用できない生成済み顧客は、区分を表示して選択不可にする。`normal` はShopifyの検索で「アプリに登録していない顧客」を条件にできないため、ページから生成記録のある顧客と登録した既存顧客を除いて返す。表示が少なくなりすぎないよう、該当者が20人に達するか続きがなくなるまでページ単位で読み進める。1回の応答で読むページは最大5（`normalCustomerPagesMax`）とし、テスト顧客が多いストアで照会が増えすぎないようにする。ページの途中で打ち切らず、最後に読んだページのカーソルを返すため、読み飛ばしは起こらない。上限まで読んでも該当者がいない場合は、0人と続きのカーソルを返す。
- 区分と不正な位置・カーソルはValibotで検証し、Shopifyを照会せずに拒否する。画面は「検索」ボタンかEnterキーで実行した検索条件を応答に対応づけ、編集中の条件とは区別する。「さらに表示」は表示中の結果の実行済みの条件とカーソルで読み込み、同じ条件の結果にだけ続きを追加する。新しい検索の結果は置き換え、置き換えられた古い要求の応答は反映しない（#77の商品検索と同じ方式）。
- ダイアログでの登録は、#79の登録Action（`/app/test-customers`、`intent=register`・`confirmed=true`）をそのまま呼ぶ。開発ストアの確認、生成済み顧客の拒否、認証済みストアでの存在確認は#79と同じで、成功した場合だけ画面上の区分を登録済みにして選択中にする。

指定した顧客IDは、Actionでストアの利用可能な生成済み顧客であること（#79以降はテスト用に登録した既存顧客も可。[テスト用に登録した既存顧客](#テスト用に登録した既存顧客79)）を確認してから `generation_job.customerId` に保存する。ワーカーは実行と再開のたびに記録とShopifyの存在を確認し、利用できなければ `selected_customer` で停止する。利用できれば全件をその顧客に割り当てる。

注文処理日時の指定（#41）は任意とする。画面上の表記は、Shopify管理画面の注文の日付に対応し、時刻も含むことが分かるように「注文日時」とする。画面は日付を `s-date-field`、時・分を `s-select` で受け取り、`YYYY-MM-DDTHH:mm` を日本時間（UTC+9、夏時間なし）として送信する。Actionは存在しない日時と現在より後の日時を拒否し、UTC時刻を `generation_job.processedAt` に保存する。ワーカーは同じ実行の全件と再開時に、`orderCreate` の `processedAt` にISO 8601形式で渡す。未指定の場合は入力を省略し、Shopifyの既定（作成時の日時）とする。Shopify上の作成日時 `createdAt` は `orderCreate` の入力に含まれず、常に実際の作成日時になる。アプリ側では過去の下限を設けず、Shopifyが拒否した場合は `PROCESSED_AT_INVALID` を作成失敗として表示する。[注文入力](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/OrderCreateOrderInput)

2026年12月9日に開発ストアで `shopify app execute`（Admin GraphQL `2026-07`）を使い、`processedAt` を約90日前（`2026-09-10T12:00:00+09:00`）としたテスト注文1件を作成した。応答の `processedAt` は指定どおり、`createdAt` は実行時刻だった。作成直後に注文ID（`node`）、識別タグ、注文番号で照会でき、`orderDelete` で削除し、削除後の照会が `null` と0件であることを確認した。このことから、通常の注文スコープの60日の範囲は `processedAt` ではなく作成日時を基準とすると判断し、60日より前の処理日時も許可する。作成から60日を過ぎた後の照会・削除は、処理日時の指定にかかわらず従来の注文と同じ制約を受ける。

注文番号からの複製（#40）は、読み取り専用のAction（`/app/orders/source`）で認証済みストアの注文を `orders(query: "name:...")` で検索し、注文番号が完全一致する1件だけを返す。画面は検索を送信した時点の注文番号を保持し、入力欄の値（前後の空白を除く）と一致し、検索中でない場合にだけ結果を使う。`#` を省略した入力は `#` 付きと入力どおりの両方で検索する。入力は英数字・ハイフン・アンダースコアに限り、検索式に引用符などを渡さない。照会するのは注文ID・注文番号・`test`、追加項目（#42）、注文メモ・タグ（#59）、明細の数量・`isGiftCard`・バリエーションのID・表示名・現在の価格と、ストアの通貨に限る。元注文の顧客、住所、割引、送料、取引は照会しない。明細は `lineItems(first: 100)` で読み、続きがある注文は複製不可とする。[注文の検索条件](https://shopify.dev/docs/api/admin-graphql/2026-07/queries/orders)・[注文作成の明細](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/OrderCreateLineItemInput)

追加項目と配送の指定（#42）では、複製元の照会に `customAttributes { key value }` を加える。生成Actionは再取得した注文の追加項目を `generation_job.customAttributes`（JSON）に保存し、ワーカーが全件の `orderCreate` の `customAttributes`（`OrderCreateCustomAttributeInput`）に渡す。値が `null` の項目は空文字とする。`app/uninstalled` Webhookは、アンインストール時刻以前にキューに入った実行の追加項目を消去して `customAttributesErased` を立てる。消去した実行は再開を受け付けず、ワーカーも作成せずに停止する。[注文入力](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/OrderCreateOrderInput)・[追加項目の入力](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/OrderCreateCustomAttributeInput)

入力項目の拡張（#59）で、追加項目は複製元の再取得値ではなく、ユーザーが確認した最終の一覧を使う。検証は画面とサーバーで共通の `app/order-inputs.ts`（Valibot）に置き、入力部品は `app/components/order-inputs.tsx` で通常の注文生成と複製に共用する。画面は追加項目をJSON、注文メモを文字列で生成Actionに送る。Actionは項目名の前後の空白を除き、空欄・重複・件数（50件）・文字数（項目名255文字、値5000文字）を検証して `generation_job.customAttributes` に、注文メモ（`Order.note` の上限5000文字）を `generation_job.note` に保存する。空の一覧と空白のみの注文メモは保存せず、`orderCreate` にも渡さない。追加項目の件数・文字数の上限はShopifyの資料に記載がないため、ジョブの保存量を抑えるアプリ側の上限とし、Shopifyが拒否した場合は作成失敗として表示する。

タグは、複製元の照会結果から管理用タグ（`testdata-jp`、`testdata-jp-` または `tdjp-` で始まるもの。大文字・小文字は区別しない）を除いて画面に返す。管理用タグを引き継ぐと、別の実行の注文タグを持つ注文ができ、`findTestOrder` の照合（該当1件のみを採用）や削除対象の判定を誤るためである。タグの引き継ぎを選んだ場合、画面は確認ダイアログに表示したタグを送り、Actionは複製元を再取得して得たタグと一致する場合だけ `generation_job.tags`（JSON）に保存する。一致しない場合は409で拒否する。ワーカーは `testdata-jp`・注文ごとの管理用タグ・引き継いだタグを重複を除いて `tags` に渡す。タグの件数・文字数の上限もShopifyの資料に記載がなく、元注文のタグをそのまま使うため、アプリ側では検証しない。

`app/uninstalled` Webhookは、追加項目・注文メモ・タグのいずれかを持つ実行について、3項目を消去して `customAttributesErased` を立てる。列名は #42 のまま、3項目の消去を表す。マイグレーションは `0013_job_note_tags`。[注文の項目](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/Order)

メタフィールドの引き継ぎ（#61）は、複製元の注文の `metafields(first: 250)` の `namespace`・`key`・`type`・`value` と `pageInfo.hasNextPage` を照会し、`orderCreate` の `OrderCreateOrderInput.metafields`（`MetafieldInput`）に `namespace`・`key`・`type`・`value` を渡す。どちらも既存の `write_orders` の範囲で、スコープは追加しない。定義がない値を書き込むには `type` が必要なため、複製元の `type` を保存する。照会コストの確認結果（後述）から、メタフィールドは明細と同じく複製元の照会（`DuplicateSource`）に含める。[注文の項目](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/Order)・[メタフィールドの入力](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/MetafieldInput)

定義の `access.admin` が `MERCHANT_READ`・`MERCHANT_READ_WRITE`・`PRIVATE` の他アプリのメタフィールドは照会結果に含まれず、`PUBLIC_READ` は読めても書き込めない。他アプリ専用の名前空間は `app--<アプリID>--...` の解決済みの形で返るため、`app--` で始まる名前空間は理由 `other_app` で除外する。このアプリ自身の名前空間も同じ形になるが、注文に書き込んでいないため影響はない。顧客・会社・注文への参照型とそれぞれの `list.` 型は理由 `reference` で除外する。続きがある（250件を超える）場合は全件を理由 `too_many` で引き継ぎ不可とする。`shopify--` の名前空間と標準定義は、構造をShopifyが管理するが値はアプリから書き込めるため、引き継ぐ。[メタフィールドの所有](https://shopify.dev/docs/apps/build/metafields)・[管理画面のアクセス権](https://shopify.dev/docs/api/admin-graphql/2026-07/enums/MetafieldAdminAccess)・[データ型](https://shopify.dev/docs/apps/build/metafields/list-of-data-types)

値の上限は多くの型で65,536文字、`json` が128KB、`url` が2KB、全体で2MBである。250件すべてが上限に近い値の場合はジョブが大きくなり得るが、複製元の値をそのまま使うため、アプリ側の上限は設けない。引き継ぎを選んだ場合、画面は確認ダイアログに表示したメタフィールドを送り、Actionは複製元を再取得して照合したうえで `generation_job.metafields`（JSON）に保存する（照合の方法は #65 で変更した。後述）。ワーカーは保存した値を全件の注文に渡す。定義が後から作成・変更された場合、定義に合わない既存の値が残り得る。このような値はShopifyが拒否し、作成失敗として記録する。アンインストール時は追加項目・注文メモ・タグと同様に消去し、`customAttributesErased` を立てる。[メタフィールドの上限](https://shopify.dev/docs/apps/build/metafields/metafield-limits)

実装では、除外の判定（`inheritableMetafields`）と確認画面の値の省略（`previewMetafieldValue`、改行をまとめて100文字まで）を `app/order-inputs.ts` に置く。複製元の照会結果は、引き継げるメタフィールド（値を含む）、引き継がないメタフィールド（名前空間・キー・理由だけ）、250件超過の有無を画面に返す。画面は引き継ぐメタフィールドをJSONで生成Actionに送る（`inheritMetafields`・`metafields`）。実行結果には、保存したメタフィールドの `名前空間.キー` だけを返し、値は返さない。メタフィールドは最大250件のため、Shopifyの拒否から記録する入力項目のインデックスを3桁まで許可した。マイグレーションは `0014_job_metafields`。

メタフィールドの値の編集と除外（#65）では、型ごとの扱いと検証（`editableMetafieldTypes`、`metafieldValueProblem`）と、送信された一覧の照合（`confirmMetafields`）を `app/order-inputs.ts` に置き、画面とActionで共有する。値の形式は[データ型の一覧](https://shopify.dev/docs/apps/build/metafields/list-of-data-types)で確認した。Admin GraphQLでは値は型によらず文字列で渡す。`date` は `2022-02-02`、`date_time` はタイムゾーンなしのISO 8601（例 `2024-01-01T12:30:00`、既定はGMT）、`boolean` は `true` / `false`、`list.` 型はJSONの配列で、`list.number_integer` などの要素は文字列で表される。`boolean`、`json`、`multi_line_text_field`、`rich_text_field`、`money` などには `list.` 型がない。値の上限は[メタフィールドの上限](https://shopify.dev/docs/apps/build/metafields/metafield-limits)に合わせ、`json` は128KB（UTF-8のバイト数）、それ以外は65,536文字とした。

- 画面は複製元の引き継げるメタフィールドと同じ順の行（値と除外の有無）を持ち、複製元を切り替えたとき、または引き継ぎをONにし直したときに複製元の値で初期化する。読み取り専用の型は値を表示するだけで、入力欄を出さない。編集できる型の入力欄は、複数行テキスト・`json`・`list.` 型が複数行、`boolean` が選択、その他が1行のテキスト（形式を説明に表示）とする。値が複製元と同じなら検証しない（Shopifyが返した値をそのまま使うため）。単一行テキストの改行（LF・CR・CRLF）は、Actionへの直接送信でも通らないよう共有の検証関数で拒否する（PR #71 のレビューで追加）。
- 生成Actionには、除外したものを除いた最終の一覧（名前空間・キー・型・値）を送る。`confirmMetafields` は、複製元を再取得して得た引き継ぎ対象と照合し、名前空間とキーの組の重複と、型・値の不正を `invalid`（400）、対象にない名前空間・キー、型の不一致、読み取り専用の型の値の不一致を `changed`（409、検索し直すよう案内）とする。複製元から値が変わった編集できる型は、編集したものとして検証する。複製元の値が検索後に変わっても、画面で確定した値を使う。
- 照合後の一覧をそのままジョブに保存するため、ワーカー・再開・アンインストール時の消去は #61 から変更しない。実行結果には引き継いだメタフィールドの `名前空間.キー` だけを表示する。

2026年12月10日に、開発サーバーでユーザーが #1033 を複製元にし、メタフィールドの引き継ぎをONにした。引き継げる4件が型に応じた入力欄で表示され、参照型と他アプリ専用の2件は理由付きで引き継がない一覧に表示された。`tdjp_json` を `{` にすると「有効なJSONを入力してください。」、`tdjp_undefined` を空欄にすると空欄のエラーが表示され、確認に進めなかった。どちらも「複製元の値に戻す」で戻した。`tdjp_undefined` を `編集後の値`、`tdjp_json` を `{"flag":false}` に編集し、`tdjp_defined` の「引き継がない」を選んだ。確認ダイアログでは、編集した2件に「編集済み」、`tdjp_defined` が除外を選んだメタフィールドとして表示された。1件を生成した注文（#1053）を `shopify app execute`（Admin GraphQL `2026-07`）で照会し、メタフィールドが `tdjp_undefined`（`編集後の値`）、`tdjp_invalid`（`12345`、定義に結び付く）、`tdjp_json`（`{"flag":false}`）の3件だけで、`tdjp_defined`・参照型・他アプリ専用の値が付いていないことを確認した。明細は複製元と同じで、タグは管理用タグの2件だけだった。複製元 #1033 のメタフィールドと明細は変わっていなかった。

2026年12月9日に、ユーザーの指示で開発ストアのテスト注文 #1033（ユーザー個人のアカウントで試験的に注文したもの）に、`shopify app execute`（Admin GraphQL `2026-07`）で検証用のメタフィールドを設定した。`custom` 名前空間の定義なしの値（`tdjp_undefined`、`tdjp_json`、顧客参照の `tdjp_customer`）、このアプリの `$app` の値（`tdjp_own`）、定義ありの値（`tdjp_defined`）と、定義（最大5文字）に違反する値（`tdjp_invalid`）である。`tdjp_invalid` は値を設定した後に定義を作成した。定義は `custom.tdjp_defined` と `custom.tdjp_invalid` の2件。

- 照会では6件が返った。`$app` の値は `app--453004099585` として返り、`app--` で始まる名前空間で判定できる。定義なしの値も `type` 付きで返った。
- 定義の作成後も `tdjp_invalid` は定義に結び付かず（`definition: null`）、定義の `validationStatus` は `SOME_INVALID` だった。
- `metafieldsSet` で `tdjp_invalid` に同じ値を書くと、`type` を指定した場合は受け付けられ、`type` を省略した場合は `INVALID_VALUE`（`Value has a maximum length of 5.`）で拒否された。`orderCreate` で新しい注文に書いた場合の挙動は、実装後に確認する。
- 照会コストは、注文1件（明細100件・メタフィールド250件）で要求58、注文番号の検索（5件）で要求108だった。上限（2000）より十分小さいため、検索の照会に含める。
- 他アプリのメタフィールドの照会結果は、開発ストアに注文メタフィールドを書く他のアプリがないため未確認である。

同日に、開発サーバーでユーザーが #1033 を複製元にし、メタフィールドの引き継ぎをONにした。画面では引き継げる4件（`tdjp_undefined`、`tdjp_invalid`、`tdjp_json`、`tdjp_defined`）と、理由付きで引き継がない2件（`tdjp_customer` は参照、`app--453004099585.tdjp_own` は他アプリ専用）が表示された。確認ダイアログには4件の名前空間・キー・型・値が表示された。1件を生成すると、`orderCreate` は定義に違反する `tdjp_invalid` を理由に注文全体を拒否し、実行結果に作成失敗1件（`INVALID`、項目 `order`、`Order Metafields value has a maximum length of 5.`）が表示された。`orderCreate` では、`type` を指定しても定義の検証が行われ、違反した値が1件でもあれば注文は作成されない。

続いて、ユーザーの承認を得て #1033 の `tdjp_invalid` を定義に合う `12345` に書き換え（定義の `validationStatus` は `ALL_VALID`）、ユーザーが検索し直して1件を生成した（#1038）。照会で、#1038 のメタフィールドが引き継いだ4件だけで、名前空間・キー・型・値が複製元と一致することを確認した。定義のある2件（`tdjp_defined`、`tdjp_invalid`）は定義に結び付き、`tdjp_customer` と `app--453004099585.tdjp_own` は付かなかった。タグは管理用タグの2件だけで、明細は複製元と同じだった。検証用のメタフィールドと定義は #1033 に残している。

2026年12月9日に、開発サーバーでユーザーが通常の注文生成で追加項目1件と改行付きの注文メモを入力し、注文1件（#1036）を生成した。`shopify app execute`（Admin GraphQL `2026-07`）で照会し、`customAttributes` と `note`（末尾の改行を含む）が入力どおりで、タグが管理用タグの2件であることを確認した。続いてユーザーが #1036 に通常のタグ「テストタグ1209」を付け、複製元にした。画面では管理用タグ2件が引き継がないタグとして理由付きで表示され、引き継げるタグは「テストタグ1209」だけだった。タグの引き継ぎをONにし、追加項目の値と注文メモを編集して生成した注文（#1037）を照会した。タグは新しい注文の管理用タグ・`testdata-jp`・`テストタグ1209` で、複製元の注文タグは付かなかった。追加項目と注文メモは編集後の値で、明細は複製元と同じだった。確認ダイアログで注文メモの改行が表示されなかったため、行ごとに表示するよう修正した。

PRレビューを受け、複製元を切り替えたときと、通常の注文生成から複製を選び直したときに、引き継ぎの選択を初期状態に戻すようにした（`initialDuplicateInputs`）。開発ストアで、注文Aでタグの引き継ぎをONにした後に注文Bを検索し、タグがOFFに戻り、追加項目と注文メモが注文Bの値になることをユーザーが確認した。

通常の注文生成の配送方法は、読み取り専用のLoader（`/app/orders/shipping`）で `deliveryProfiles(merchantOwnedOnly: true)` を照会して候補を返す。照会コストを抑えるため、プロファイル5件・ゾーン10件・配送方法10件までを読む。日本または「その他の地域」を含むゾーンの、有効で `DeliveryRateDefinition`（固定料金）を持ち、ストアの通貨と一致する配送方法に限る。運送会社の計算料金は料金が決まらないため除く。名前と料金が同じものは1件にまとめる。生成Actionは配送方法のIDだけを受け取り、配送設定を再取得して一致したものの名前・料金・通貨を `generation_job.shippingLine` に保存する。ワーカーは `shippingLines` の `title` と `priceSet.shopMoney` に渡す。配送プロファイルの照会に必要な権限はAPI資料で確認できなかった。`read_shipping` なしの開発ストアでは照会が拒否され、画面に権限の案内が表示されたため、アプリ設定のスコープに `read_shipping` を追加した。権限がない場合は画面に権限の案内を表示する。市場別の配送設定を使うストアでは、チェックアウトがアプリ管理外の料金を使うため、表示する料金と異なり得る。[配送プロファイルの照会](https://shopify.dev/docs/api/admin-graphql/2026-07/queries/deliveryProfiles)・[配送明細の入力](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/OrderCreateShippingLineInput)

配送先は `generation_job.shippingAddress`（`customer` または `generated`）に保存する。`customer` では、ワーカーが注文ごとに割り当てたテスト顧客の氏名と `defaultAddress` を実行時に照会して `shippingAddress`（`MailingAddressInput`）に渡し、住所がなければ `customer_address` で停止する。`generated` では、郵便番号と市区町村・町域が対応する10地域から注文ごとに1つを選び、Faker.jsの架空の氏名と「（テスト用・配送不可）」付きの住所行を渡す。都道府県は `provinceCode`（例: `JP-13`）で指定する。Shopifyの資料では、顧客を指定した注文の配送先は顧客の既定住所として設定され得る。`generated` では顧客ごとに最初の注文の前に `defaultAddress.id` を照会し、顧客IDと組で `generation_job.restoreAddress` の配列に追加する（#56）。#56以前の実行は1件のオブジェクトを保存しているため、読み込み時に配列として扱う。再開時も保存した値を使い、生成した住所を元の住所と取り違えない。ワーカーは実行の終了時に `customerUpdateDefaultAddress` で、保存したすべての顧客の住所を既定に戻す。1人の失敗で残りの顧客を戻す処理は止めない。完了・停止・スロットリングのほか、例外で終了する場合も、認証・権限の失敗でなく、ジョブが実行中であれば戻す処理を試みる。アンインストールなどでジョブが停止済みの場合と、認証失効・権限不足の場合は戻さない。注文ごとに戻しても次の注文で書き換わるため、戻すのは最後の1回とする。`restoreAddress` の `restored` は、注文の作成前に `false`、戻せた時点で `true` にする。戻す処理の失敗・例外はジョブの終了処理を妨げない。ほかの原因がない終了で戻せなかった場合は `address_restore` で終える。例外による終了では元の原因（`processing`）をジョブのエラーに残し、`restored: false` によって実行結果に既定住所を戻せていない旨を表示する。いずれの場合も、再開すると未作成の注文がなくても戻す処理を再試行する。元々既定の住所がない顧客は戻さない。生成した住所は顧客の住所録に残る。[既定住所の変更](https://shopify.dev/docs/api/admin-graphql/2026-07/mutations/customerUpdateDefaultAddress)

2026年12月9日に、開発サーバーでユーザーが配送先「テスト顧客の住所」と配送方法「標準配送」（500円）を指定して注文1件を生成した。`shopify app execute`（Admin GraphQL `2026-07`）で照会し、テスト注文の配送先が顧客の氏名と既定住所に一致すること、`shippingLines` の名前と金額が配送設定と一致すること、顧客の既定住所が変わっていないことを確認した。照会の `provinceCode` は `JP-13` 形式だった。

同日に配送先「注文ごとに架空の住所を生成」で注文1件を生成し、配送先が生成した架空の氏名・住所（`JP-40`、`810-0001`、福岡市中央区 天神）になることを確認した。このとき、テスト顧客の既定住所が生成した住所に変わり、住所録に1件追加された（元の住所は残った）。この結果から、実行後に既定住所を元に戻す処理を追加した。「テスト顧客の住所」の注文では、顧客の住所録は1件のままだった。追加後に開発サーバーを再起動してマイグレーション `0012` を適用し、同じ顧客で架空住所の注文1件を生成した。配送先は生成した住所（`JP-13`、`100-0005`、千代田区 丸の内）になり、ジョブは `completed` で終了した。顧客の既定住所は保存した元の住所に戻り、住所録には生成した住所が1件追加された。

追加項目の引き継ぎは、テーマのカートページに「カスタムLiquid」で配送希望日の入力欄を置き、ストアから注文した `配送希望日` 付きの注文を複製元にして確認した。入力欄はカート更新API（`/cart/update.js`）でカート属性を保存する方式とした。`form="cart"` でカートのフォームに関連付ける方式では、注文に属性が保存されなかった。複製した注文1件の `customAttributes` が複製元と同じ項目名・値になり、配送先と配送方法は設定されないことを照会で確認した。[住所の入力](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/MailingAddressInput)

生成Actionはクライアントから複製元の注文IDだけを受け取り、認証済みストアで注文を再取得して明細を組み立てる。複製するバリエーションIDと数量を `generation_job.lineItems`（JSON）に保存し、再開時も同じ明細を使う。複製元の注文ID・注文番号・価格は保存しない。ワーカーは `lineItems` があればそれを、なければ（#77以前の新規作成の実行）従来どおり先頭のバリエーション1点を数量1で使う。`orderCreate` の明細には `variantId`・`quantity` と、#82以降の実行では `requiresShipping` を渡し、`priceSet` を省略してバリエーションの価格を使う（[配送の要否](#配送の要否82)）。バリエーションが実行までに削除された場合は、Shopifyの拒否として作成失敗に記録する。生成履歴の生成条件には複製した実行を区別して表示する。

Shopifyが注文作成を拒否した場合は、取得できたエラーコードと既知の入力項目名を実行結果に表示する。MVPでは実行直後にShopifyの理由も対象ストアの認証済み画面に表示する。理由の本文はプロセスのメモリに最大10分保持し、DBやログには残さない。

注文生成では、入力欄を表示したまま、同じページの実行ID付きのURLで進捗と結果を表示する。

### テスト用に登録した既存顧客（#79）

- **登録テーブル**: `test_customer`（マイグレーション `0019_test_customers`）にストア・顧客GID・登録日時だけを保存する。氏名・メールアドレス・住所・検索語は保存せず、Shopifyのタグ・メタフィールドも書き換えない。`generated_customer` には追加しないため、生成履歴の削除対象・自動選択の候補にならない。
- **検索**: 読み取り専用のAction（`/app/test-customers/search`、POST）で、認証済みストアの `customers` を照会する。入力はNFKC正規化・小文字化し、空白で区切った最大5語の先頭の `-`・`'`・`"` を除き、`\ : ( ) " ' *` をバックスラッシュでエスケープしてから、各語に `*` を付けた前方一致の検索式にする。小文字化により `AND`・`OR`・`NOT` は接続詞として解釈されない。検索語がある場合は `sortKey: RELEVANCE`、空欄の場合は `CREATED_AT` の新しい順で21件読み、20人を表示する。照会項目は `id`・`firstName`・`lastName`・`displayName`・`defaultEmailAddress.emailAddress` で、既存の `write_customers`（`read_customers` を含む）の範囲で読める。保護対象顧客データの氏名・メールの設定は顧客生成と同じものを使う。応答では、`generated_customer` に記録がある顧客を「アプリ生成」、`test_customer` にある顧客を「登録済み」、それ以外を「未登録」とする。Shopifyの検索は語単位・前方一致で、日本語の氏名の分割のされ方は資料に記載がないため、開発ストアで確認する。[customers](https://shopify.dev/docs/api/admin-graphql/2026-07/queries/customers)・[検索構文](https://shopify.dev/docs/api/usage/search-syntax)
- **登録・解除**: 「テスト顧客の登録」ページ（`/app/test-customers`）のActionで行い、他の書き込みと同じく開発ストアに限る。登録は確認ダイアログからの `confirmed=true` を必須とし、GIDの形式、アプリ生成の顧客でないこと、認証済みストアの `customer(id:)` で存在することを確認してから `INSERT ... ON CONFLICT DO NOTHING` で保存する。他のストアのIDは認証済みストアで見つからないため登録されない。解除は登録行だけを削除し、Shopifyには書き込まない。Loaderは登録済みの顧客の氏名・メールアドレスを表示のたびに `nodes` で読み、取得できない顧客はIDで表示する。
- **注文生成での指定**: 顧客検索（`/app/orders/customers`）は、登録した既存顧客のIDを先に、生成済み顧客のIDを後に並べて従来の `nodes` 照会と部分一致で検索し、登録した既存顧客には「【登録顧客】」を付け、`registered` を返す。生成Actionは、指定された顧客IDが利用可能な生成済み顧客か、そのストアに登録された既存顧客であることを確認する。ワーカーは実行・再開時の割り当てで同じ条件を確認し、さらに各注文の作成直前にも確認する。登録が解除されていれば、作成済みの注文を残して `selected_customer` で停止し、別の顧客に置き換えない。Shopifyで削除された顧客は、実行・再開時の割り当てで従来どおり `nodes` の照会で見つからず、`selected_customer` で停止する（PR #81 のレビューで自動テストを追加）。実行中の注文の合間に削除された場合は、各注文の作成前にShopifyへの存在確認を行わないため、その注文は `orderCreate` に送られる。2026年12月13日に開発ストアで、登録顧客を指定した3件の生成中に管理画面から顧客を削除した。3件とも作成され、実行は完了した。現在、3件の注文の顧客は `null` になっている。削除と各注文の作成の前後関係は確認していないため、削除済みの顧客を指定した `orderCreate` をShopifyが拒否するか、顧客なしで作成するかは分かっていない。テスト用の顧客・注文での稀なケースのため、ユーザーの判断でこれ以上調べず、各注文の作成前にShopifyで顧客の存在を確認する処理も追加しない（PR #81 のレビュー対応）。自動選択（#56）は `generated_customer` の記録だけを候補にする。ジョブには顧客の区分を保存しないため、既存のジョブはそのまま再開できる。
- **既定の住所の復元**: 配送先と復元処理は生成顧客と共通とする。最初の注文の前に既定の住所がなかった顧客は `restoreAddress` に `addressId: null` で記録され、戻す対象がないため実行は完了する。`describeRunJob` は、この記録の顧客について作成済み（`completed`）または結果不明（`creating`）の注文がある場合に `addressNotRestorable` を返し、実行結果の警告と、実行結果・生成履歴の詳細の「既定の住所」欄に、生成した住所が既定の住所のまま残ることを表示する。記録は最初の注文の前に保存するため、注文を送る前の停止や、Shopifyが作成を拒否した注文だけでは警告しない。結果不明の注文は作成された可能性があるため警告する。顧客ごとの記録がない #56 以前の注文は、実行のすべての顧客の注文とみなす（PR #81 のレビュー）。Admin APIには既定の住所を未設定に戻す操作がないため、追加した住所の削除などは行わない。2026年12月13日の開発ストアでの確認では、氏名が未設定の既存顧客に架空住所の注文を作成すると、Shopifyが配送先の架空の氏名を顧客の `firstName`・`lastName` に設定した。氏名がある顧客では、架空の氏名の注文を2件作成した後も氏名は変わらず、既定の住所も元に戻った。この動作はShopifyの資料に記載が見つからないため、観察結果として扱う。顧客本体の氏名を架空住所に使う変更は行わず、配送先の説明と確認ダイアログに明記する。

### 商品バリエーションと数量の指定（#77）

- **検索**: 読み取り専用のAction（`/app/orders/products`、POST）で、認証済みストアの `productVariants` を `sortKey: ID`・新しい順に25件ずつ照会する。検索語はShopifyの検索構文の演算子にならないよう二重引用符で囲み、`("語" OR sku:"語")` とする。常に `gift_card:false` を付け、応答の `product.isGiftCard` でも除外する。照会する項目は `id`・`title`・`sku`・`price`・`inventoryItem.tracked`・`product { id title isGiftCard hasOnlyDefaultVariant }` で、`hasOnlyDefaultVariant` の商品はバリエーション名を表示しない。`InventoryItem` は `read_products` で読めるため、スコープは追加しない。[productVariants](https://shopify.dev/docs/api/admin-graphql/2026-07/queries/productVariants)・[InventoryItem](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/InventoryItem)
- **テスト商品の判定**: `generated_product` の同じストアの記録のうち、商品IDがあり削除済み（`deleted`・`absent`）でない商品をテスト商品とする。タグは使わない。「テスト商品」の絞り込みでは、新しい順に最大250件の商品IDを `product_ids:` に指定する。それより古いテスト商品は「すべての商品」で検索すると区別付きで表示される。記録がないストアではShopifyを照会しない。
- **ページング**: 「通常商品」「テスト商品」ではページ内に該当が少ない場合があるため、1回の操作で最大4ページ（100件）を、該当が25件に達するまで読む。次のページがあればカーソルを返し、ダイアログの「さらに表示」で続きを追加する。画面は検索結果に、取得した検索語・商品区分を保持する。「さらに表示」は保持した検索条件とカーソルで送り、入力中の検索語とは組み合わせない。表示中の結果と入力中の条件が異なる間（デバウンス中など）と検索中は無効にする。応答は、同じ検索条件の続きのときだけ一覧に追加し、それ以外は置き換える（`receiveProductResults`・`nextPageCursor`、PR #78 のレビュー）。
- **画面**: 検索は商品追加ダイアログ（`s-modal`）で行う。検索語は400msのデバウンス後に、商品区分は切り替え時に、同じ `useFetcher` で送る。React Routerのfetcherは新しい送信で前の送信を中断し、その応答を反映しないため、古い応答が新しい結果を上書きしない。ダイアログでの選択はバリエーションIDをキーにクライアントの状態だけで保持し、「追加する」で明細に加える。サーバーへの送信内容（確認した明細）は変わらない。
- **明細の上限**: Shopifyの資料には `orderCreate` の明細数・数量の上限の記載がない（開発ストアでの作成は1分あたり5件まで）。ユーザーと合意し、明細50行・数量1〜999とした。画面とサーバーで共通の `app/order-products.ts` で検証する。
- **生成Action**: クライアントから確認した明細（バリエーションID・数量・単価・確認時の通貨・テスト商品の区別）を受け取る。通貨が混在する明細は400で拒否する。`nodes` で認証済みストアのバリエーションを再取得し、存在しない・ギフトカードは「利用不可」、単価（数値として比較）・通貨（再取得時のストアの通貨）・テスト商品の区別の不一致は409で拒否し、別の商品に置き換えない。確認からジョブ登録までに通貨が変わった場合も、同じ数値の単価を別の通貨として通さない（PR #78 のレビュー）。確定した明細を `generation_job.lineItems` に、`lineItemSource` を `selected`、確認時の通貨を `currencyCode` に保存する。複製は `lineItemSource` を `duplicate` とする。#77以前の実行は `lineItemSource` が空で、`lineItems` があれば複製、なければ自動選択として表示・再開する（マイグレーション `0018_order_line_item_source`）。
- **ワーカー**: `selected` の実行では各注文の作成直前に同じ照会でバリエーションを再取得し、存在しなければ `line_item_unavailable`、単価・区別・通貨が保存値と異なれば `line_item_changed` でジョブを停止する。作成済みの注文は残り、未作成の注文は `pending` のまま再開できる。再開しても条件が戻っていなければ同じ理由で停止する。`orderCreate` には `variantId`・`quantity`・`requiresShipping`（#82以降）を渡して価格はバリエーションの現在の価格を使い、`inventoryBehaviour: BYPASS` を維持する。
- **表示**: 確認ダイアログ・実行結果・生成履歴の詳細に、確定した明細と確認時の単価・小計・商品合計（1注文あたり）を表示する。商品名・SKUは個人情報ではないため、アンインストール時の消去対象にしない。

### 配送の要否（#82）

- **背景**: `OrderCreateLineItemInput.requiresShipping` は省略すると `false` になり、バリエーションの設定を引き継がない。#82以前のアプリの注文は明細を常に配送不要として作成していた。[OrderCreateLineItemInput](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/OrderCreateLineItemInput)
- **新規作成**: バリエーションの照会に `inventoryItem.requiresShipping` を加えた。`InventoryItem` は `read_inventory` または `read_products` で読めるため、既存の `write_products`（`read_products` を含む）の範囲で読め、スコープは追加しない。画面は検索結果の設定を確認した明細と一緒に送り、生成Actionは再取得した値と照合して、異なれば価格の変更などと同じく409で拒否する。確定した値を `lineItems` の各明細の `requiresShipping` に保存する。ワーカーは各注文の作成前の再取得で保存値と異なれば `line_item_changed` で停止する。[InventoryItem](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/InventoryItem)
- **複製**: 複製元の照会に `LineItem.requiresShipping` を加え、各明細の値を `lineItems` に保存する。現在のバリエーションの設定では上書きせず、変更を理由に停止しない。[LineItem](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/LineItem)
- **配送先**: 配送が必要な明細が1つでもあれば、生成Actionは配送先の未指定を400で拒否する。判定は画面と共通の `needsShippingAddress`（`app/order-products.ts`）で、サーバーでは再取得した明細を使う。複製でも配送先（テスト顧客の住所・架空の住所）を指定でき、既存の顧客の選び方・既定の住所の復元処理をそのまま使う。複製での配送方法の指定は従来どおり拒否する。
- **互換性**: `lineItems` はJSON列のため、マイグレーションは追加していない。#82以前のジョブの明細には `requiresShipping` がなく、ワーカーは `orderCreate` に渡さず（従来どおり配送不要）、作成前の照合でも比較しない。作成済みの注文は変更しない。
- **外部連携**: 配送が必要な注文は、Shopify Flow・Webhook・外部アプリの出荷処理などの対象になりうる。想定用途として許容し、確認ダイアログで連携先の設定の確認を促す。`test: true`・`inventoryBehaviour: BYPASS`・通知の抑止・開発ストアに限る方針は変えない。

### テスト商品の生成（#44）

要件は[要件定義の商品](requirements.md#商品)を参照。以下は実装前にまとめた設計の記録で、この設計に沿って実装済みである。「試作で確認する」とした事項の結果は節の末尾に記載した。

- **画像生成**: サーバーで `@napi-rs/canvas` を使い、1024×1024pxのPNGをメモリ上で生成する。フォントはNoto Sans JP Bold（固定ウェイト版、SIL Open Font License）を同梱し、ライセンス文も同梱する。文字の大きさは約120px・約80px・約56pxの順に試し、`measureText` で測った描画幅で1文字単位に折り返して5行以内に収まる最大のものを使う。収まらない場合は約56pxで5行目の末尾を「…」で省略する。禁則処理は行わない。WSL1、Docker（`node:26-alpine`）、Fly.ioでの動作を確認する。ネイティブバイナリなどに問題があれば `satori` と `@resvg/resvg-wasm` を代替候補として相談する。[@napi-rs/canvas](https://github.com/Brooooooklyn/canvas)
- **画像の送信**: `stagedUploadsCreate` で送信先を発行し、生成したPNGをサーバーから送信する。返された `resourceUrl` を商品作成時の画像の `originalSource` に指定する。必要な権限と入力は試作で確認する。[stagedUploadsCreate](https://shopify.dev/docs/api/admin-graphql/2026-07/mutations/stagedUploadsCreate)
- **商品作成**: `productSet` を同期モード（`synchronous: true`）で新規作成だけに使う。既存商品の更新には使わない。タイトル、説明文、タグ、`status: ACTIVE`、画像（`files`）、既定のバリエーション1つ（価格、`inventoryItem.tracked: false`）を指定する。販売チャネルへの公開は行わない。既定のバリエーションだけの商品を作るためのオプションの指定方法、価格・画像・在庫設定の反映は試作で確認する。`productSet` には `write_products` が必要。[productSet](https://shopify.dev/docs/api/admin-graphql/2026-07/mutations/productSet)・[ProductSetInput](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/ProductSetInput)・[ProductVariantSetInput](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/ProductVariantSetInput)
- **権限**: アプリ設定のスコープの `read_products` を `write_products` に置き換える（`write_products` は読み取りを含む）。画像だけの削除は行わないため `write_files` は追加しない。変更後は開発ストアでの再承認と、Fly.io版の設定のリリースが必要。
- **ジョブ**: 既存の永続キューと単一ワーカーで処理する。Actionは認証済みストアの商品生成ジョブを登録し、入力（商品名・価格・通貨）をジョブに保存する。ワーカーは実行前に開発ストア判定を行い、作成の送信前に対象行の状態を保存する。商品作成が確認できた時点で商品GIDと所属ストアを保存する。結果が不明な作成は、同じストアで実行ごとの識別タグが完全に一致する商品を照会し、一意に照合できた場合にだけ商品GIDを保存する。照合できない場合は結果不明を保持し、作成を再送しない。
- **画像の処理状態**: `productSet` の同期応答だけで画像の処理完了とはみなさない。商品のメディアの処理状態を数秒間隔で照会し、`READY` で成功、明示的な `FAILED` でエラーとする。商品にメディアがまだ付いていない場合は処理中と同じく確認を続ける。商品自体が見つからない場合は確認を打ち切り、商品IDを保持したまま結果不明として扱う（PR #67のレビュー）。合計60秒程度（試作で調整）で確認を打ち切り、処理失敗とは区別した時間切れとして記録する。確認中もジョブの停止・再開とAPIの制限に関する既存の方針に従う。送信先の発行後のPNGの送信、結果不明の商品の照合、画像の処理状態の照会は、それぞれ直前にジョブが実行中か確認し、停止していれば送らない。失敗・時間切れでも商品GIDを保持し、生成履歴から削除できる。
- **削除**: `productDelete` を使い、同じストアでアプリが記録した商品GIDだけを対象とする。注文で使われていても商品だけを削除し、注文は削除・変更しない。Shopifyの説明では、他の商品から参照されていない商品メディアは商品と一緒に削除される。開発ストアで、`productSet` で登録した画像が削除後に管理画面の「ファイル」に残らないことを確認する。[productDelete](https://shopify.dev/docs/api/admin-graphql/2026-07/mutations/productDelete)・[ProductDeleteOperation](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/ProductDeleteOperation)
- **注文生成での利用**: 販売チャネルに公開していない有効な商品のバリエーションを `orderCreate` の明細に使えるかを開発ストアで確認する。

2026年12月10日に、Shopify AI Toolkitで `stagedUploadsCreate`・`productSet`・`productDelete`・商品メディアと識別タグの照会をAdmin GraphQL `2026-07` のスキーマに照らして検証した。開発ストアのプレビューのスコープを `write_customers,write_products,write_orders,read_shipping` に変更し、ユーザーがアプリを開いた後に `currentAppInstallation.accessScopes` で `write_products` の付与を確認した。続いて `shopify app execute` で次を確認した。

- `stagedUploadsCreate`（`resource: IMAGE`、`httpMethod: POST`、`fileSize` 指定）は `write_products` だけで使え、試作で生成したPNG（19KB）を送信先にPOSTするとHTTP 201が返った。
- `productSet`（同期モード）で、オプション `Title` と値 `Default Title` を指定した既定のバリエーション1つの商品を作成できた。`status: ACTIVE`、`publishedAt` と `onlineStoreUrl` は `null`、`hasOnlyDefaultVariant: true`、価格1000、SKUなし、`tracked: false`、`requiresShipping: true`、タグと説明文は指定どおりだった。画像は1024×1024、代替テキストは商品名で、作成から約30秒後の照会では `READY` だった。処理に要した正確な時間は未計測。
- 販売チャネルに公開していない商品のバリエーションと生成済み顧客で、`orderCreate` のテスト注文（#1048、JPY 1,000）を作成できた。
- 注文が残る状態で `productDelete`（同期モード）により商品を削除すると、注文と明細の商品名・数量は残り、明細の `variant`・`product` は `null` になった。商品の画像（`MediaImage`）の照会も `null` になり、ユーザーが管理画面の「ファイル」に画像が残っていないことを確認した。テスト注文は `orderDelete` で削除し、削除後の照会が `null` であることを確認した。
- `productSet` の応答で `read_publications` が必要な `resourcePublicationsCount` を選択すると、応答はアクセス拒否のエラーになったが、商品は作成されていた。エラーの確認のため同じ操作を再実行したため商品が2件作成され、2件とも削除した。実装では、応答にエラーがある書き込みを結果不明として扱い、作成を再送せずに識別タグで照合する。権限のない項目を照会しない。

### 生成履歴

生成履歴は認証済みセッションのストア単位で、顧客・注文・商品の実行を最新の受付日時順に表示する。再開や照合時はジョブの最新の受付日時を使い、ジョブ導入前の顧客生成は最初の作成記録の日時を使う。表示時刻は日本時間とする。件数は各生成画面と同じ集計を使う。一覧は20件ずつのページに分け、`page` パラメーターで指定する。DBではジョブとジョブ導入前の顧客生成を `UNION ALL` で合わせ、受付日時と実行IDの降順で並べて表示するページの分だけを取得し、集計もそのページの実行に限る。範囲外のページ番号は最寄りのページ、整数でない値はページ1として表示する。表示中のページに実行待ちまたは処理中の記録がある間は、画面を約1.5秒ごとに更新する。ページ外の実行中ジョブは、自動更新の判定に含めない（#50）。一覧は1実行1行で、実行日時・種別・件数と条件・生成結果・削除状態を表示する。生成結果と削除状態は別の列とする。一覧のローダーはDBの記録と集計だけを返し、Shopifyを照会しない（#74）。

各行の「確認」から、一覧を離れずに詳細ダイアログを開く。ダイアログは読み取り専用のリソースルート `/app/history/details`（`runId`・`kind`・`labels`）を使い、認証済みストアの実行に限って、エラー概要（アプリで定義した日本語の文言）、確定した生成条件、対象ごとの生成状態・削除状態、削除計画の件数・確認用ハッシュ・対象の位置を返す。個別削除の確認を開くと、画面はこの3つと対象の表示内容を1つのスナップショットとして固定する。表示名の照会は `labels=1` の場合だけ行い、ダイアログを開いたときと、表示中の実行が処理を終えたときに1回ずつ送る。実行待ち・処理中の間は `labels=0` で約1.5秒ごとに状態だけを取得し、取得済みの表示名は画面のメモリ上で引き継ぐ。表示名はDBに保存しない。ダイアログの開閉では一覧のページと選択を変えない。

削除は生成実行単位で確認する。対象ストア・種別・記録済みID・件数を表示し、POST時に認証済みストアの対象を再取得して確認画面の対象と一致する場合に限り処理する。関連する注文の実行を先に削除し、顧客はShopifyの `canDelete` が `true` の場合だけ削除する。注文は `test` が `true` の場合だけ削除する。商品の削除は注文の実行に依存させず、商品の実行単位で行う（#44）。Shopifyが削除を拒否した項目や確認できない項目は履歴から確認できる。[顧客の削除可否](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/Customer#field-Customer.fields.canDelete)・[顧客削除](https://shopify.dev/docs/api/admin-graphql/2026-07/mutations/customerDelete)

生成履歴一覧では、表示中のページの実行を選んでまとめて削除できる（#46）。選べるのは、実行待ち・処理中でなく、削除済みでない記録済みの対象がある実行に限る。ページを移動すると選択を解除し、ページをまたぐ選択は扱わない。ローダーが実行ごとに削除計画の対象件数と確認用ハッシュを返す。確認用ハッシュは、ストア・実行ID・種別と、未削除の対象ごとの位置・ID・削除状態から作る（実行単位の削除画面と共通）。確認ダイアログは、開いた時点の選択から種別・実行ID・件数・確認用ハッシュを固定し、表示とPOSTの両方にこの値を使う。ダイアログを開いた後に一覧が再読み込みされても、確認した内容は変わらない。ダイアログでは対象ストアと、顧客・注文・商品ごとの対象件数を表示する。件数は削除の成功を保証せず、Shopifyの削除条件で削除できない対象がある旨を表示する。顧客を含む場合は、注文が残っている顧客は削除できないこと、注文の実行も選ぶと注文を先に削除することを表示する。POSTでは `種別:実行ID:確認用ハッシュ` を1〜20件受け取り、すべての実行で認証済みストアの削除計画を再計算して一致する場合に限り処理する。1件でも一致しない、または実行IDが重複する場合は、Shopifyを照会せずに全体を拒否し、選び直しを求める。選択外の実行の対象は加えない。処理は注文→顧客→商品の順に実行単位で行い、各実行の対象は、その実行の削除の直前に照会する。これにより、同じ削除で注文を削除した顧客は、削除後の `canDelete` で判定する。個々の対象の拒否や結果不明は記録して後続の対象を続け、再認証が必要な失敗では処理を止める。結果は一覧の「削除状態」欄に反映し、対象ごとの部分失敗の理由は詳細ダイアログで確認する。

個別削除は詳細ダイアログから進む（#74）。ダイアログを重ねず、同じダイアログ内で詳細→削除確認→結果（詳細の再表示）に切り替える。確認に進んだ時点の件数と確認用ハッシュを固定し、一括削除と同じActionに1件の対象として送る。サーバー側の再計算・拒否・削除順序は一括削除と共通である。従来の実行単位の削除画面（`/app/history/cleanup`）は当面残すが、一覧からのリンクは設けない。

単一プロセスでストアごとの削除を直列化する。生成ジョブが実行中のストアでは削除を待ち、削除中のストアの生成ジョブはキューに置く。各対象の削除結果は元の生成結果と別の列に保存する。削除を送信する前に結果不明を記録し、再試行前にShopifyを再照会する。権限付きの照会がエラーなく対象の不在を返した場合に削除済みとして扱う。注文は通常の注文スコープで参照できる60日以内と作成試行時刻から確認できる場合に限る。削除済み・結果不明の顧客は注文生成や住所登録の候補から外す。[注文スコープの範囲](https://shopify.dev/docs/api/usage/access-scopes#orders-permissions)

画面の対象表示は、認証済みストアの記録済みGIDを注文と顧客に分けて `nodes` で照会し、`Order.name`、`Customer.displayName`・`defaultEmailAddress` を取得する（100件ずつ、タイムアウト5秒、再試行なし）。取得結果は保存・ログ出力しない。照会の失敗、アクセス拒否、`null` の応答はID表示とし、再認証が必要な失敗はShopify SDKの処理に渡す。ジョブの実行中は画面の自動更新があるため照会しない。生成履歴の一覧では照会せず、詳細ダイアログで1実行分だけを照会する（#74）。通常の注文スコープで参照できない60日より前の注文はID表示となる。

注文ジョブは既存の永続キューと単一ワーカーを使う。注文ごとに `generated_order` へストア・実行ID・連番・状態を保存する。最後の作成試行時刻を同じストア内の別ジョブや再起動後も参照し、15秒以上空けて送信する。注文には共通タグ `testdata-jp` と、ハイフンを除いた実行UUIDと連番を含む39文字の識別タグを付ける。Shopifyの注文タグ上限は55文字。結果が不明な書き込みはテスト注文フラグと完全一致する識別タグを確認し、一意に照合できた場合にだけ注文IDを保存する。[Shopifyの注文タグ仕様](https://help.shopify.com/en/manual/shopify-admin/productivity-tools/using-tags)

注文入力の `sourceName` は指定しない。開発ストアでの確認では、Shopify管理画面の注文のチャネルは「TestData JP」と表示された。`sourceName` による注文の帰属の変更は、販売チャネルアプリが定義した値を指定する仕組みである。[注文の帰属](https://shopify.dev/docs/apps/build/sales-channels/order-attribution)

開発ストア向けMVPでは、注文作成に `orderCreate`、注文削除に `orderDelete` を採用する。注文生成は #16、アプリが生成したデータの削除は #18 で実装した。

- 作成には `orderCreate` を使用する。認証済みストアのオフライントークンと `write_orders` が必要。既存バリエーションは `productVariants` と `read_products` で照会する。顧客は同じストアでアプリが生成したとDBに記録されているID、または指定時はテスト用に登録した既存顧客のID（#79）を `customer.toAssociate.id` に渡す。明細には `variantId` と数量を指定する。既存の `write_customers` は顧客の読み取りも含む。注文と顧客を扱うため、スコープの取得に加えて、Dev Dashboardの保護対象顧客データの設定と実際のアクセスを確認する。初回検証では氏名・住所・メール・電話番号を注文入力や照会項目から省いた。[注文作成](https://shopify.dev/docs/api/admin-graphql/2026-07/mutations/orderCreate)・[顧客の関連付け](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/OrderCreateCustomerInput)・[バリエーション照会](https://shopify.dev/docs/api/admin-graphql/2026-07/queries/productVariants)・[アクセススコープ](https://shopify.dev/docs/api/usage/access-scopes)・[保護対象顧客データ](https://shopify.dev/docs/apps/launch/protected-customer-data)
- 検証時の入力は `test: true`、`financialStatus: PENDING`、`inventoryBehaviour: BYPASS`、`sendReceipt: false`、`sendFulfillmentReceipt: false`。決済取引、配送処理、支払いの確定操作は省く。過去の注文日時を表す `processedAt` は入力にある。検証時は日時を指定せず、単一バリエーションを数量1で関連付けた。`processedAt` は#41で検証した。[注文入力](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/OrderCreateOrderInput)・[通知と在庫の設定](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/OrderCreateOptionsInput)
- 注文の作成・削除にはWebhookトピックがあり、Flowにも注文作成・削除のトリガーがある。検証前に関連するワークフロー、受注連携、出荷連携を確認する。作成時にテスト用の識別タグを付け、連携先がテスト注文やタグを除外できるか確認する。通知、在庫、取引、フルフィルメント、Flow・外部連携の実行履歴を検証する。Shopifyの案内ではテスト注文は売上レポートから除外され、注文エクスポートには含まれる。今回のAPI入力で作った注文についても確認する。[Webhookトピック](https://shopify.dev/docs/api/webhooks/2026-07)・[Flowの注文作成](https://help.shopify.com/en/manual/shopify-flow/reference/triggers/order-created)・[Flowの注文削除](https://help.shopify.com/en/manual/shopify-flow/reference/triggers/order-deleted)・[分析とエクスポート](https://help.shopify.com/en/manual/reports-and-analytics/discrepancies/sales-discrepancies)
- 削除には `orderDelete` を使用する。アプリには `write_orders`、実行ユーザーには `delete_orders` 権限が必要。管理画面の案内では事前にアーカイブまたはキャンセルが必要。今回のAPI検証では作成したテスト注文を開いた状態から直接削除できた。削除は該当ストアでアプリが生成したと記録した注文IDだけを対象とし、返された `deletedId` が一致することを確認する。通常の注文スコープには作成から60日間の範囲制限があるため、60日を超える注文の照合・削除は別途検討する。[注文削除](https://shopify.dev/docs/api/admin-graphql/latest/mutations/orderdelete)・[管理画面の削除条件](https://help.shopify.com/en/manual/fulfillment/managing-orders/canceling-orders)・[注文スコープの範囲](https://shopify.dev/docs/api/usage/access-scopes#orders-permissions)
- Shopifyの `orderCreate` 上限は、開発ストアと無料トライアル中のストアで毎分5件。開発ストア向けMVPでは1ジョブ1〜5件とし、同一ストアでは直列実行して作成リクエストを15秒以上空ける。初回の実機検証は1件とする。GraphQLのコスト制限は `extensions.cost.throttleStatus` を見て別途調整する。実行前のスロットリングと通信断などの結果不明を区別し、結果不明時はストアと実行ごとの識別タグで照合してから処理を判断する。[作成上限](https://shopify.dev/docs/api/admin-graphql/2026-07/mutations/orderCreate)・[GraphQLコスト制限](https://shopify.dev/docs/apps/build/apis/graphql-admin/rate-limits)

Shopify AI Toolkitで `orderCreate`・`orderDelete`・`productVariants` をAdmin GraphQL `2026-07` のスキーマに照らして検証した。2026年12月4日に、開発ストアのTestData JPプレビューに `write_orders` と `read_products` を一時付与し、`shopify app execute` でテスト注文1件を作成・照合・削除した。生成済み顧客と既存バリエーション1点の関連付け、`test: true`、決済取引と出荷処理が0件、在庫数が作成前・作成後・削除後とも10であることを確認した。削除時は注文IDが一致し、削除後の再照会は `null` だった。通知設定は明示したが、実際のメール配信、Flow・外部連携の実行履歴、売上レポートへの反映は未確認。

顧客生成には `write_customers` を使う。開発ストアでの受け入れ確認前に、Dev Dashboardで保護対象顧客データと氏名・メール・住所のアクセス設定を確認する。住所は `customerAddressCreate` で既定住所として登録する。[Shopifyの保護対象顧客データ要件](https://shopify.dev/docs/apps/launch/protected-customer-data)

## SQLiteとDrizzle

Shopify CLIが生成した公式React RouterテンプレートにはPrisma＋SQLiteが含まれていた。セッション保存は [#6](https://github.com/yanoryuichi/shopify-test-data-jp/issues/6) でDrizzle ORM＋SQLiteに切り替え、Shopify公式の `DrizzleSessionStorageSQLite` と `better-sqlite3` を使用する。開発ストアへの初回インストール・認証時に、セッションを新しいDBに保存する。[初期化と復旧](development.md#sqliteの初期化と復旧)

[#5](https://github.com/yanoryuichi/shopify-test-data-jp/issues/5) では、Shopify公式の `DrizzleSessionStorageSQLite` と `better-sqlite3` を [#6](https://github.com/yanoryuichi/shopify-test-data-jp/issues/6) の第一候補とした。検証時のバージョンは、アダプター `6.0.5`、Drizzle ORM `0.45.4`、`better-sqlite3` `12.11.1`。`node:sqlite` は現行のWSL1で動くが、Drizzleの公式手順が使う1.0 RCは、アダプター `6.0.5` の対応範囲（`^0.44.7` または `^0.45.0`）に含まれない。[Shopify公式アダプター](https://github.com/Shopify/shopify-app-js/tree/main/packages/apps/session-storage/shopify-app-session-storage-drizzle)・[DrizzleのNode SQLite手順](https://orm.drizzle.team/docs/get-started/node-sqlite-new)

WSL1 DebianのNode.js `26.14.0` で、一時DBと架空セッションを使って、保存・再読込・同一IDの更新・削除、ストア単位の検索と削除、DBを開き直した後の有効期限とリフレッシュトークンの保持を確認した。スコープ列だけを更新した後もトークン情報は保持された。実ストアでの認証・トークン更新・Webhook、DockerとFly.ioは未検証。

単一プロセスでSQLiteを利用する。複数プロセスから同じDBに書き込む構成が必要になった段階で、WAL、`busy_timeout`、短いトランザクションを含めてロック競合を確認する。[MVPの開発環境とDocker](development.md#mvpの開発環境とdocker)

## ホスティング（MVP検証中）

Fly.io東京リージョン（`nrt`）で共有CPU・512MBのMachineを1台使用する。Fly Volume 1GBを `/data` にマウントし、SQLiteを `/data/app.sqlite` に保存する。Webとジョブ処理が同じDBにアクセスする。

- HTTPSと公開URLはFly.ioの提供機能を利用。
- MVP開発中はHTTP通信がないときに自動停止し、次のリクエストで起動する。途中で止まったジョブは次回起動時に回復する。停止・起動を挟む生成で、重複が発生しないことを検証する。
- Machine数が1台であることをデプロイ時に確認する。Volumeを複数Machineで共有できない。
- マイグレーションはVolumeをマウントしたMachine内で実行する。release_commandにはVolumeがないことに注意。
- シークレットはFly Secretsで管理し、Gitに保存しない。
- MVP開発中は定期バックアップを設定せず、検証用DBでバックアップと復元を一度確認する。DBを失った場合は新規DBを作成し、Shopifyで再認証する。単一Machineの障害やデプロイ中の停止は許容する。

運用と料金の前提は[Fly.io MVP検証環境](development.md#flyio-mvp検証環境)を参照。
