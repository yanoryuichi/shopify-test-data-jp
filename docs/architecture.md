# アーキテクチャ

状態: 初期設計案。実装済みの構成と目標構成を区別する。

## 基本方針

Shopify管理画面に埋め込まれるアプリとして、React Router Framework Modeを使用する。フロントエンドとバックエンドを統合したモノリスとし、初期段階ではFly.ioの単一Machineで稼働させる。長時間の生成処理はHTTPリクエストから切り離す。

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

図は目標構成。アプリ、ジョブ実行処理、SQLiteは同一Machine上に配置する。Workerのプロセス分離方法は未確定。

## 技術選定

| 技術 | 選定理由 |
|---|---|
| React Router Framework Mode | Shopify公式テンプレート、認証SDK、App Bridgeとの親和性。Next.js固有のSEO・画像最適化等は初期要件に不要 |
| @react-router/serve | 標準HTTPサーバーを使用し、ExpressやFastifyを独自に実装しない |
| Drizzle ORM / Drizzle Kit | TypeScriptでのスキーマ管理、SQLに近いクエリ、コード生成に依存しない構成 |
| SQLite | 小規模な履歴・認証・ジョブ管理に十分と想定。外部DB不要で低コスト |
| Valibot | 型安全でモジュール化された入力検証。Zod v4でも十分だが軽量さを重視 |
| Faker.js | AIや実データを必要とせず、架空データを生成可能 |
| Vitest | TypeScript/Vite環境との親和性 |
| Fly.io / Fly Volume | Dockerで実行可能。永続ストレージを利用して単一Machineで完結 |
| GitHub Actions | CIと将来のデプロイ自動化 |

Neon/Supabaseは将来PostgreSQLが必要になった場合の候補。現段階では外部DBを設けない。SQLiteからPostgreSQLへの移行にはスキーマ・SQL・マイグレーションの調整が必要となる。

## 通信と認証

| 区間 | 方式 |
|---|---|
| ブラウザ → アプリ | Loader / Action / Form / useFetcher |
| アプリ → Shopify | Admin GraphQL API |
| Shopify → アプリ | 認証付きWebhook（Resource Route） |
| アプリ → DB | Drizzle / SQLite |

独立したREST API、OpenAPI、tRPCは初期段階で導入しない。外部向けHTTPエンドポイントが必要な場合はResource Routeを使用する。Loader/Actionは認証と入力検証を行い、サービス層に処理を委譲する。セッションからストアを特定し、すべてのDB操作をストア単位で制限する。

生成・削除のActionは、認証済みセッションに紐づくAdmin GraphQLクライアントで `shop.plan.partnerDevelopment` を確認する。`true` の場合に処理を続け、`false` は403、APIの失敗や判定情報の欠落は503で拒否する。照会は実行のたびに行う。顧客生成・注文生成・生成履歴の各Actionに共通ガードを適用し、ジョブから書き込む機能を追加する際も、実行側で同じストア判定を使用する。 [Shopify Admin API 2026-07のShopPlan](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/ShopPlan)

バックグラウンドジョブは、ブラウザのセッションに依存せず利用可能なShopifyオフライン認証情報を使用する方針。トークン更新・失効・アンインストール時の挙動を公式SDKとAPIの仕様に従って検証する。

## ディレクトリ構成（案）

```text
shopify-test-data-jp/
  app/
    routes/             # UI、Loader、Action、Webhook
    components/         # 共通UI
    generators/         # Shopifyに依存しないデータ生成
    services/           # ユースケース、Shopify API連携
      shopify/
    jobs/               # ジョブ管理・実行
    schemas/            # Valibot
    db/                 # Drizzleスキーマ
    db.server.ts
    shopify.server.ts
  drizzle/              # Drizzleマイグレーション
  workers/              # Workerエントリーポイント（必要な場合）
  tests/
  docs/
  extensions/
  public/
  shopify.app.toml
  shopify.web.toml
  Dockerfile
  fly.toml              # 将来追加
  package.json
```

リポジトリ直下にShopifyアプリを配置する。サブプロジェクト化・モノレポ化は行わない。

## DB設計（案）

| テーブル | 主な項目 |
|---|---|
| `session` | Shopify SDKに必要なセッションID、shop、アクセストークン、有効期限等（公式アダプターの仕様に従う） |
| GenerationJob | ID、shop、ジョブ種別、状態、生成条件、予定件数、成功・失敗件数、開始・完了時刻 |
| GeneratedResource | ID、jobId、shop、リソース種別、Shopify GID、生成・削除時刻、削除状態 |
| `generated_customer` | 顧客生成のストア、実行ID、実行内の連番、記録作成時刻、顧客GID、処理状態 |

Shopify上の顧客・注文データ全体はDBに複製しない。GeneratedResourceに生成したIDを記録し、対象ストアとの整合性を確認する。shopとjobId、shopとリソースIDなどのインデックス・一意制約を検討する。トークンや生成条件に機密情報が含まれる場合の保存・保護を設計する。

顧客生成はジョブ基盤の完成まで、ストアと実行IDで識別した1〜10件をAction内で順次処理する。API呼び出し前に対象件数をSQLiteへ記録し、同じ実行IDの再送時は記録済みの結果を返す。顧客作成後はGIDを保存してから住所を登録する。通信断などで結果が不明な操作は自動で再送しない。

