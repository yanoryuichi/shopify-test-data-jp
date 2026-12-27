# アーキテクチャ

現在の実装の構成と、その理由を記載する。変更の経緯と検証結果は[ロードマップ](roadmap.md)、機能の仕様は[要件定義](requirements.md)を参照する。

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
| React Router Framework Mode | Shopify公式テンプレート、認証SDK、App Bridgeとの親和性。Next.js固有のSEO・画像最適化等は不要 |
| @react-router/serve | 標準HTTPサーバーを使用し、ExpressやFastifyを独自に実装しない |
| Drizzle ORM / Drizzle Kit | TypeScriptでのスキーマ管理、SQLに近いクエリ、コード生成に依存しない構成 |
| SQLite | 小規模な履歴・認証・ジョブ管理に十分と想定。外部DB不要で低コスト |
| Valibot | 型安全でモジュール化された入力検証。Zod v4でも十分だが軽量さを重視 |
| Faker.js | AIや実データを必要とせず、架空データを生成可能 |
| @napi-rs/canvas | テスト商品の文字画像（PNG）の生成。文字幅の計測・描画・PNG出力を単一ライブラリで行う |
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

独立したREST API、OpenAPI、tRPCは導入しない。外部向けHTTPエンドポイントが必要な場合はResource Routeを使用する。Loader/Actionは認証と入力検証を行い、サービス層に処理を委譲する。セッションからストアを特定し、すべてのDB操作をストア単位で制限する。

`/app` 配下の画面、読み取り、書き込みは、認証済みセッションに紐づくAdmin GraphQLクライアントで `shop.plan.partnerDevelopment` を確認してから処理する。`true` の場合に処理を続け、`false` は403、APIの失敗や判定情報の欠落は503で拒否する。判定は `checkDevelopmentStore` に集約し、ジョブの実行側でも同じ判定を行う。[Shopify Admin API 2026-07のShopPlan](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/ShopPlan)

各ルートには、`app/development-store-access.server.ts` の共通ガードを適用する（閲覧の制限は#112）。

| ガード | 対象 | 許可しない場合 |
|---|---|---|
| `developmentStoreLoader` | 画面のLoader（トップ、404を含む） | 案内画面（ErrorBoundary）を表示する |
| `developmentStoreRead` | 画面から呼び出す検索・配送方法・履歴詳細 | 各ルートの空の応答に、メッセージと理由（`storeAccess`）を付けて返す |
| `developmentStoreAction` | 生成・削除、テスト顧客の登録・解除 | メッセージと理由（`storeAccess`）を返す |

