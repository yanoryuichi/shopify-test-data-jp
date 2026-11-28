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
  drizzle/              # マイグレーション（案）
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

リポジトリ直下にShopifyアプリを配置する。サブプロジェクト化・モノレポ化は行わない。現在存在する `prisma/` は移行完了まで維持する。

## DB設計（案）

| テーブル | 主な項目 |
|---|---|
| Session | Shopify SDKに必要なセッションID、shop、アクセストークン、有効期限等（公式アダプターの仕様に従う） |
| GenerationJob | ID、shop、ジョブ種別、状態、生成条件、予定件数、成功・失敗件数、開始・完了時刻 |
| GeneratedResource | ID、jobId、shop、リソース種別、Shopify GID、生成・削除時刻、削除状態 |

Shopify上の顧客・注文データ全体はDBに複製しない。GeneratedResourceに生成したIDを記録し、対象ストアとの整合性を確認する。shopとjobId、shopとリソースIDなどのインデックス・一意制約を検討する。トークンや生成条件に機密情報が含まれる場合の保存・保護を設計する。

## ジョブの設計

Actionはジョブを登録して速やかに応答する。実行処理はDBからジョブを取得し、Shopify APIを順次呼び出す。進捗をDBへ保存し、UIはuseFetcher等で取得する。

状態案: pending / running / completed / partial_failed / failed / cancelled。排他制御、処理途中での再起動、実行結果の不明なリクエストの照合、再試行上限、停止指示を設計する。作成APIの結果とDB記録の間には原子的なトランザクションを張れないため、識別タグなどで照合可能にする。

## Shopify API（候補・未検証）

現時点では公式テンプレートのAPIバージョンと配布設定を維持する。Admin GraphQLと型生成は `2026-07`、Webhookは `2027-01`、デモイベントは `2026-10`、SDKの配布設定は `AppDistribution.AppStore` を使用している。公開方針や機能ごとのAPI要件は、関連する設計・実装時に確認する。

| 用途 | Mutation候補 |
|---|---|
| 顧客生成・削除 | customerCreate / customerDelete |
| 注文生成・削除 | orderCreate / orderDelete |
| 将来の下書き注文 | draftOrderCreate / draftOrderDelete |
| 将来の商品生成 | productCreate / productDelete |

開発ストアの注文作成制限（過去の調査では毎分5件）やGraphQLコスト制限は実装時に公式資料で再確認する。通知抑制、在庫挙動、testフラグ、過去日時、削除可否、保護対象顧客データの権限も実機検証する。アクセススコープは必要最小限とし、テンプレートのデモ用スコープ・メタオブジェクト・イベントはサンプル整理時に見直す。

## SQLiteとDrizzle

現状はPrisma＋SQLite（`prisma/dev.sqlite`）。Drizzle移行時にShopify公式セッションストレージアダプターの対応ドライバーを検証する。`node:sqlite` を第一候補、`better-sqlite3` 等を代替候補とする。必要なセッション移行または開発ストア再認証の手順を確認する。WAL、busy_timeout、短いトランザクションを検討し、複数プロセスでのロック競合をテストする。

## ホスティング（未構築）

Fly.io東京リージョン（nrt）、共有CPU、512MBから開始し必要に応じて1GBに増量する案。Machineは1台、Fly Volume 1GBを `/data` にマウントし、SQLiteを `/data/app.sqlite` に保存する案とする。Webとジョブ処理が同じDBにアクセスする。

- HTTPSと公開URLはFly.ioの提供機能を利用。
- ジョブ実行中の停止を防ぐため、自動停止は初期段階では無効にする。
- Machine数が1台であることをデプロイ時に確認する。Volumeを複数Machineで共有できない。
- マイグレーションはVolumeをマウントしたMachine内で実行する。release_commandにはVolumeがないことに注意。
- シークレットはFly Secretsで管理し、Gitに保存しない。
- DBバックアップと復元手順を検証する。単一Machineの障害・デプロイ停止を許容する初期構成であり、高可用性は保証しない。

過去の概算予算は月額4〜7米ドル程度（小規模MachineとVolumeを想定）。契約前にリージョン別最新料金、通信費、バックアップ料金を確認する。
