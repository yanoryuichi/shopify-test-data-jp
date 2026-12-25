# 環境構築ガイド

このリポジトリをクローンし、自分のShopifyアプリ登録と開発ストアでTestData JPをローカル起動する手順です。作者のアプリ登録、開発ストア、Fly.ioの環境は使用しません。

## 必要なもの

| 項目 | 内容 |
|---|---|
| Node.js | 26系（`package.json` の `engines.node`）。範囲外のバージョンでは `npm ci` が失敗します |
| Git | リポジトリの取得に使用 |
| Shopify CLI | `--client-id` と `--config` を併用できるバージョン。5.2.4で確認。[インストール方法](https://shopify.dev/docs/api/shopify-cli) |
| Shopifyのアカウント | [Dev Dashboard](https://dev.shopify.com/dashboard)でアプリと開発ストアを作成できる権限 |

動作を確認している環境はWSL1のDebianです。macOS、Windows（WSLなし）、WSL2での起動は未検証です。

## 1. アプリと開発ストアを用意する

1. Dev Dashboardの **Apps** で **Create app** を選び、**Start from Dev Dashboard** からアプリを作成します。[公式手順](https://shopify.dev/docs/apps/build/dev-dashboard/create-apps-using-dev-dashboard)
2. アプリの **Settings** で **Client ID** を控えます。Client secretを控える必要はありません。
3. **Stores** で **Create store** を選び、種類を **Dev** として開発ストアを作成します。[公式手順](https://shopify.dev/docs/apps/build/stores/development-stores)

このアプリは、サーバー側で開発ストアと確認できたストアでのみデータの表示・検索・生成・削除を実行します。

## 2. 保護対象顧客データへのアクセスを設定する

顧客と注文の生成に必要です。設定しない場合、顧客生成は「顧客データへのアクセスが拒否されました」と表示されて実行されません。

1. Dev Dashboardで対象アプリの **Settings → Access requests** を開き、**Protected customer data** の **Manage** を選びます。
2. **Customer data** を選び、使用理由を入力します。
3. フィールドは氏名（Name）、メール（Email）、住所（Address）を選び、使用理由を入力します。
4. **Data protection details** を入力して保存します。

開発ストアだけで使う場合、審査への提出は不要です。[保護対象顧客データの公式資料](https://shopify.dev/docs/apps/launch/protected-customer-data)

## 3. 取得して起動する

```bash
git clone https://github.com/yanoryuichi/shopify-test-data-jp.git
cd shopify-test-data-jp
npm ci
npm run dev -- --client-id <自分のClient ID>
```

WSL1では、トンネルにHTTP/2を使う次のコマンドで起動します。

```bash
npm run dev:wsl -- --client-id <自分のClient ID>
```

初回はブラウザでShopifyへのログインを求められます。続いて、作成した開発ストアを選択します。`Ready, watching for changes in your app` と表示されたら、開発ストアの管理画面のアプリ一覧からアプリを開きます。終了は `q` または `Ctrl+C` です。

`shopify.app.local.toml` の `client_id` は作者のアプリのものです。`--client-id` は起動時の対象アプリだけを切り替え、スコープとWebhookの設定は `shopify.app.local.toml` の内容を使います。ファイルを編集する必要はありません。毎回の指定を省くには、シェルで `export SHOPIFY_FLAG_CLIENT_ID=<自分のClient ID>` を設定します。

開発プレビューを解除するには、`npm run dev:clean -- --client-id <自分のClient ID>` を実行します。

## 4. 動作を確認する

1. アプリの画面が管理画面内に表示されることを確認します。
2. 顧客を1件生成し、結果が表示されることを確認します。
3. 生成履歴から、その実行で生成したデータを削除します。

## データベース

SQLiteを使用します。`npm run dev` はアプリの起動前に `npm run setup` を実行し、`data/app.sqlite` の作成とマイグレーションを行うため、通常は手動の初期化は不要です。単独で実行する場合は次のとおりです。

```bash
npm run setup
```

DBにはアクセストークンが保存されます。`data/` はGitの管理対象外です。共有やコミットをしないでください。復旧方法は[開発ガイド](development.md#sqliteの初期化と復旧)を参照してください。

## 環境変数

`npm run dev` での開発では、Shopify CLIが必要な値を渡すため、`.env` の作成は不要です。

| 変数 | 用途 | ローカル開発 | サーバーで直接起動する場合 |
|---|---|---|---|
| `SHOPIFY_API_KEY` | アプリのClient ID | CLIが設定 | 必須 |
| `SHOPIFY_API_SECRET` | アプリのClient secret（秘密情報） | CLIが設定 | 必須 |
| `SHOPIFY_APP_URL` | アプリの公開URL | CLIが設定 | 必須。ビルド時と起動時の両方 |
| `SCOPES` | アクセススコープ（カンマ区切り） | CLIが設定 | 任意。スコープはアプリ設定で管理 |
| `SQLITE_DB_PATH` | SQLiteファイルの保存先 | 任意。既定は `data/app.sqlite` | 任意。Dockerイメージでは `/data/app.sqlite` |
| `SHOP_CUSTOM_DOMAIN` | 独自のストアドメインの許可 | 通常は不要 | 通常は不要 |
| `PORT` | 待ち受けポート | CLIが設定 | 任意。既定は3000 |

`SHOPIFY_APP_URL` のホストは、`react-router.config.ts` の `allowedActionOrigins` としてビルドに埋め込まれます。公開用のビルドでは `SHOPIFY_APP_URL=https://<公開ホスト> npm run build` のように指定してください。Dockerでは `--build-arg SHOPIFY_APP_URL=https://<公開ホスト>` で渡し、未指定の場合はビルドが失敗します。品質チェックだけが目的のビルドでは不要です。

Client secretをファイルに書いてコミットしたり、IssueやPRに貼り付けたりしないでください。

## 品質チェック

Shopifyの認証情報やストアは不要です。CIでも同じ内容を実行します。

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

WSL1などで `npm test` のワーカーが起動しない場合は、`npm test -- --pool=threads` を試してください。

## 設定ファイル

| ファイル | 用途 | 第三者の利用 |
|---|---|---|
| `shopify.app.local.toml` | ローカル開発用のアプリ設定 | `--client-id` を指定してそのまま使用 |
| `shopify.app.development.toml` | 作者のFly.io検証環境用のアプリ設定 | そのままでは使用できない |
| `fly.development.toml` | 作者のFly.io検証環境の構成 | そのままでは使用できない |
| `*.production.toml.example` | 公開用環境のひな形（未使用） | [公開用環境の構築と運用](production.md)を参照 |

`npm run deploy:shopify` と `npm run deploy:flyio` は作者の環境が対象です。自分のFly.io環境に公開する場合は、`fly.development.toml` の `app` と `[build.args]` の `SHOPIFY_APP_URL`、`shopify.app.development.toml` の `client_id`、`application_url`、`redirect_urls` を自分の値に変更してください。手順は[開発ガイド](development.md#flyio-mvp検証環境)が参考になりますが、第三者の環境でのデプロイは未検証です。

## うまくいかないとき

| 症状 | 確認すること |
|---|---|
| `npm ci` が `EBADENGINE` で失敗する | Node.jsが26系か確認する |
| アプリが見つからない、権限がないと表示される | `--client-id` に自分のClient IDを指定したか、そのアプリの組織のアカウントでログインしているか確認する |
| 顧客データへのアクセスが拒否される | [手順2](#2-保護対象顧客データへのアクセスを設定する)の設定を保存したか確認する |
| 「開発ストア専用のアプリです」と表示される、生成・削除が拒否される | 対象が開発ストアか確認する |
| 「ストアを確認できませんでした」と表示される | 時間をおいて「再試行」を押す。続く場合は、アプリを管理画面から開き直す |
| WSL1でトンネルの起動に失敗する | `npm run dev:wsl` を使う。[詳細](development.md#wsl1のトンネル問題) |
| 画面は表示されるが、生成・削除などの操作がHTTP 400で失敗する | ビルド時の `SHOPIFY_APP_URL` が公開URLと一致しているか確認する |
| 再起動後に画面がHTTP 530になる | CLIの `Ready` 表示を待ち、管理画面のアプリ一覧から開き直す |