- 表示中の画面が、検索・詳細・送信の応答で非開発ストア（`denied`）と分かった場合は、取得済みのデータを残さず、案内画面に切り替える。判定不能（`unknown`）の場合はメッセージだけを表示し、入力中のフォームを維持する。画面では `useFetcher`・`useActionData` を直接使わず、この切り替えを行う `useStoreFetcher`・`useStoreActionData`（`app/use-store-response.ts`）を使う。
- 共通レイアウト（`app.tsx`）はストアのデータを返さないため、認証だけを行う。Webhookと開示用CLIには適用しない。`tests/read-access.test.ts` は `app/routes/app.*` の全Loader・Actionを列挙し、ガードのないルートの追加を検出する。
- 判定結果はキャッシュせず、リクエストごとに照会する。開発ストアでなくなった後に、古い判定でデータを表示しないためである。追加の照会は、画面の表示、履歴・結果のポーリング、検索のそれぞれで1リクエストにつき1回となる。フィールドの少ない照会で、約1.5秒間隔のポーリングでも、Standardプランの回復速度（毎秒100ポイント）に対して十分小さいと見込む。[レート制限](https://shopify.dev/docs/apps/build/apis/graphql-admin/rate-limits)
- 注文生成とテスト顧客の登録の画面は、検索など別のルートへの送信後にLoaderを再実行しない（`app/revalidation.ts`）。不要な照会を減らし、再実行時の判定の失敗で入力中のフォームが失われることを防ぐ。
- SDKは401以外のHTTPエラー（429、5xxなど）も `Response` として投げる。これらは判定不能として扱い、再認証に必要な401とリダイレクトなどの応答だけをSDKに渡す。

バックグラウンドジョブは、ブラウザのセッションに依存せず利用可能なShopifyオフライン認証情報を使用する。トークンはSDKが有効期限に応じて更新し、有効なセッションを取得できない場合はジョブを停止する。Shopifyがアクセストークンを拒否した場合（401）のセッションは、保存せずに削除する（[アンインストール時の処理](#アンインストール時の処理)）。アンインストール時の処理は[ジョブの設計](#アンインストール時の処理)に記載する。

インストールとアプリの起動はShopify管理画面などShopify側の画面から行い、アプリにはストアドメインの入力画面を設けない（[App Store要件](https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements) 2.3.1）。公開ページの `/` は案内だけを表示し、Shopifyが付与する `shop` パラメーターがある場合は、全パラメーターを維持して `/app` へ転送する。`/auth/login` はSDKの予約パスで、`authenticate.admin()` で処理するとエラーになるため、専用のルートで `/` へ転送する。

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
  assets/brand/         # ロゴの原本とShopify登録用アイコン
  assets/fonts/         # 商品画像用フォント
  public/               # アプリのファビコン（ロゴの派生ファイル）
  drizzle/              # Drizzleマイグレーション
  website/              # GitHub Pagesで公開する静的ページ（アプリとは独立）
  scripts/              # マイグレーションの実行、運営者用のCLI（開示要求、監査ログ、消去の再実行）、ライセンス表示の生成、ロゴの派生ファイルの生成
  tests/                # Vitest
  docs/
  extensions/           # Shopify拡張機能用（未使用）
  .github/workflows/    # CI、Fly.ioへの手動デプロイ、GitHub Pagesへの手動公開
  shopify.app.local.toml # ローカル開発用のアプリ設定
  shopify.app.development.toml # Fly.io検証環境（開発用）のアプリ設定
  shopify.web.toml
  Dockerfile
  fly.development.toml  # Fly.io検証環境（開発用）の構成
  *.production.toml.example # 公開用のひな形
  package.json
```

リポジトリ直下にShopifyアプリを配置する。サブプロジェクト化・モノレポ化は行わない。

## DB設計

スキーマは `app/db/schema.ts` を正とする。

| テーブル | 主な項目 |
|---|---|
| `session` | Shopify SDKに必要なセッションID、shop、アクセストークン、リフレッシュトークン、有効期限等（公式アダプターの仕様に従う） |
| `generation_job` | shop、実行ID、種別（顧客・注文・商品）、状態、実行モード、停止理由、キュー登録時刻、最終実行時刻、確定した生成条件 |
| `generated_customer` | 顧客生成のストア、実行ID、実行内の連番、記録作成時刻、顧客GID、処理状態、削除結果 |
| `generated_order` | 注文生成のストア、実行ID、実行内の連番、注文GID、割り当てた顧客GID、最終試行時刻、処理状態、拒否理由、削除結果 |
| `generated_product` | 商品生成のストア、実行ID、記録作成時刻、商品GID、作成と画像処理の状態、拒否理由、削除結果 |
| `test_customer` | テスト用に登録した既存顧客のストア、顧客GID、登録日時 |
| `customer_data_request` | 顧客データの開示要求のストア、要求ID、受信日時、顧客・注文のID、隔離したデータと消去期限、開示の対象とする時刻の上限、完了日時 |
| `shop_uninstall` | ストアとアンインストール時刻。回数分を記録し、それぞれの消去の完了か28日の経過で消去する |
| `webhook_delivery` | 処理済みのWebhookの配信IDと処理時刻。ストアや内容は保存しない |
| `audit_log` | 保護対象顧客データに関する操作の日時、ストア、操作者、操作、データ種別、結果 |

`generation_job` はストアと実行ID、`generated_customer` と `generated_order` はストア・実行ID・連番、`generated_product` はストアと実行ID、`test_customer` はストアと顧客GIDの組を主キーとする。履歴専用のテーブルは設けず、ジョブと生成データの記録から表示する。

Shopify上の顧客・注文データ全体はDBに複製しない。種別ごとのテーブルに生成したIDを記録し、認証済みストアの記録だけを照会・削除の対象とする。DBにはアクセストークンと、再開に必要な生成条件を保存するため、ファイルへのアクセスを制限する。

### 古い形式の実行記録

列や項目を追加する前の実行も、表示・再開できるようにしている。該当する記録が残る間は、この扱いを維持する。

| 記録の形 | 扱い |
|---|---|
| `generation_job` がない顧客生成 | 履歴の日時は最初の記録作成時刻、状態は件ごとの状態から求める |
| `emailSource` が空 | `baseEmail` が残るか `baseEmailErased` が立っていれば `alias`、それ以外は「不明」と表示する |
| `lineItemSource` が空 | `lineItems` があれば複製とみなす。なければ自動選択とし、ID順で先頭のバリエーション1点を数量1で使う |
| 明細に `requiresShipping` がない | `orderCreate` に渡さず、作成前の照合でも比較しない |
| `restoreAddress` が配列でない | 1件の配列として読む |
| `lastRunAt` が空 | 入力の保持期間を `queuedAt` から数える |
| `generated_order.customerId` が空 | 再開時に顧客を割り当てる。既定の住所の警告では、実行の全顧客の注文とみなす |

## ジョブの設計

顧客・商品・注文の生成は、SQLiteの永続キューと、Webと同じプロセスの常駐ワーカー（`app/services/generation-worker.server.ts`）で処理する。

1. Actionが入力を検証し、ジョブと対象件数分の記録を1つのトランザクションで保存して、実行ID付きの生成画面へリダイレクトする。同じ実行IDの再送では新しい記録を作らない。
2. ワーカーが受付順にジョブを1件ずつ取得し、`pending` から `running` にする。
3. ワーカーはオフラインセッションを取得し、開発ストア判定とアクセス権を確認してから対象を順次処理する。
4. 終了時に件ごとの状態から集計し、`completed`・`partial_failed`・`failed` のいずれかにする。途中で止めた場合は停止理由を保存する。

画面は実行待ち・処理中の間、認証付きLoaderから約1.5秒ごとに進捗を取得する。サーバーの起動時は、中断された `running` を `pending` に戻して処理を再開する。

### 書き込みの安全性

- 書き込みの前に対象行の状態を保存し、送信は1回だけ行う。応答の消失、HTTPエラー、応答内のエラーなどで結果が分からない場合は「結果不明」とし、同じ書き込みを再送しない。
- 結果不明の対象は、実行ごとの識別タグなどでShopifyを照会し、一意に照合できた場合にだけIDを保存する。0件、複数件、照会の失敗では結果不明のままとする。
- 応答にエラーがあっても、書き込みが完了している場合がある。たとえば `productSet` の応答で権限のない項目を選択すると、アクセス拒否のエラーが返っても商品は作成される。このためエラーを失敗とみなさず、書き込みの応答では必要な項目だけを選択する。
- 未送信の処理、明示的に拒否された住所登録、実行前と判定できたスロットリングは再試行できる。認証エラーやスロットリングで停止したジョブは画面から再開する。
- ワーカーは各対象の処理前と、同じ対象で追加の書き込みを送る直前に、ジョブが `running` か確認し、そうでなければ処理を終える。送信済みの要求の結果は記録する。確認とAPI呼び出しの間の競合の排除と、送信済みの要求の取り消しは行わない。

### アンインストール時の処理

`app/uninstalled` Webhookは、認証済みの配信ごとに、そのストアの記録だけを次のとおり処理する。基準時刻は `X-Shopify-Triggered-At`（SDKの `triggeredAt`）で、欠落・不正・未来の値は受信時刻とする。

- 基準時刻以前に作成した顧客生成の `baseEmail` を消去し、`baseEmailErased` を立てる。
- 基準時刻以前にキューに入った実行の追加項目・注文メモ・引き継いだタグ・メタフィールドを消去し、`customAttributesErased` を立てる。この列は、名前にかかわらず4項目すべての消去を表す。
- 基準時刻以前にキューに入った `pending` / `running` のジョブを `failed`（停止理由 `uninstalled`）にする。ワーカーの終了処理は `running` の行だけを更新するため、停止を上書きしない。
- 基準時刻以前のテスト顧客の登録（`test_customer`）を削除する。
- 基準時刻以前に保存したセッションを削除する。`session.updatedAt` は、トークンを取得・更新した認証処理の開始時刻とする。空の行（列の追加前の記録）は以前のものとして扱う。アクセストークンが空のセッションは、保存時刻にかかわらず削除する。
- 基準時刻を `shop_uninstall` に記録する。複数回のアンインストールは別の行とし、後のものが先の消去期限を延ばさないようにする。
- 未対応の開示要求がある場合は、この処理で失われる回答用のデータを先に隔離する（[コンプライアンスWebhook](#コンプライアンスwebhook)）。

署名は、セッションを読み込まない `authenticateWebhookOnly`（`app/shopify.server.ts`）で検証する。SDKの通常の `authenticate.webhook` は期限切れのトークンを更新しようとし、アンインストール後は失敗して500になり得るためである。

**拒否されたセッション（#133）**: Admin APIが401を返すと、SDKはアクセストークンを空にしたセッションを保存し直す。画面を開いたままアンインストールすると、これが基準時刻より後の保存になり、再インストール後のセッションと区別できない。そのため、次のようにする。

- 保存処理を包み（`app/shopify.server.ts` の `SessionStorage`）、アクセストークンが空のセッションは保存せずに削除する。通知と401の順序は問わない。インストール中であれば、次のリクエストでSDKがトークンを取得し直す。
- セッションIDは同じストアで共通のため、リフレッシュトークンも一致する場合だけ削除する。古いリクエストの401で、再インストール後に保存されたセッションを消さないためである。
- 再インストールの判定（`hasShopSession`）では、アクセストークンが空のセッションを除く。期限切れでも、トークンがあれば更新できるため、有効なものとして扱う。

**アンインストールの直前に取得・更新したトークン（#133）**: 保存がアンインストールより後になっても残らないように、認証処理の開始時刻と比べる。開始時刻は、`authenticate.admin`・`authenticate.webhook`・`unauthenticated.admin` の呼び出しごとに `AsyncLocalStorage` で保存処理に渡す（`app/shopify.server.ts` の `timed`）。

- 開始時刻以後のアンインストールが記録済みなら、保存しない。その間に再インストールされていても、新しいセッションを上書きしない。
- 通知がまだ届いていなければ、開始時刻を `updatedAt` として保存する。後から届いた通知で消去の対象になる。
- 保存の途中に通知が処理される場合に備え、保存後にもアンインストールの記録を確認し、あれば削除する。この削除と日時の更新は、今回保存したアクセストークンと一致する場合だけ行い、途中で保存された別のセッションは変更しない（`settleStoredSession`）。

**既知の制約**: 再インストール後に有効だったトークンが拒否され、次に画面を開くまでの間に、以前のアンインストールに対する `shop/redact` または28日後の消去が処理された場合は、再インストール後のデータも消去される。発生条件が限られるため対応していない。

同じ配信の再送は同じ結果になる。再インストール後に遅れて届いた配信は、基準時刻より後の実行・登録・セッションに影響しない。

入力を消去した実行は、残りを同じ条件で作成できない。`baseEmailErased` の実行では、未作成の顧客の作成とメールアドレスによる照合を行わず、`example.com` への切り替えもしない。住所登録の再試行はメールアドレスを使わないため実行でき、この場合ジョブは `email_erased` で終わる。`customAttributesErased` の注文ジョブは、既定の住所の復元か結果不明の注文の照合が残る場合だけ再開を受け付け、注文は作成せずに `inputs_erased` で終わる。

### 入力の保持期間

最終実行（`queuedAt` と `lastRunAt` の遅い方）から30日を過ぎた実行の入力を消去する（`eraseExpiredInputs`）。対象は `baseEmail`、追加項目・注文メモ・タグ・メタフィールド、複製元のID、復元を終えた `restoreAddress` で、消去済みの印はアンインストール時と同じ列を使う。期間の一覧は[保護対象顧客データの取り扱い](protected-customer-data.md#保持期間)を参照する。

- `lastRunAt` は、ワーカーがジョブを取得した時刻と終了した時刻に更新する。処理中のジョブは取得した直後の時刻を持つため、作業中の入力は消去されない。
- 停止していたサーバーに期限切れの実行待ちジョブが残っている場合は、入力だけを消去し、ジョブは止めない。ワーカーは注文を作成せず、照合と既定の住所の復元を行って終える。
- 再開・再試行・照合の受付時にも先に消去する。確認の間隔の間に受け付けて、期限が延びることを防ぐためである。

### コンプライアンスWebhook

`customers/data_request`・`customers/redact`・`shop/redact` を購読する。ストアの種類、セッションの有無、対象データの有無にかかわらず処理し、本文のない200を返す。不正な署名は401、想定外のペイロードは400とする。署名の対象は本文だけなので、本文の `shop_domain` がヘッダーのストアと一致することも確認する。ペイロードの値とストア名はログに出力しない。受信時に、公式資料にある項目のうち本文に含まれるものの名前と型、資料にない項目の数だけを出力する（`describeFields`）。資料にない項目は、名前に個人情報が含まれないと確認できないため、名前も出力しない。検証に失敗した場合は、スキーマ上の項目の位置、失敗した検証の種類、期待する型、受け取った値の型だけを出力する（`describeIssues`）。Shopify上のデータは変更しない。[公式の要件](https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance)

**重複の防止**（`app/db/webhook-deliveries.server.ts`）: `app/uninstalled`・`app/scopes_update` を含む全Webhookで、処理と `X-Shopify-Webhook-Id` の記録を1つのトランザクションにまとめ、24時間以内の同じ配信を処理しない。失敗すると記録も取り消す。24時間を過ぎた再送の扱いは[Webhookの再送と遅延](protected-customer-data.md#webhookの再送と遅延)に記載する。

**対象の特定**（`app/db/customer-data.server.ts`）: 顧客ID、注文ID、複製元の顧客ID・注文ID（`sourceCustomerId`・`sourceOrderId`）で照合する。生成した顧客は、メールアドレスに含まれる実行IDと連番からも特定する。エイリアスの元のアドレスと一致する場合は、その実行を対象とする。

**`customers/redact`**

- 対象の顧客・注文の記録とテスト顧客の登録は、行ごと削除する。処理中のワーカーが結果を保存しようとしても、行がないため再保存されない。すべての行がなくなった実行は、ジョブも削除する。
- 残るジョブからは、対象の顧客ID、複製元のID、対象の `restoreAddress` を消去する。注文のジョブでは追加項目・注文メモ・タグ・メタフィールド、顧客のジョブでは `baseEmail` も消去する。これらは実行内で共通のため、同じ実行の他の顧客の分も残らない。
- 消去した入力を使う未完了のジョブは停止する（停止理由 `customer_redacted`）。指定した顧客や共通の入力を失った注文の実行は再開できない。
- 明細（バリエーションIDと数量など）は、対象とのつながりを消したうえで残す。
- アプリから顧客を削除した場合にも届く。検証環境では、削除処理のリクエストが終わる前に届いた（#126）。監査ログの削除の結果は、消去後のDBを読み直さず、削除処理の中で数えた件数から決める。開始時に削除済みの対象は数えない。

**`shop/redact`**（`app/db/shop-data.server.ts`）: アンインストール時刻までの対象ストアの全記録を削除する。通知はアンインストールの48時間後に送られ、その間に再インストールされている場合があるため、次のように基準時刻を決める。

| 状況 | 基準時刻 |
|---|---|
| セッションも、対象より後のアンインストールの記録もない（再利用されていない） | 通知の `triggeredAt` |
| 再利用されており、通知の発生の54時間前以降のアンインストールの記録がある | 記録した時刻 |
| 再利用されており、該当する記録がない | `triggeredAt` の48時間前 |

54時間は、48時間に通知の発生の遅れの許容幅6時間を加えたもの。それより古い記録は以前のアンインストールのものとみなし、今回の `app/uninstalled` は受信できなかったと判断する。配信の遅延や再送では `triggeredAt` は変わらない。該当する記録がなく、通知の発生も48時間より遅れた場合は、その遅れの間に再インストールして作成したデータも消去し得る。

`shop/redact` が届かない場合も、`shop_uninstall` の各記録から28日後に、同じ処理でそのアンインストールまでのデータを消去する（`eraseUninstalledShops`）。再インストール後のデータは残す。

複数回アンインストールしたストアでは、`shop/redact` の発生の48時間前以前（許容幅は6時間）で最も新しい記録を対象とする。それがなければ、発生までの最も古い記録を使う。対象より後のアンインストールの記録がある場合は、現在セッションがなくても、対象の時刻までのデータだけを消去し、後の記録と期限を残す（`wasReinstalled`）。

**`customers/data_request`**: 要求ID・受信日時・顧客ID・注文IDを記録する。要求IDは要求の識別だけに使うため、正の安全な整数のほか、英数字で始まる255文字以内の文字列（英数字と `. _ : / = + -`）を、受け取ったまま記録する。公式資料の例には `data_request.id`（整数）があるが、2026年12月27日に開発ストアの管理画面から送った要求には `data_request` がなかった（#130）。この場合は、再送でも変わらない `X-Shopify-Webhook-Id` に接頭辞を付けた `_webhook:<配信ID>` を要求IDとする。本文の要求IDは `_` で始められないため、衝突しない。`data_request` があってもIDがない・不正な場合と、配信IDが同じ文字の条件を満たさない場合は400とする。顧客ID・空白でないメールアドレス・注文IDのいずれもない要求は、対象が分からず回答できないため400とする。対象のデータをアプリが保持していないだけなら、通常どおり記録する。顧客ID・注文IDは数字だけを受け付ける。メールアドレスは顧客IDがない場合だけ保存し、電話番号は保存しない。運営者がCLIで抽出して手動で回答する（[手順](development.md#顧客データの開示要求への対応)）。完了時に顧客を特定する項目を消去し、要求IDと日時だけを90日間残す。

発生から24時間以内に届いた要求の後にアンインストールした場合は、要求後の最初のアンインストールの時刻を `dataUntil` に記録し、再インストール後に記録したデータを開示の対象から除く。`customers/redact` も同じ時刻までを消去の対象とする（`getDataLimit`）。

発生から24時間を過ぎて届いた要求は、アンインストールの記録の有無にかかわらず、発生時刻（`X-Shopify-Triggered-At`）までに記録したデータだけを対象とする。要求の直後のアンインストールの記録が消去され、その後のアンインストールの記録だけが残っている場合があるため、記録より先に判定する。`shop/redact` はアンインストールの48時間後に届くため、記録が消去された後に届くアンインストール前の要求は、必ずこれに該当する。Shopifyの再送は4時間で終わるため、通常の要求の対象は変わらない。対象のデータがすでに消去されたストアの要求が遅れて届いた場合は、顧客を特定する項目を保存しない。

**開示前にアンインストール・消去の通知が届いた場合**: 通常のテーブルからは直ちに消去し、未対応の開示要求の回答に必要なデータのうち、その処理で失われるものだけを `customer_data_request.heldData` に隔離する。アプリの通常の処理では使用しない。消去期限（`eraseBy`）は、`customers/redact` では通知の受信、`app/uninstalled`・`shop/redact` ではアンインストール（記録がなければ通知の発生の48時間前）から28日後とする。複数の期限が重なる場合は早い方を採用し、延長しない。隔離したデータは、回答の完了時、または期限の経過後にワーカーの1時間ごとの確認で消去する。Shopifyの期限はそれぞれ30日で、確認の間隔とアンインストール時刻の推定の誤差を見込んで2日早めている。確認はサーバーの起動時とCLIの実行時にも行う。Machineの停止中は確認が動かないため、公開用環境では1台を常時稼働させる（[公開用環境](production.md)）。消去に失敗した場合は1分後に再試行し、成功するまでジョブを処理しない。期限を過ぎた入力をジョブが使うことを防ぐためである。`shop/redact` を受けた要求は、完了または期限の経過で記録ごと削除する。

SQLiteは `secure_delete` を有効にし、削除した内容をファイル内で上書きする。バックアップには及ばない（[バックアップの方針](protected-customer-data.md#バックアップと環境の分離)）。

制約:

- `sourceOrderId`・`sourceCustomerId` は#93以降の複製だけに記録される。それ以前の複製で引き継いだ入力は、複製元の顧客からの要求では特定できない。該当する入力は、保持期間の終了で消去される。
- メールアドレスだけの要求では、テスト用に登録した既存顧客を特定できない。注文IDが含まれていれば、その注文は特定できる。
- 利用者が自由に入力した内容に含まれる個人情報は、対象の顧客・注文に関連するジョブの範囲でだけ特定できる。

## 監査ログと通常のログ

保護対象顧客データに関する操作を `audit_log` に記録する（`app/db/audit-log.server.ts`）。記録する項目と確認方法は[監査ログ](protected-customer-data.md#監査ログ)を参照する。

- 利用者の操作は、LoaderとActionから、SDKが検証したセッションとセッショントークンを渡して記録する。リクエストの入力は使わない。記録できない場合は、操作もエラーとする。
- 削除は、途中で再認証が必要になった場合も、それまでの結果を記録する。
- 利用者以外の操作では、ストアのセッションもアンインストールの記録もなければ、ストア名を空にする。消去後にストア名が残ることを防ぐためである。
- `react-router-serve` のアクセスログは、クエリ文字列にセッショントークンを含み得るため、使用しているmorganの `url` トークンを置き換えてパスだけにする（`app/server-log.server.ts`）。未処理のエラーは、`handleError` で種類と発生箇所だけを出力する。
- ワーカーは、期限切れデータの消去の成功・失敗を1行で出力する。件数やストア名は出さない。

## Shopify API

Admin GraphQLと型生成は `2026-07`（マーケットの配送設定の照会だけ `2026-10`）、Webhookは `2027-01`、SDKの配布設定は `AppDistribution.AppStore` を使用する。アプリ設定では `app/scopes_update`・`app/uninstalled` と、3つの[コンプライアンスWebhook](#コンプライアンスwebhook)を購読する。App Storeの公開要件への適合は [#91](https://github.com/yanoryuichi/shopify-test-data-jp/issues/91)・[#92](https://github.com/yanoryuichi/shopify-test-data-jp/issues/92) で扱う。

| スコープ | 用途 |
|---|---|
| `write_customers` | 顧客の生成・削除・検索（読み取りを含む） |
| `write_products` | 商品の生成・削除、バリエーションの照会（読み取りを含む） |
| `write_orders` | 注文の生成・削除、複製元の照会（読み取りを含む） |
| `read_shipping` | 従来の配送プロファイルの照会。ない場合は照会が拒否される |
| `read_markets` | マーケット主導の配送を使うストアの、マーケットと配送設定の照会。ない場合は照会が拒否される |

| 用途 | Mutation |
|---|---|
| 顧客の生成・削除 | `customerCreate` / `customerAddressCreate` / `customerDelete` |
| 商品の生成・削除 | `stagedUploadsCreate` / `productSet` / `productDelete` |
| 注文の生成・削除 | `orderCreate` / `orderDelete` |
| 既定の住所の復元 | `customerUpdateDefaultAddress` |

顧客と注文を扱うには、スコープに加えて、Dev Dashboardで保護対象顧客データと氏名・メール・住所のアクセス設定が必要となる。[保護対象顧客データ](https://shopify.dev/docs/apps/launch/protected-customer-data)・[アクセススコープ](https://shopify.dev/docs/api/usage/access-scopes)

通常の注文スコープで参照できるのは、作成から60日以内の注文に限る。基準は注文日時（`processedAt`）ではなく作成日時（`createdAt`）である。60日を過ぎた注文は番号を表示できず、複製元にも使えない。[注文スコープの範囲](https://shopify.dev/docs/api/usage/access-scopes#orders-permissions)

## 顧客生成

1回に1〜10件を順次処理する。顧客を作成してGIDを保存した後、日本形式のテスト住所を既定の住所として登録する。顧客には共通タグ `testdata-jp` と、実行IDと連番を含む識別タグを付ける。結果不明の顧客は、識別タグと生成したメールアドレスが一致する1件を照合する。住所は、記録済みの顧客IDと既定のテスト住所が一致した場合に完了とする。

メールアドレスは既定で `example.com` を使う。別名アドレスを使う実行は、指定されたアドレスを `generation_job.baseEmail` に保存し、実行IDの先頭8桁を別名の識別子にする。作成や照合に必要な対象がなくなった時点で `baseEmail` を消去する。この値は画面に返さず、表示用には方法だけを `emailSource`（`example` / `alias`）に残す。

## 商品生成

要件は[要件定義の商品](requirements.md#商品)を参照する。

1. **画像の生成**: `@napi-rs/canvas` と同梱のNoto Sans JP Boldで、1024×1024pxのPNGをメモリ上に作る（`app/services/product-image.server.ts`）。文字の大きさは120px・80px・56pxの順に試し、描画幅を測って1文字単位で折り返し、5行以内に収まる最大のものを使う。収まらなければ56pxで5行目の末尾を「…」で省略する。禁則処理は行わない。
2. **画像の送信**: `stagedUploadsCreate` で送信先を発行し、PNGをサーバーから送信する。`write_products` だけで使え、`write_files` は不要。
3. **商品の作成**: `productSet` を同期モードで、新規作成だけに使う。オプション `Title` と値 `Default Title` を指定して既定のバリエーション1つの商品にし、`status: ACTIVE`、在庫の追跡なし、配送が必要、販売チャネルには非公開とする。非公開の商品も `orderCreate` の明細に使える。
4. **画像処理の確認**: `productSet` の応答だけでは画像の処理完了とみなさない。商品のメディアを3秒間隔で最大60秒照会し、`READY` を成功、`FAILED` を失敗、時間内に決まらないものを時間切れとして区別する。商品が見つからない場合は確認を打ち切り、結果不明として扱う。いずれも商品GIDは残し、生成履歴から削除できる。

価格は確認時の通貨と一緒に保存し、実行時にストアの通貨が変わっていれば `product_currency` で停止する。結果不明の商品は、実行ごとの識別タグが一致する1件を照合する。

[stagedUploadsCreate](https://shopify.dev/docs/api/admin-graphql/2026-07/mutations/stagedUploadsCreate)・[productSet](https://shopify.dev/docs/api/admin-graphql/2026-07/mutations/productSet)・[@napi-rs/canvas](https://github.com/Brooooooklyn/canvas)

## 注文生成

画面は `/app/orders`、処理は `app/services/order-generation.server.ts`、Shopifyへの書き込みは `app/services/shopify/order-write.server.ts` に置く。入力の検証は画面とサーバーで共有し、Actionは確定した内容をShopifyから再取得した値と照合してからジョブに保存する。再開時は保存した内容を使う。

### 注文の作成

`orderCreate` には常に次の値を渡す。

| 入力 | 値 | 理由 |
|---|---|---|
| `test` | `true` | テスト注文として作成し、削除時の確認にも使う |
| `financialStatus` | `PENDING` | 決済取引を作らない |
| `inventoryBehaviour` | `BYPASS` | 在庫を引き当てない |
| `sendReceipt` / `sendFulfillmentReceipt` | `false` | 通知を送らない |
| `customer.toAssociate.id` | 割り当てたテスト顧客 | 既存の顧客に関連付ける |
| `tags` | `testdata-jp`、注文ごとの識別タグ、引き継いだタグ | 照合と識別に使う |

- 開発ストアの `orderCreate` は毎分5件までのため、1回の実行を1〜5件とし、同じストアでは15秒以上空けて送信する。最後の試行時刻はDBから読むので、別のジョブや再起動後にも適用される。[作成上限](https://shopify.dev/docs/api/admin-graphql/2026-07/mutations/orderCreate)
- 識別タグは、ハイフンを除いた実行IDと連番を含む39文字とする。Shopifyの注文タグの上限は55文字。結果不明の注文は、`test` とこのタグで照合する。[注文タグの仕様](https://help.shopify.com/en/manual/shopify-admin/productivity-tools/using-tags)
- `priceSet` を省略し、価格はバリエーションの作成時点の価格とする。
- `sourceName` は指定しない。管理画面のチャネルにはアプリ名が表示される。
- Shopifyが拒否した場合は、エラーコードと既知の入力項目名だけをDBに保存する。理由の本文はプロセスのメモリに最大10分保持して対象ストアの画面に表示し、DBやログには残さない。
- テスト注文でも、Webhook、Shopify Flow、外部アプリの処理は動作し得る。アプリからは防げないため、確認ダイアログで連携先の設定の確認を促す。[注文入力](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/OrderCreateOrderInput)・[通知と在庫の設定](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/OrderCreateOptionsInput)

### テスト顧客の選択と割り当て

注文に使えるのは、住所まで登録済みで削除していない生成済み顧客と、テスト用に登録した既存顧客に限る。

**検索**: 顧客選択ダイアログは、読み取り専用のAction（`/app/orders/customers`）を使う。検索語をURLやアクセスログに残さないようPOSTで送り、氏名・メールアドレス・検索語は保存しない。

| 検索対象 | 方法 |
|---|---|
| テスト顧客（`target`） | 登録した既存顧客、生成済み顧客の順のID一覧を `nodes` で100件ずつ読み、氏名とメールアドレスの部分一致をサーバーで判定する。20人ずつ返し、カーソルは一覧上の位置とする |
| 通常顧客（`normal`） | Shopifyの顧客検索から、生成記録のある顧客と登録済みの顧客を除く。検索条件では除外できないため、20人に達するまで最大5ページ読む |
| すべて（`all`） | Shopifyの顧客検索を20人ずつ返し、利用できない顧客は選択不可で表示する |

- `target` の一覧は毎回DBから作るため、読み込みの間に顧客が増減すると位置がずれ、重複や読み飛ばしが起こり得る。重複は画面で除き、読み飛ばしは検索し直して解消する。生成済み顧客が多いほど検索に時間がかかる。
- `normal` はページの途中で打ち切らず、最後に読んだページのカーソルを返すため、読み飛ばしは起こらない。

**指定した場合**: Actionとワーカーの両方で、利用できる顧客かを確認し、全件をその顧客に割り当てる。ワーカーは各注文の作成直前にも記録を確認し、登録の解除などで使えなくなれば `selected_customer` で停止して、別の顧客に置き換えない。Shopify上に顧客が存在するかは実行・再開の開始時にだけ確認するため、実行中に顧客が削除されると、残りの注文はそのまま `orderCreate` に送られる。

**指定しない場合**: 生成済み顧客だけをランダムな順に並べ、存在を50件ずつ確認しながら、注文ごとに別の顧客を割り当てる。足りなければ一巡した後に重複して使う。割り当ては `generated_order.customerId` に保存し、再開時は利用可能な顧客を引き継ぐ。配送先が顧客の住所の場合は、既定の住所がある顧客だけを候補にする。候補がなければ `missing_customer` または `customer_address` で停止する。

### 商品バリエーションと数量

**検索**: 商品追加ダイアログは、読み取り専用のAction（`/app/orders/products`、POST）で `productVariants` を新しい順に25件ずつ照会する。

- 検索語は、検索構文の演算子として解釈されないよう二重引用符で囲む。ギフトカードは検索条件と応答の両方で除く。
- テスト商品は、同じストアの `generated_product` に記録があり、削除していない商品とする。タグでは判定しない。「テスト商品」の絞り込みでは新しい順に最大250件の商品IDを検索条件に指定し、それより古いものは「すべての商品」で見つける。
- 絞り込みで該当が少ないページがあるため、1回の操作で最大4ページを、25件に達するまで読む。

**確認と実行**: 明細は50行、数量は999までとする。Shopifyの資料に上限の記載がないため、アプリ側で決めた値である（`app/order-products.ts`）。Actionは確認した明細のバリエーションを再取得し、存在、単価、通貨、テスト商品の区別、配送の要否が確認時と一致しなければ409で拒否する。ワーカーは各注文の作成直前に同じ確認を行い、`line_item_unavailable` または `line_item_changed` で停止する。別の商品や条件には置き換えない。

商品名・SKUは個人情報ではないため、アンインストール時の消去対象にしない。

検索の応答の扱いは、商品と顧客の検索で共通とする。続きの読み込みには、結果と一緒に保持した検索条件とカーソルを使い、入力中の条件とは組み合わせない。同じ条件の続きだけを一覧に追加し、それ以外の応答は置き換える。

[productVariants](https://shopify.dev/docs/api/admin-graphql/2026-07/queries/productVariants)・[検索構文](https://shopify.dev/docs/api/usage/search-syntax)

### 注文日時

画面は日付と時・分を日本時間（UTC+9）として送る。Actionは存在しない日時と未来の日時を拒否し、`generation_job.processedAt` に保存する。未指定の場合は `processedAt` を省略し、作成時の日時とする。

Shopify上の作成日時 `createdAt` は指定できず、常に実際の作成日時になる。60日の参照範囲は `createdAt` を基準とするため、60日より前の注文日時も許可し、過去の下限は設けない。

### 配送先と配送方法

**配送の要否**: `orderCreate` の明細の `requiresShipping` は、省略すると `false` になり、バリエーションの設定を引き継がない。このため、新規作成ではバリエーションの `inventoryItem.requiresShipping`、複製では元の明細の値を、明細ごとに渡す。配送が必要な明細が1つでもあれば、配送先の指定を必須とする。[明細の入力](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/OrderCreateLineItemInput)

**配送先**: `generation_job.shippingAddress` に種類だけを保存する。

- `customer`: 割り当てた顧客の氏名と既定の住所を、実行時に照会して渡す。
- `generated`: 郵便番号と市区町村・町域が対応する10地域から注文ごとに1つを選び、架空の氏名と「（テスト用・配送不可）」付きの住所行を渡す。都道府県は `provinceCode`（例: `JP-13`）で指定する。

**既定の住所の復元**: Shopifyは、注文の配送先を顧客の住所録に追加し、既定の住所にする。`generated` では次のとおり元に戻す。

1. 顧客ごとに、最初の注文の前に既定の住所のIDを `generation_job.restoreAddress` に保存する。再開時も保存した値を使い、生成した住所を元の住所と取り違えない。
2. 実行の終了時に `customerUpdateDefaultAddress` で全顧客分を戻す。1人の失敗で残りを止めない。例外で終了する場合も試みるが、認証・権限の失敗と、アンインストールなどでジョブが停止済みの場合は行わない。
3. 戻せなかった顧客は `restored: false` のまま残し、ほかに停止理由がなければ `address_restore` で終える。画面にその旨を表示し、再開すると戻す処理だけでも再試行する。

次の点は元に戻せないため、画面で明示する。

- 生成した住所は顧客の住所録に残る。
- 元々既定の住所がない顧客は、生成した住所が既定の住所のまま残る。Admin APIには未設定に戻す操作がない。注文が作成済みか結果不明の場合に警告する。
- 氏名が未設定の顧客には、Shopifyが配送先の架空の氏名を設定する。氏名がある顧客の氏名は変わらない。この動作はShopifyの資料に記載がなく、開発ストアでの観察による。

**配送方法**: 新規作成でだけ指定できる。`/app/orders/shipping` のLoaderが、日本向けの、ストアの通貨の有効な固定料金を返す。Actionは配送方法のIDだけを受け取り、名前と料金は再取得した値を保存する。読み取り元は `shop.features.marketDrivenShipping` で決める。判定できない場合は、`deliveryProfiles` が古い内容を返す可能性があるため、従来の方式とみなさず取得エラーにする。

- 従来の方式: `deliveryProfiles` から、日本または「その他の地域」向けの料金を読む。運送会社の計算料金は金額が決まらないため除く。照会コストを抑えるため、プロファイル5件・ゾーン10件・配送方法10件までを読む。
- マーケット主導の配送（#134）: 有効な地域マーケットのうち、日本全体を含むもの（すべての地域を対象とするものを含む）から、最も限定的なもの（ほかの候補の親でないもの）を選ぶ。`delivery.shipping` が `null` の場合だけ `parentMarkets` をたどり、最初に見つかった設定を使う。配送が無効なマーケットは、親をたどらず配送方法なしとする。選んだマーケットの `DeliveryFlatRateOptionDefinition` の料金（`rateGroups`）を、料金ごとの選択肢にする。
  - `parentMarkets` が `2026-10` 以降にしかないため、マーケットの照会だけ `apiVersion` で `2026-10` を指定する。
  - 適用するマーケットや継承元が1つに決まらない場合は、取得エラーにする。Shopifyは、配送先が複数のマーケットに該当する場合や複数の親から継承する場合に、[それぞれの配送オプションを合わせて表示する](https://help.shopify.com/en/manual/fulfillment/setup/shipping-options/understanding-shipping-options-by-market#inherited-and-customized-shipping-options)が、合成には対応しない。この場合も、配送方法を指定しない注文は生成できる。
  - マーケットが50件を超える場合と、地域が250件を超えて日本の有無を確認できない場合は、誤った設定を選ばないよう取得エラーにする。配送の選択肢は20件、選択肢ごとの料金は10件までを読む。
  - 対象外: 複数のマーケットの配送オプションの合成、一部の都道府県だけのマーケット、重量・金額で変わる料金、運送会社の計算料金、アプリが提供する料金、送料無料になる注文金額、商品・発送元の条件の判定。

どちらの方式でも、チェックアウトの料金と異なり得る。

[配送プロファイル](https://shopify.dev/docs/api/admin-graphql/2026-07/queries/deliveryProfiles)・[マーケット主導の配送への移行](https://shopify.dev/docs/apps/build/orders-fulfillment/market-driven-shipping/upgrade-your-app)・[マーケットの継承](https://shopify.dev/docs/apps/build/markets/market-inheritance)・[既定住所の変更](https://shopify.dev/docs/api/admin-graphql/2026-07/mutations/customerUpdateDefaultAddress)

### 追加項目・注文メモ

検証は `app/order-inputs.ts`、入力部品は `app/components/order-inputs.tsx` に置き、新規作成と複製で共用する。追加項目は50件、項目名255文字、値5,000文字まで、注文メモは5,000文字までとする。追加項目の上限はShopifyの資料に記載がないため、ジョブの保存量を抑えるアプリ側の値である。空の一覧と空白だけの注文メモは、保存も送信もしない。

### 既存注文の複製

`/app/orders/source` のAction（読み取り専用）が、注文番号が完全に一致する1件を返す。`#` を省略した入力は、`#` 付きと入力どおりの両方で検索する。元注文の顧客、住所、割引、送料、取引は照会しない。

- Actionはクライアントから複製元の注文IDを受け取り、認証済みストアで注文を再取得して明細を組み立てる。明細にはバリエーションID・数量・配送の要否を保存し、複製元の注文番号・価格は保存しない。複製元の注文IDと顧客IDは、顧客データの開示・消去の対象を特定するためだけにジョブに保存し、クライアントには顧客IDを返さない。
- 明細は100件まで読み、それを超える注文は複製できない。ギフトカードと、バリエーションがない明細は除く。
- 追加項目と注文メモは複製元の値を入力欄に読み込み、ユーザーが確認した最終の値を使う。複製元を切り替えると、引き継ぎの選択を初期状態に戻す（`initialDuplicateInputs`）。
- タグは、複製元を再取得した値が確認時と一致する場合だけ保存し、異なれば409で拒否する。管理用タグ（`testdata-jp`、`testdata-jp-` または `tdjp-` で始まるもの）は引き継がない。引き継ぐと、別の実行の識別タグを持つ注文ができ、結果不明の注文の照合を誤るためである。

### メタフィールドの引き継ぎ

複製元の注文から250件まで読み、`namespace`・`key`・`type`・`value` を新しい注文に渡す。`write_orders` の範囲で読み書きできる。定義がない値の書き込みには `type` が必要なため、複製元の `type` を保存する。

次のものは引き継がず、理由とともに画面に表示する。

| 理由 | 対象 |
|---|---|
| `other_app` | `app--` で始まる名前空間。アプリ専用の名前空間は、このアプリ自身のものも含めてこの形で返る |
| `reference` | 顧客・会社・注文への参照型と、その `list.` 型 |
| `too_many` | 250件を超える場合の全件 |

読み取り権限のない他アプリのメタフィールドは、照会結果に含まれない。

値の編集と除外は `app/order-inputs.ts` の `metafieldValueProblem` と `confirmMetafields` で検証し、画面とActionで共有する。

- 複製元と同じ値は検証しない。変更した値は型ごとの形式と長さ（`json` は128KB、それ以外は65,536文字）を検証する。
- Actionは複製元を再取得して照合する。名前空間とキーの重複と、不正な値は400、対象にない項目、型の不一致、編集できない型の値の変更は409で拒否する。
- 編集できる型は、複製元の値が検索後に変わっても、画面で確定した値を使う。
- 実行結果には `名前空間.キー` だけを表示し、値は返さない。

`orderCreate` はメタフィールドの定義も検証し、違反する値が1件でもあれば注文全体を拒否する。定義を後から作成・変更した場合、複製元に違反する値が残っていることがある。

[メタフィールドの入力](https://shopify.dev/docs/api/admin-graphql/2026-07/input-objects/MetafieldInput)・[データ型](https://shopify.dev/docs/apps/build/metafields/list-of-data-types)・[上限](https://shopify.dev/docs/apps/build/metafields/metafield-limits)

## テスト顧客の登録

既存顧客を注文の生成先として登録する。`test_customer` にはストア・顧客GID・登録日時だけを保存し、Shopifyのタグやメタフィールドは書き換えない。`generated_customer` には追加しないため、削除対象にも自動選択の候補にもならない。

- **検索**: `/app/test-customers/search`（読み取り専用、POST）でShopifyの `customers` を照会する。入力を正規化・小文字化し、特殊文字をエスケープした最大5語の前方一致とする。小文字化により `AND`・`OR`・`NOT` は演算子として解釈されない。空欄の場合は新しい順に表示する。
- **登録**: `/app/test-customers` のActionで行う。開発ストアであること、確認済みの送信（`confirmed=true`）であること、アプリが生成した顧客でないこと、認証済みストアに存在することを確認する。注文生成の顧客選択ダイアログからも同じActionを呼ぶ。
- **解除**: 登録の行だけを削除し、Shopifyには書き込まない。

登録済みの顧客の氏名とメールアドレスは、表示のたびにShopifyから読む。[customers](https://shopify.dev/docs/api/admin-graphql/2026-07/queries/customers)

## 生成履歴

### 一覧と詳細

一覧は、認証済みストアの実行を最新の受付日時順に20件ずつ表示する。DBの記録と集計だけを使い、開発ストアの判定以外ではShopifyを照会しない。表示中のページに実行待ち・処理中の記録がある間は、約1.5秒ごとに更新する。ページ外の実行中ジョブは更新の判定に含めない。

詳細ダイアログは `/app/history/details` から、停止理由、生成条件、対象ごとの状態、削除計画を取得する。対象の表示に使う注文番号・氏名・メールアドレス・現在の商品名は、ダイアログを開いたときと実行が終わったときにだけShopifyから100件ずつ照会し、照会した値をDBに保存しない。取得できない対象はIDで表示する。

生成条件に表示する商品名は、これとは別に、ジョブに保存した確定時の値を使う。商品生成では `generation_job.productTitle`、商品を選んだ注文生成では `generation_job.lineItems` の表示名である。Shopifyで商品名を変更しても、保存した値は変わらない。

### 削除

個別削除と一括削除は、同じActionとサーバー処理（`app/services/generated-data-cleanup.server.ts`）を使う。削除できるのは、処理中でない実行の、記録済みで未削除の対象に限る。

1. 画面は、確認を開いた時点の実行ID・件数・確認用ハッシュを固定し、表示と送信の両方に使う。ハッシュは、ストア・実行ID・種別と、対象ごとの位置・ID・削除状態から作る。
2. サーバーは全実行の削除計画を再計算し、1件でもハッシュが一致しなければ、Shopifyを照会せずに全体を拒否する。
3. 注文→顧客→商品の順に、実行ごとに対象を照会してから削除する。注文を先に削除することで、その顧客も同じ操作で削除できる。
4. 対象ごとに、送信前に結果不明を記録し、応答の後に結果を保存する。1件の拒否や結果不明では止めず、再認証が必要な失敗では止める。

| 種別 | 削除の条件 |
|---|---|
| 注文 | `test` が `true` |
| 顧客 | アプリの記録に、残っている可能性のある注文がなく、Shopifyの `canDelete` が `true` |
| 商品 | 記録済みの商品が存在すること。注文で使われていても商品だけを削除する |

- 顧客は、送信の直前に、同じストアの注文の記録（`generated_order`）を確認する（#128）。注文IDがあるか作成結果が不明（`creating`）で、削除済み（`deleted`・`absent`）でない注文が1件でもあれば、削除を送らずに `blocked` とする。未実行・作成失敗で注文IDのない注文は妨げにしない。
  - 検証環境で、テスト注文が残る顧客の削除をShopifyが受け付けたためである。続いて届く `customers/redact` で注文の記録も消え、注文をアプリから削除できなくなる。公式資料では[エラーになる](https://shopify.dev/docs/api/admin-graphql/2026-10/mutations/customerDelete)とされ、受け付けられた理由は未確定である。
  - `canDelete` は、アプリ以外で作られた注文がある顧客のために確認する。顧客を記録していない古い注文は、この確認でしか判定できない。
  - 注文の結果が不明のまま確定できない場合、その顧客はアプリからは削除できない。Shopify管理画面で注文を確認し、注文、顧客の順に削除する。
- 照会で対象が存在しなければ削除済みとする。ただし60日を過ぎた注文は、存在しても見えない可能性があるため、結果不明とする。
- 商品を削除すると、アプリが登録した画像もShopifyが削除する。注文には明細の商品名と数量が残る。
- `orderDelete` には、アプリの `write_orders` に加えて、実行ユーザーの `delete_orders` 権限が必要となる。[注文削除](https://shopify.dev/docs/api/admin-graphql/2026-07/mutations/orderDelete)
- 同じストアの削除は直列化する。生成ジョブの実行中は削除を受け付けず、削除中のストアの生成ジョブはキューで待たせる。
- 削除済み・結果不明の顧客は、注文生成と住所登録の対象から外す。

実行単位の削除画面（`/app/history/cleanup`）も残しているが、一覧からのリンクはない。

## SQLiteとDrizzle

`better-sqlite3` とDrizzle ORMを使用し、セッション保存にはShopify公式の `DrizzleSessionStorageSQLite` を使う。[初期化と復旧](development.md#sqliteの初期化と復旧)

- アダプター `6.0.5` が対応するDrizzle ORMは `^0.44.7` または `^0.45.0` のため、更新時は対応範囲を確認する。[公式アダプター](https://github.com/Shopify/shopify-app-js/tree/main/packages/apps/session-storage/shopify-app-session-storage-drizzle)
- Node.js標準の `node:sqlite` は、Drizzle ORM 1.0系が必要で、アダプターの対応範囲から外れるため使用しない。
- 単一プロセスでの利用を前提とする。複数プロセスから書き込む構成に変える場合は、WAL、`busy_timeout`、短いトランザクションを含めてロック競合を確認する。[開発環境とDocker](development.md#開発環境とdocker)

## ホスティング

MVPの検証環境は、Fly.ioの東京リージョン（`nrt`）で、共有CPU・512MBのMachineを1台使用する。1GBのFly Volumeを `/data` にマウントし、SQLiteを `/data/app.sqlite` に保存する。HTTPSと公開URLはFly.ioの機能を利用する。

- HTTP通信がないときは自動停止し、次のリクエストで起動する。途中で止まったジョブは起動時に回復する。
- Volumeは複数のMachineで共有できないため、Machineは1台に限る。
- マイグレーションは、Volumeをマウントしたアプリの起動時に実行する。`release_command` ではVolumeを使えない。
- シークレットはFly Secretsで管理し、Gitに保存しない。
- 定期バックアップは設定していない。DBを失った場合は新規DBを作成して再認証する。単一Machineの障害やデプロイ中の停止は許容する。

公開用環境は未構築で、構成のひな形とバックアップ・復元・監視の手順を[公開用環境の構築と運用](production.md)に記載する。検証環境の運用手順と料金の前提は[Fly.io MVP検証環境](development.md#flyio-mvp検証環境)を参照する。
