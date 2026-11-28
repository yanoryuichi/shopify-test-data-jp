# 開発ガイド

## 確認済みの環境

2026年11月の初期構築時点。

| 項目 | 値 |
|---|---|
| OS | WSL1 / Debian |
| Node.js | 26.13.1 |
| npm | 11.20.0 |
| Git | 2.39.5 |
| Shopify CLI | 5.1.0 |
| GitHub CLI | 2.98.0（認証未設定、必須ではない） |
| React Router | 7.18.2 |
| React | package.jsonで ^18.3.1 |
| TypeScript | package.jsonで ^5.9.3 |
| Prisma | 実行ログで6.19.3 |

実際の依存バージョンはpackage-lock.jsonを正とする。現在の公式テンプレートのNode.js要件は >=22.12。Node.jsの変更や依存関係の一括更新は必要性を確認してから行う。

## ローカル起動

リポジトリのルートで実行する。

```bash
npm ci
TUNNEL_TRANSPORT_PROTOCOL=http2 shopify app dev
```

既に依存関係を導入済みなら毎回npm ciは不要。開発サーバーの起動には対象のShopifyアプリと開発ストアへのアクセス権が必要。

初期確認に使用した開発ストアでは、公式テンプレートの表示、商品生成（Yellow Snowboard）、Webhook受信を確認した。テンプレートの生成時点で初回コミット `5e2c919` を作成し、mainにpush済み。

### WSL1のトンネル問題

標準の `shopify app dev` ではCloudflare Tunnelの起動に失敗した。詳細ログに `quic: transport closed: invalid IPTOS size` が出力された。HTTP/2指定により起動に成功したため、WSL1では上記のコマンドを使用する。WSL2移行やOS設定変更は現時点で不要。

将来的に `package.json` の `dev:wsl` スクリプトを追加する案:

```json
{
  "dev:wsl": "TUNNEL_TRANSPORT_PROTOCOL=http2 shopify app dev"
}
```

現時点では未追加。通常の `dev` は維持する。

### ブラウザ

CLIの `p` はWindowsの意図しないブラウザを開くことがある。開発用ブラウザで対象ストアのShopify管理画面を開き、アプリ一覧からTestData JPを選択する。管理画面のアプリURLをブックマークしてもよい。Cloudflareの一時URLを固定値として保存しない。Windows既定ブラウザの変更は不要。

### 停止と確認

CLIで `q` または `Ctrl+C` を押し、`git status` を確認する。開発時に作成されたサンプル商品はストアに残り得る。

## Git運用

リポジトリ: `git@github.com:yanoryuichi/shopify-test-data-jp.git`。初期はPrivateで運用。mainが初期ブランチ。既存のSSH接続で認証できることを確認済み。ローカルのコミット情報は設定済み。個人のメールアドレスや他アカウントの情報を資料に記載する必要はない。

変更は機能単位のブランチとコミットに分け、PRで差分をレビューする方針（運用の詳細は未確定）。コミットメッセージは英語で変更の目的を簡潔に記述する。例:

```bash
git switch -c docs/project-guidelines
git status
git diff
```

コミット前に差分、秘密情報、生成物を確認する。初回テンプレートに行末空白の警告が1件あるが、初期状態を保存する目的で未修正。

## コーディングとテスト

- TypeScriptの型を活用し、不要なanyや型アサーションを避ける。
- サーバー専用コードは `.server.ts` 等で明確に分け、認証情報がクライアントに混入しないようにする。
- 外部入力をValibotで検証する（導入後）。HTMLフォーム由来の文字列を数値へ変換する際は欠損・空文字・不正値を扱う。
- 生成ロジックは純粋関数に近づけ、乱数シードを使った再現性を検討する。
- Shopify APIアクセスはサービスに集約し、GraphQL errorsとuserErrors、通信失敗を区別する。
- UIは日本語、コード識別子は英語を基本とする。ESLintとPrettierの既存設定は当面維持する。

テンプレートの既存チェック:

```bash
npm run lint
npm run typecheck
npm run build
```

Vitest導入後に単体テストを追加する。生成件数・境界値・架空メール・ストア分離・ジョブ排他・部分失敗・削除対象制限をテストする。実際のShopify APIを変更する結合テストは専用開発ストアに限定し、対象・副作用を確認する。

## Shopify公式資料・AI開発

- https://shopify.dev/docs/api/shopify-app-react-router/latest
- https://shopify.dev/docs/api/admin-graphql
- https://shopify.dev/docs/apps/build/cli-for-apps/networking-options
- https://shopify.dev/docs/apps/build/ai-toolkit
- https://github.com/Shopify/shopify-app-template-react-router

公式テンプレートのAGENTS.mdにあるShopify AI Toolkit利用指示を維持する。Codex CLIを中心に開発し、CLAUDE.mdは `@AGENTS.md` の参照を維持する。エージェントホストへのツール導入はユーザーの事前承認を得る。認証情報はコミットしない。

## ドキュメント管理

READMEは概要と起動手順、AGENTS.mdはエージェントの指示、requirements.mdは仕様、architecture.mdは設計、development.mdは開発方法、roadmap.mdは進捗を記載する。仕様変更時は該当資料を更新する。既存のCHANGELOG.mdは公式テンプレート由来のため後日整理する。元のREADMEはGitの初回コミットから参照できる。