## ジョブの設計

Actionはジョブを登録して速やかに応答する。実行処理はDBからジョブを取得し、Shopify APIを順次呼び出す。進捗をDBへ保存し、UIはuseFetcher等で取得する。

状態案: pending / running / completed / partial_failed / failed / cancelled。排他制御、処理途中での再起動、実行結果の不明なリクエストの照合、再試行上限、停止指示を設計する。作成APIの結果とDB記録の間には原子的なトランザクションを張れないため、識別タグなどで照合可能にする。

## Shopify API（候補・未検証）

Admin GraphQLと型生成は `2026-07`、Webhookは `2027-01`、SDKの配布設定は `AppDistribution.AppStore` を使用する。現段階のホーム画面はAdmin GraphQLでストアデータを操作しないため、追加のアクセススコープは要求しない。アプリ設定では `app/scopes_update` と `app/uninstalled` を購読する。公開方針や機能ごとのAPI要件は、関連する設計・実装時に確認する。

| 用途 | Mutation候補 |
|---|---|
| 顧客生成・削除 | customerCreate / customerAddressCreate / customerDelete |
| 注文生成・削除 | orderCreate / orderDelete |
| 将来の下書き注文 | draftOrderCreate / draftOrderDelete |
| 将来の商品生成 | productCreate / productDelete |

開発ストアの注文作成制限（過去の調査では毎分5件）やGraphQLコスト制限は実装時に公式資料で再確認する。通知抑制、在庫挙動、testフラグ、過去日時、削除可否、保護対象顧客データの権限も実機検証する。アクセススコープは必要最小限とし、テンプレートのデモ用スコープ・メタオブジェクト・イベントはサンプル整理時に見直す。

顧客生成には `write_customers` を使う。開発ストアでの受け入れ確認前に、Dev Dashboardで保護対象顧客データと氏名・メール・住所のアクセス設定を確認する。住所は `customerAddressCreate` で既定住所として登録する。[Shopifyの保護対象顧客データ要件](https://shopify.dev/docs/apps/launch/protected-customer-data)

## SQLiteとDrizzle

Shopify CLIが生成した公式React RouterテンプレートにはPrisma＋SQLiteが含まれていた。セッション保存は [#6](https://github.com/yanoryuichi/shopify-test-data-jp/issues/6) でDrizzle ORM＋SQLiteに切り替え、Shopify公式の `DrizzleSessionStorageSQLite` と `better-sqlite3` を使用する。開発ストアへの初回インストール・認証時に、セッションを新しいDBに保存する。[初期化と復旧](development.md#sqliteの初期化と復旧)

[#5](https://github.com/yanoryuichi/shopify-test-data-jp/issues/5) では、Shopify公式の `DrizzleSessionStorageSQLite` と `better-sqlite3` を [#6](https://github.com/yanoryuichi/shopify-test-data-jp/issues/6) の第一候補とした。検証時のバージョンは、アダプター `6.0.5`、Drizzle ORM `0.45.4`、`better-sqlite3` `12.11.1`。`node:sqlite` は現行のWSL1で動くが、Drizzleの公式手順が使う1.0 RCは、アダプター `6.0.5` の対応範囲（`^0.44.7` または `^0.45.0`）に含まれない。[Shopify公式アダプター](https://github.com/Shopify/shopify-app-js/tree/main/packages/apps/session-storage/shopify-app-session-storage-drizzle)・[DrizzleのNode SQLite手順](https://orm.drizzle.team/docs/get-started/node-sqlite-new)

WSL1 DebianのNode.js `26.14.0` で、一時DBと架空セッションを使って、保存・再読込・同一IDの更新・削除、ストア単位の検索と削除、DBを開き直した後の有効期限とリフレッシュトークンの保持を確認した。スコープ列だけを更新した後もトークン情報は保持された。実ストアでの認証・トークン更新・Webhook、DockerとFly.ioは未検証。

MVPの実装中は単一プロセスでSQLiteを利用する構成を検証する。複数プロセスから同じDBに書き込む構成が必要になった段階で、WAL、`busy_timeout`、短いトランザクションを含めてロック競合を確認する。[MVPの開発環境とDocker](development.md#mvpの開発環境とdocker)

## ホスティング（未構築）

Fly.io東京リージョン（nrt）、共有CPU、512MBから開始し必要に応じて1GBに増量する案。Machineは1台、Fly Volume 1GBを `/data` にマウントし、SQLiteを `/data/app.sqlite` に保存する案とする。Webとジョブ処理が同じDBにアクセスする。

- HTTPSと公開URLはFly.ioの提供機能を利用。
- ジョブ実行中の停止を防ぐため、自動停止は初期段階では無効にする。
- Machine数が1台であることをデプロイ時に確認する。Volumeを複数Machineで共有できない。
- マイグレーションはVolumeをマウントしたMachine内で実行する。release_commandにはVolumeがないことに注意。
- シークレットはFly Secretsで管理し、Gitに保存しない。
- DBバックアップと復元手順を検証する。単一Machineの障害・デプロイ停止を許容する初期構成であり、高可用性は保証しない。

過去の概算予算は月額4〜7米ドル程度（小規模MachineとVolumeを想定）。契約前にリージョン別最新料金、通信費、バックアップ料金を確認する。
