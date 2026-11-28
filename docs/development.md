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
npm run dev:wsl
```

既に依存関係を導入済みなら毎回npm ciは不要。開発サーバーの起動には対象のShopifyアプリと開発ストアへのアクセス権が必要。

初期確認に使用した開発ストアでは、公式テンプレートの表示、商品生成（Yellow Snowboard）、Webhook受信を確認した。テンプレートの生成時点で初回コミット `5e2c919` を作成し、mainにpush済み。

### WSL1のトンネル問題

標準の `shopify app dev` ではCloudflare Tunnelの起動に失敗した。詳細ログに `quic: transport closed: invalid IPTOS size` が出力された。HTTP/2指定により起動に成功したため、WSL1では上記のコマンドを使用する。WSL2移行やOS設定変更は現時点で不要。

`npm run dev:wsl` は `TUNNEL_TRANSPORT_PROTOCOL=http2 shopify app dev` を実行する。通常の起動には `npm run dev` を使う。

### ブラウザ

CLIの `p` はWindowsの意図しないブラウザを開くことがある。開発用ブラウザで対象ストアのShopify管理画面を開き、アプリ一覧からTestData JPを選択する。管理画面のアプリURLをブックマークしてもよい。Cloudflareの一時URLを固定値として保存しない。Windows既定ブラウザの変更は不要。

### 停止と確認

CLIで `q` または `Ctrl+C` を押し、`git status` を確認する。開発時に作成されたサンプル商品はストアに残り得る。

## Git運用

リポジトリは `git@github.com:yanoryuichi/shopify-test-data-jp.git`。初期はPrivateで運用。既存のSSH接続で認証できることを確認済み。ローカルのコミット情報は設定済み。個人のメールアドレスや他アカウントの情報を資料に記載する必要はない。

`main` はリリース用の安定版、`develop` は開発の基点とする。作業内容に応じて `feature/*`、`fix/*`、`docs/*`、`chore/*`、`refactor/*` などを `develop` から作成する。PRのマージ先は原則 `develop` とし、`main` へのマージはリリース時に行う。

コミットメッセージは英語で変更の目的を簡潔に記述する。ローカルに `develop` がない場合のブランチ作成手順は以下のとおり。

```bash
git fetch origin
git switch -c develop --track origin/develop
git switch -c chore/dev-setup
git status
git diff
```

ローカルに `develop` がある場合は、`git switch develop` と `git merge --ff-only origin/develop` で同期してから作業ブランチを作成する。

コミット前に差分、秘密情報、生成物を確認する。初回テンプレートに行末空白の警告が1件あるが、初期状態を保存する目的で未修正。

### GitHub Issuesによるタスク管理

個別の開発タスクはGitHub Issuesで管理する。ChatGPTで仕様・設計を検討してIssueを作成し、Codex CLIで実装・テストを行う。Codex CLIはGitHub CLI（`gh`）でIssueの本文と関連コメントを確認してから実装に着手する。Issueと既存の設計資料に矛盾がある場合は、ユーザーに確認する。

Issueには背景・目的、作業内容、完了条件、対象外、参照資料などを記載する。

作業ブランチ名に対応するIssue番号を含める。たとえばIssue #42の顧客生成なら `feature/42-customer-generator` とする。PR本文には対応するIssue番号（例 `#42`）、変更内容、テスト結果を記載する。

Issueの作成・編集・クローズ、コミット、push、PR作成、マージはユーザーの指示に従って行う。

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
