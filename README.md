# TestData JP

日本のShopifyストア向けのテストデータ生成アプリです。現在は開発初期段階であり、テストデータ生成機能は未実装です。

## 開発理念

**開発環境には、開発環境のためのデータを。**

ECサイトの開発やテストにおいて、実際の運用に近いデータを用意することは、品質の向上や開発効率化につながります。しかし、そのようなデータを一から作成するには、時間と手間がかかります。

TestData JPは、日本のECサイトに適したリアルなダミーデータを生成することで、実在する顧客の個人情報に依存しない開発・テスト環境の構築を支援します。

個人情報保護と開発効率の両立を目指し、開発環境専用のデータを活用する開発文化を推進します。

## 想定ユーザー・機能

対象は日本のShopify開発者、EC制作会社、テスト担当者です。初期リリースでは日本向けの顧客・注文データ生成、生成履歴、生成したデータの削除を目指します。商品生成や注文分布の詳細設定は後続候補です。

## 技術スタック

| 分類 | 採用方針 | 現状 |
|---|---|---|
| 言語・実行環境 | TypeScript / Node.js | 導入済み |
| フレームワーク | React Router v7 Framework Mode / React / Vite | 導入済み |
| UI・認証 | Polaris Web Components / App Bridge / Shopify公式SDK | 動作確認済み |
| 通信 | Loader / Action、Admin GraphQL API、Webhook | テンプレートで動作確認済み |
| DB | SQLite | 起動前にマイグレーションで初期化 |
| ORM | Drizzle ORM / Drizzle Kit | セッション保存に使用 |
| DBドライバー | better-sqlite3 | セッション保存に使用 |
| 検証・生成・テスト | Valibot / Faker.js / Vitest | 未導入 |
| 品質管理 | ESLint / Prettier | テンプレートに含まれる |
| インフラ | Fly.io / Fly Volume / Docker | 未構築（Dockerfileは存在） |
| CI/CD | GitHub Actions | 未構築 |

## ローカル開発

Node.js、npm、Git、Shopify CLIが必要です。WSL1 Debianで動作確認した手順は以下です。

```bash
npm ci
npm run dev:wsl
```

`Ready, watching for changes in your app` が表示されたら、開発用ブラウザで対象開発ストアの管理画面を開き、アプリ一覧からTestData JPを選択します。終了はCLIの `q` または `Ctrl+C` です。WSL1向けの `npm run dev:wsl` はトンネルにHTTP/2を使用します。通常は `npm run dev` で起動できます。

開発起動時にDrizzleのマイグレーションを実行します。SQLiteの保存先と復旧手順は[開発ガイド](docs/development.md#sqliteの初期化と復旧)を参照してください。

## ドキュメント

- [要件定義](docs/requirements.md)
- [アーキテクチャ](docs/architecture.md)
- [開発ガイド](docs/development.md)
- [ロードマップ](docs/roadmap.md)
- [AIエージェント向け指示](AGENTS.md)

## 開発状況

公式React Routerテンプレートの初回コミット `5e2c919` を保存済みです。開発ストアで画面表示、サンプル商品生成、アンインストールWebhookの受信を確認済みです。顧客・注文生成や本番デプロイは未検証です。

## ライセンス

独自に開発したソースコードは [MIT License](LICENSE) で提供します。Shopify公式テンプレート、同梱フォントなど第三者の素材の著作権表示とライセンスは [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を参照してください。
