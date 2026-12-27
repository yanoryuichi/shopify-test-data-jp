# 開発ガイド

## 確認済みの環境

2026年12月21日に作者の開発環境で確認した値。

| 項目 | 値 |
|---|---|
| OS | WSL1 / Debian |
| Node.js | 26.14.0 |
| npm | 11.21.3 |
| Git | 2.39.5 |
| Shopify CLI | 5.2.4 |
| GitHub CLI | 2.98.0（Issue・PRの操作に使用。アプリの起動には不要） |

開発・実行環境はNode.js 26系を前提とする。`package.json` の `engines.node` は `^26.0.0`、Dockerのビルド・実行イメージは `node:26-alpine` を使用する。React Router、Drizzle ORMなどの依存パッケージのバージョンは `package.json` と `package-lock.json` を参照する。

## ローカル起動

作者のアプリ登録を使う場合の手順を示す。自分のアプリ登録で環境を構築する場合は[環境構築ガイド](setup.md)を参照する。

リポジトリのルートで実行する。

```bash
npm ci
npm run dev:wsl
```

既に依存関係を導入済みなら毎回npm ciは不要。開発サーバーの起動には対象のShopifyアプリと開発ストアへのアクセス権が必要。

開発用のnpm scriptsはローカル用の `shopify.app.local.toml` を `--config` で明示し、`npm run config:use` で切り替えた既定設定には依存しない。

| コマンド | 実行内容 |
| --- | --- |
| `npm run dev` | `shopify app dev --config local` |
| `npm run dev:wsl` | `dev` にWSL1向けのHTTP/2トンネル指定（`TUNNEL_TRANSPORT_PROTOCOL=http2`）を追加 |
| `npm run dev:clean` | `shopify app dev clean --config local` で開発ストアのプレビューを解除 |

`shopify.app.toml` と `fly.toml` は置かず、環境名を付けた設定ファイルだけを使う（[一覧](production.md#環境の構成)）。Shopify CLI 5.2.4で、名前付きのファイルだけの構成で `config validate`・`info`・`env show`・`versions list` が動作することを確認した。公式資料の例は `shopify.app.toml` を基本としているため、CLIの更新時は `npm run dev` で起動できることを確認する。`shopify app config link` は `shopify.app.toml` を作る場合があるため、`--file-name` で名前を指定する。

`shopify.app.local.toml` はローカル開発専用で、Shopifyにリリースしない。`application_url` と `redirect_urls` の `example.com` は仮の値で、`automatically_update_urls_on_dev = true` により開発プレビューではトンネルのURLに置き換わる。この設定をリリースすると、Shopify管理画面でアプリが開けなくなる（[復旧手順](#examplecomが表示された場合の復旧)）。

### SQLiteの初期化と復旧

開発時の保存先は `data/app.sqlite`、Dockerでは `/data/app.sqlite`。別のファイルを使う場合は、初期化と起動の両方に同じ `SQLITE_DB_PATH` を設定する。Shopify CLIからの開発起動とDockerコンテナはアプリの起動前に `npm run setup` を実行する。ビルド済みのアプリを `npm run start` で直接起動する場合は、先に `npm run setup` を実行する。

スキーマ変更時は `npm run db:generate -- --name <変更名>` で `drizzle/` のマイグレーションを生成し、SQLとスナップショットを確認する。`npm run setup` は未適用のマイグレーションを実行する。Dockerでデータを永続化する場合は `/data` に書き込み可能なボリュームをマウントする。

新規開発環境では、初回認証で新しいDBにセッションを作る。初期化に失敗して保存すべきデータがない場合は、アプリを停止し、別のファイルを `SQLITE_DB_PATH` に指定して初期化した後、管理画面でアプリを開く。保持すべきデータがある場合は、アプリとDBに接続する処理を停止し、整合性のあるバックアップを別のパスに復元する。そのファイルにマイグレーションを適用して起動と認証を確認し、切り戻しに備えて元ファイルを保管する。DBとバックアップはトークンを含むためアクセスを制限する。

## Fly.io MVP検証環境

開発用の検証環境として、Fly.ioの `personal` 組織にある `testdata-jp-mvp` を使用する。構成は東京リージョン（`nrt`）、共有CPU・512MBのMachine 1台、1GBのVolume。アプリ名を変更する場合は `fly.development.toml` のアプリ名と `shopify.app.development.toml` のアプリURL・認証リダイレクトURLを合わせる。既存のShopifyアプリ登録（同一のclient_id）と開発ストアを共用する。24時間稼働の参考見積もりは30日で約5米ドル。自動停止を有効にするためCPU・RAMは稼働時間に応じて課金される。Volume、停止中のルートファイルシステム、通信量は別途料金に反映される。実際の請求は組織のプランと使用量による。[Fly.ioの料金](https://docs.fly.io/about/pricing)

公開用環境は未構築で、構築・運用の手順は[公開用環境の構築と運用](production.md)に分けて記載する。無通信で停止している間は、期限切れデータの消去が動かない。開発用では期限内の消去を保証しないため、架空のデータだけを扱う。

`fly.toml` を置いていないため、`fly` コマンドでは `-a testdata-jp-mvp` または `--config fly.development.toml` を指定する。

### デプロイ用のnpm scripts

Shopify側の設定リリースとFly.ioへのアプリのデプロイは別の操作で、片方を実行してももう片方は更新されない。

| コマンド | 実行内容 | 更新対象 |
| --- | --- | --- |
| `npm run deploy:shopify` | `shopify app deploy --config development` | Shopifyのアプリ設定（URL、スコープ、Webhook）を `shopify.app.development.toml` からリリース |
| `npm run deploy:flyio` | `fly deploy --config fly.development.toml --remote-only --ha=false` | Fly.io上のアプリのコード |

- Shopify側へのリリースは必ず `npm run deploy:shopify` を使う。`--config` を指定しない `shopify app deploy` は、`shopify.app.toml` がないため通常は失敗するが、`npm run config:use` で切り替えた設定があると、その設定がリリースされ得る。[設定の明示は必須](production.md#環境の構成)とする。
- `deploy:shopify` の前に `shopify app config validate --config development` を実行し、対象のアプリと設定を確認する。デプロイ時に表示される変更の要約も確認してから承認する。
- スコープやWebhookを変更するときは、`shopify.app.local.toml`・`shopify.app.development.toml`・`shopify.app.production.toml.example` のすべてに反映し（一致をテストで確認している）、`shopify app config validate --config local` と `shopify app config validate --config development` で検証する。URL関連の値と `automatically_update_urls_on_dev` は環境ごとに異なるため揃えない。
- 同じアプリと開発ストアを共用するため、ローカルの開発プレビューが有効な間は、開発ストアではFly.io版ではなくプレビューが表示される。

### 初回デプロイとShopify設定

対象組織、アプリ名、料金、変更するShopify設定を提示し、承認された操作を実行する。

1. `fly apps create testdata-jp-mvp --org personal` でアプリを作成する。`fly.development.toml` のマウント設定により、初回デプロイで東京に `app_data` を作成する。
2. [Fly.ioの `testdata-jp-mvp` のSecrets画面](https://fly.io/apps/testdata-jp-mvp/secrets)を開く。既存のTestData JPのClient IDを `SHOPIFY_API_KEY`、Client secretを `SHOPIFY_API_SECRET`、`https://testdata-jp-mvp.fly.dev` を `SHOPIFY_APP_URL` として登録する。公開URLを変更するときは、ビルドに埋め込む `fly.development.toml` の `[build.args]` の値も揃える。認証情報はShopify Dev Dashboardの **Settings → Credentials** で確認する。稼働中のアプリで更新した場合は、Secrets画面で **Deploy Secrets** を選択して反映する。Shopifyのスコープはアプリ設定から管理する。[Shopifyの認証情報](https://shopify.dev/docs/apps/build/authentication-authorization/manage-credentials)・[Fly.ioのSecrets画面](https://community.fly.io/t/press-this-button-and-deploy-secrets-from-ui/26286)
3. リポジトリのルートで `npm run deploy:flyio` を実行する。`fly status -a testdata-jp-mvp` と `fly volumes list -a testdata-jp-mvp` でMachine 1台と `/data` 用のVolumeを確認し、`curl -fsS https://testdata-jp-mvp.fly.dev/healthz` で起動を確認する。各起動でマイグレーションが完了してからHTTPサーバーが起動する。
4. Shopify CLIで `shopify app config validate --config development` を実行し、対象のアプリ名と設定を確認する。`npm run deploy:shopify` で既存アプリにFly.io向け設定をリリースする。この操作はShopify側のURLとWebhook設定を更新する。スコープ・Webhook設定を変更する場合は、ローカル用の `shopify.app.local.toml` にも必要な変更を反映する。
5. 下記の[Fly.ioへの切り替え](#flyioへの切り替え)に従い、ローカルのプレビューを解除して管理画面で表示を確認する。

### Fly.ioへの切り替え

1. ローカル開発サーバーをCLIの `q` または `Ctrl+C` で停止する。
2. `npm run dev:clean` または開発ストアのDev Consoleでローカルのプレビューを解除する。[開発プレビューの解除](https://shopify.dev/docs/apps/build/cli-for-apps/test-apps-locally)
3. 承認された開発ストアの管理画面からアプリを開き、Fly.io上のTestData JPが表示され、認証が通ることを確認する。

開発に戻るときは `npm run dev` または `npm run dev:wsl` でプレビューを起動する。プレビューの起動中は開発ストアでローカル版が表示されるため、Fly.ioで確認するときは再び上記の手順で切り替える。

### example.comが表示された場合の復旧

Fly.io上のアプリは稼働しているのに、Shopify管理画面でアプリを開くとexample.comの案内が表示される場合は、ローカル用の `shopify.app.local.toml` の設定がリリースされたと考えられる。次の手順でFly.io向けの設定を再リリースする。

1. `curl -fsS https://testdata-jp-mvp.fly.dev/healthz` でFly.io上のアプリが稼働していることを確認する。
2. Dev Dashboardのバージョン履歴で、最新のアクティブなバージョンのアプリURLを確認する。
3. `shopify app config validate --config development` を実行してから `npm run deploy:shopify` でFly.io向けの設定を再リリースする。
4. ローカルのプレビューが残っている場合は `npm run dev:clean` で解除し、管理画面からアプリを開いて表示を確認する。

### 検証と復旧

- 生成した顧客・注文は生成した環境で削除する。Fly.ioの確認時は、生成・履歴表示・削除を済ませてからローカルに戻る。Webhookは承認された開発ストアの操作で確認する。
- 無通信で停止した後、管理画面を開いて自動起動し、再起動前の履歴が残ることを確認する。回復の確認時は、許可されたテストデータの生成中に `fly machine stop <Machine ID> -a testdata-jp-mvp` を実行し、再アクセス後に処理が回復することとShopify上で重複がないことを照合する。書き込み結果が不明だった対象の扱いは既存の回復処理に従う。
- バックアップ復元の確認は、実トークンを入れていない検証用DBで行う。`better-sqlite3` の `Database#backup` で検証用DBをバックアップし、別パスにコピーして `SQLITE_DB_PATH` を指定する。`npm run setup` と `PRAGMA integrity_check` を実行し、投入したセッション・生成履歴のテストレコードを読み出せることを確認する。
- 期限切れデータの消去の結果は、`fly logs --no-tail -a testdata-jp-mvp` の `Expired data erasure succeeded.` / `failed.` で確認する（[ログ](production.md#ログ)）。
- MVP検証環境では定期バックアップを設定しない。DBを失った場合は新規DBを初期化して再認証する。Shopifyに生成済みデータが残っている場合は、対象を確認して管理画面から片付ける。起動時のマイグレーションが失敗した場合は、ログと `SQLITE_DB_PATH` を確認し、移行を修正して再デプロイする。新規DBでの再開を選ぶ場合は `/data` 内の別パスを指定する。

### 顧客データの開示要求への対応

`customers/data_request` Webhookの要求は、アプリの運営者がCLIで確認し、手動で回答する。通知機能はないため、少なくとも週1回は `list` で確認し、早めに回答する。Machineの停止中は期限切れデータの自動消去も動かないため、この確認が期限管理を兼ねる。あわせて[監査ログ](protected-customer-data.md#監査ログ)を確認する。

| コマンド | 内容 |
|---|---|
| `npm run data-requests -- list` | 要求の状態と期限の一覧。どのコマンドも、実行時に[保持期間](protected-customer-data.md#保持期間)を過ぎたデータを消去する |
| `npm run data-requests -- show <ストア> <要求ID>` | 回答用のデータをJSONで出力。**個人情報を含む** |
| `npm run data-requests -- complete <ストア> <要求ID>` | 対応完了を記録し、顧客を特定する項目と隔離データを消去 |
| `npm run audit-log -- [日数] [ストア]` | 監査ログの表示（既定は直近7日） |

要求IDは `list` に表示されたものをそのまま使う。Shopifyの通知に要求IDがない場合は、`_webhook:` で始まるIDになる。

Fly.ioでは `fly ssh console -a <アプリ名>` で接続し、`/app` で実行する。

1. `list` で `open` の要求と `answerBy`（受信から30日）を確認する。期限を過ぎた要求は `open (overdue)` と表示される。`eraseBy` がある要求は、アンインストールまたは消去の通知も届いている。この日時を過ぎると未回答でも消去されるため、優先して対応する。
2. `show` で抽出する。出力は、アクセスを制限した暗号化環境（ディスクを暗号化した運営者のPCなど）でだけ扱う。`data` は現在の記録、`heldData` はアンインストールや消去の通知を受けて隔離したデータ。どちらも空なら、保持しているデータはない。顧客を特定する項目も空の要求は、ストアのデータを消去した後に届いたもので、保持データがない旨を回答する。
3. 内容を確認し、要求した顧客以外の個人情報が、注文メモなどの自由入力に含まれていれば除く。
4. 提供先がストア所有者本人であることを、認証済みのShopify管理画面での確認や、確認済みの連絡先への問い合わせで確かめる。要求への返信やメールの署名だけで判断しない。
   - 確認できた場合は、JSONを暗号化したファイルで直接提供し、パスワードは別の経路で伝える。Webhookの応答、GitHub、AIサービス、通常のログには載せない。保持データがない場合もその旨を回答する。
   - 確認できない場合はデータを提供しない。別の連絡先で確認を続け、`answerBy` の7日前になっても確認できなければ、Shopify Supportに確認方法を相談する。経緯は、個人データを含めずに非公開の記録に残し、ストアを特定できる項目は対応の完了後、遅くともアンインストールから30日以内に消去する。
5. `complete` を実行し、手元に保存した抽出データと、端末の履歴・一時ファイルに残った出力を削除する。完了した日時・ストア・要求IDを、[運営者の記録](production.md#運営者の記録)に残す。DBをバックアップから復元したときに、完了をやり直すために使い、[期限](production.md#運営者の記録)までに消去・匿名化する。

`erased without answer` は、期限までに回答がなく消去した要求を示す。[データの特定範囲と制約](architecture.md#コンプライアンスwebhook)も確認する。メールアドレスだけの要求では登録した既存顧客を特定できないため、必要ならストア所有者に顧客IDを確認する。対応の記録は、完了から90日で消去される。漏えいやその疑いがある場合は[インシデント対応](protected-customer-data.md#インシデント対応)に従う。

### GitHub Actionsからのデプロイ

アプリ単位のFlyデプロイトークンを期限付きで発行し（[手順](production.md#アカウントと認証情報)）、GitHub Actionsのシークレット `FLY_API_TOKEN` に登録する。Actionsの **Deploy to Fly.io (development)** を `develop` から手動起動する。実行後にMachine数、ヘルスチェック、アプリの動作を確認する。このワークフローは `npm run deploy:flyio` と同じオプションでFly.io側だけを更新する。Shopify側のアプリ設定を変更するときは別途 `npm run deploy:shopify` でリリースする。[Fly.ioのGitHub Actions連携](https://docs.fly.io/launch/continuous-deployment-with-github-actions)

### WSL1のトンネル問題

WSL1では、標準の `shopify app dev` を使うとCloudflare Tunnelの起動に失敗し、詳細ログに `quic: transport closed: invalid IPTOS size` が出力される。トンネルにHTTP/2を指定する `npm run dev:wsl` を使用する。WSL2への移行やOSの設定変更は不要。

`npm run dev:wsl` は `TUNNEL_TRANSPORT_PROTOCOL=http2 shopify app dev --config local` を実行する。WSL1以外では `npm run dev` を使う。

開発サーバー再起動後、開いていたアプリ画面からの遷移で `trycloudflare.com` の HTTP 530 が出た場合は、CLIの `Ready, watching for changes in your app` を確認し、Shopify管理画面のアプリ一覧から開き直す。530が続く場合は、レスポンスに含まれるCloudflareの1XXXエラーコードを確認する。[CloudflareのHTTP 530の説明](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-530/)

### 開発環境とDocker

Shopifyアプリの開発とコーディングエージェントの実行は、WSL1のDebianで行う。アプリは単一プロセスでSQLiteを使用する。複数プロセスから書き込む構成に変える場合は、並行動作を検証する。

コンテナが必要になったら、WSL2上のDocker EngineにWSL1のDocker CLIから `DOCKER_HOST` を指定して接続する構成を試す。接続にはSSHを使える。この環境での接続は未検証。bind mountのパスはDocker Engineが動くホストを基準に解決される。開発ディレクトリのbind mountやボリュームを使った開発・検証が必要になった段階で、開発環境をWSL2に移す。[Dockerのリモート接続](https://docs.docker.com/engine/security/protect-access/)・[bind mountの仕様](https://docs.docker.com/engine/storage/bind-mounts/)

### ブラウザ

CLIの `p` はWindowsの意図しないブラウザを開くことがある。開発用ブラウザで対象ストアのShopify管理画面を開き、アプリ一覧からTestData JPを選択する。管理画面のアプリURLをブックマークしてもよい。Cloudflareの一時URLを固定値として保存しない。Windows既定ブラウザの変更は不要。

### 停止と確認

CLIで `q` または `Ctrl+C` を押し、`git status` を確認する。生成したテストデータは、生成履歴から削除するまでストアに残る。

## Git運用

リポジトリは `git@github.com:yanoryuichi/shopify-test-data-jp.git`。個人のメールアドレスや他アカウントの情報を資料に記載する必要はない。

`main` はリリース用の安定版、`develop` は開発の基点とする。作業ブランチは最新の `develop` から作成する。PRのマージ先は原則 `develop` とし、`main` へのマージはリリース時に行う。

コミットメッセージは英語で変更の目的を簡潔に記述する。ローカルに `develop` がない場合のブランチ作成手順は以下のとおり。

```bash
git fetch origin
git switch -c develop --track origin/develop
git switch -c <ラベル名>/<Issue番号>-<作業内容>
git status
git diff
```

ローカルに `develop` がある場合は、`git switch develop` と `git merge --ff-only origin/develop` で同期してから作業ブランチを作成する。

コミット前に差分、秘密情報、生成物を確認する。

### GitHub Issuesによるタスク管理

個別の開発タスクはGitHub Issuesで管理する。コーディングエージェントはGitHub CLI（`gh`）でIssueの本文と関連コメントを確認してから実装に着手する。Issueと既存の設計資料に矛盾がある場合は、ユーザーに確認する。

Issueには背景・目的、作業内容、完了条件、対象外、参照資料などを記載する。

#### PR中心の開発フロー

1. AIチャットサービスがユーザーと仕様を検討し、承認を得てIssueを作成する。
2. コーディングエージェントが承認済みの管理項目を補完し、作業ブランチで実装・テストする。Issueの全タスクと必要な検証が完了したら、ユーザーにコミット・pushの承認を求める。承認を得てコミットし、作業ブランチをpushする。push完了後、ユーザーに「Issue #XX は完了しました。PR作成可能です。」と伝える（`XX` は対象のIssue番号）。作業・検証・承認待ちなどが残っている場合は、この通知をせず残項目を伝える。
3. PRの作成者が承認を得て `develop` 向けのPRを作成する。作成者はユーザー、コーディングエージェント、AIチャットサービスのいずれでもよい。対応するLabelを付け、本文に `Closes #番号`、変更内容、テスト結果を記載する。PR作成前のAIチャットサービスによる差分レビューやローカルのdiffの貼り付けは原則不要。
4. AIチャットサービスがPRのheadをレビューし、指摘をPRに記録する。コーディングエージェントは `gh` でレビュー本文、インラインレビューコメント、通常コメントを取得し、同じブランチで修正・テストする。ユーザーの承認を得て追加コミットをpushし、AIチャットサービスが同じPRの最新headを再レビューする。
5. ユーザーが必要に応じてPRをレビューし、最終的なSquash mergeを判断する。関連IssueのStatusをPR作成後とマージ後に取得し、それぞれ `In review`、`Done` への自動遷移を確認する。マージ後はIssueのStateも確認する。

手順2の通知は実装完了とPR作成準備を示すもので、Issueの完了ではない。通知の時点ではStatusを `Done` にせず、手順5のとおりPR作成後とマージ後に自動遷移を確認する。通知をきっかけにコミット、push、PR作成、Issueのクローズを自動実行しない。ユーザー、コーディングエージェント、AIチャットサービスの定義は [AGENTS.md](../AGENTS.md#github-issuesによるタスク管理) を参照する。

調査のみの場合は、ブランチやPRを作らずに、ユーザーの承認を得てIssueへ結果を投稿し、ユーザーの確認をもって完了できる。GitHub上の変更とコミット・pushの承認ルールはこの場合も適用する。

#### Issue Type・Label・ブランチ名

Issue Typeを正式なタスク分類とする。AIチャットサービスのGitHub連携（ChatGPTのGitHubプラグインなど）との互換性のため、Issueには対応するLabelを併用する。PRの分類にも同じLabelを使う。

| Issue Type | Label | ブランチのプレフィックス | 用途 |
|---|---|---|---|
| Feature | `feature` | `feature/` | 機能の追加・拡張 |
| Fix | `fix` | `fix/` | 不具合の修正 |
| Docs | `docs` | `docs/` | ドキュメントの追加・更新 |
| Chore | `chore` | `chore/` | 開発環境・設定・依存関係などの保守 |
| Refactor | `refactor` | `refactor/` | 既存の動作を保ったコード構造の改善 |
| Research | `research` | `research/` | 技術調査・実現可能性の検証 |

ブランチ名は `<ラベル名>/<Issue番号>-<作業内容>` とする。たとえば顧客データ生成のIssue #13なら `feature/13-customer-generator` とする。

#### Issue Fieldsの運用

| 項目 | 用途 |
|---|---|
| Order | 着手順序の正本。Number型で原則10刻み。途中追加は中間値を使う |
| Priority | 重要度。任意。Urgent、High、Medium、Low |
| Effort | 作業規模。任意。High、Medium、Low |

依存関係をOrderより優先し、Statusと着手条件も確認する。Order、Priority、Effortは全6 TypeとType未設定のIssueにPin済み。Start dateとTarget dateは当面使用しない。

#### AIチャットサービスで作成したIssueの補完

1. AIチャットサービスはIssueを作成するときに分類用のLabelを設定する。ユーザーと決めたType・Orderなどの管理値は本文にも記載する。
2. コーディングエージェントは本文、関連コメント、Type、Label、既存のフィールド値を確認する。Typeと分類用Labelの片方が未設定なら、対応表に従って承認済みの範囲で補完する。両方が設定済みで不一致ならユーザーに確認する。
3. 順序と依存関係を確認し、承認されたOrderを設定する。Priority・Effortを設定する場合もユーザーの指示に従う。
4. APIで再取得し、指定値と既存の管理情報を照合する。GitHub連携がType・Fieldsに対応した後も、TypeとLabelの同期方針を維持する。

#### `gh api` によるType・Fieldsの確認と変更

このリポジトリの設定は個人アカウントに属する。Typeとフィールドの定義一覧の取得には、GitHub CLIの認証に `read:user` スコープが必要で、不足しているとHTTP 403が返る。スコープの追加はユーザーの承認を得て実施する。

```bash
gh auth refresh -h github.com -s read:user
```

REST APIバージョンは `2026-03-10` を使う。定義一覧のType名と `is_enabled`、フィールド名と `data_type`、選択肢名を確認する。値一覧は `issue_field_name` で照合し、Orderは `value`、Priority・Effortは `single_select_option.name` を参照する。[Issue Types](https://docs.github.com/en/rest/users/issue-types#list-issue-types)・[Issue Fields](https://docs.github.com/en/rest/users/issue-fields#list-issue-fields)・[Issueの取得・更新](https://docs.github.com/en/rest/issues/issues?apiVersion=2026-03-10#update-an-issue)・[フィールド値の取得](https://docs.github.com/en/rest/issues/issue-field-values?apiVersion=2026-03-10#list-issue-field-values-for-an-issue)

```bash
repo=yanoryuichi/shopify-test-data-jp
issue_number=20
issue_path="repos/$repo/issues/$issue_number"
headers=(-H 'Accept: application/vnd.github+json'
         -H 'X-GitHub-Api-Version: 2026-03-10')

gh api "${headers[@]}" user/issue-types --jq '.[] | {name,is_enabled}'
gh api "${headers[@]}" user/issue-fields --jq '.[] | {id,name,data_type,options}'
gh api "${headers[@]}" "$issue_path" --jq '{number,state,status,type,labels,body}'
gh api "${headers[@]}" --paginate "$issue_path/issue-field-values"
```

Typeだけの更新は `PATCH` に `type` の名前を送る。例: `-f type=Research`。フィールド値など、ほかの項目は維持される。

フィールド値の `PATCH` では、送信する配列が既存値をすべて置き換える。たとえばPriorityだけを送ると、設定済みのOrderは外れる。既存値のあるIssueでは、直前のGETで取得した値から更新後の全フィールドを組み立てる。維持対象の値も含めて送信できることを確認し、更新対象だけの配列や空配列による上書きを避ける。名前と型で定義を照合して `field_id` を取得し、Number型は数値、単一選択は選択肢名を文字列で送る。Type・Fieldsの更新リクエストにはStatus、State、本文、Labelを含めず、更新後のGETでこれらと他のフィールド値を照合する。

以下の例は、`issue_number` で指定したIssueのTypeを更新し、フィールド値を全置換する。番号と値は対象に合わせて変更する。対象・操作の承認を得て実行する。Order・Priority・Effort以外の値がある場合は、保持する値を送信配列に含めるか、更新を中断する。この例は全ページの取得に失敗した場合や、3項目以外の値が見つかった場合に、書き込み前に停止する。全ページの値の集計には `jq` コマンドを使う。`gh api` の `--slurp` は `--jq`・`--template` と併用できないため、`--slurp` の出力をパイプで `jq` に渡す。`pipefail` により、`gh api` の失敗もパイプラインの失敗として扱う。

```bash
(
  set -eo pipefail
  order_id=$(gh api "${headers[@]}" user/issue-fields \
    --jq '.[] | select(.name == "Order" and .data_type == "number") | .id')
  priority_id=$(gh api "${headers[@]}" user/issue-fields \
    --jq '.[] | select(.name == "Priority" and .data_type == "single_select") | .id')
  effort_id=$(gh api "${headers[@]}" user/issue-fields \
    --jq '.[] | select(.name == "Effort" and .data_type == "single_select") | .id')
  for field_id in "$order_id" "$priority_id" "$effort_id"; do
    [[ "$field_id" =~ ^[0-9]+$ ]] || exit 1
  done
  unexpected_fields=$(gh api "${headers[@]}" --paginate --slurp \
    "$issue_path/issue-field-values" |
    jq "[.[][] | select(.issue_field_id != $order_id and .issue_field_id != $priority_id and .issue_field_id != $effort_id)] | length") || exit 1
  if [[ "$unexpected_fields" != 0 ]]; then
    printf '%s\n' '保持対象のフィールド値があるため更新を中断します。' >&2
    exit 1
  fi

  gh api "${headers[@]}" --method PATCH "$issue_path" -f type=Docs
  gh api "${headers[@]}" --method PATCH "$issue_path" --input - <<JSON
{"issue_field_values":[{"field_id":$order_id,"value":5},{"field_id":$priority_id,"value":"High"},{"field_id":$effort_id,"value":"Low"}]}
JSON
  gh api "${headers[@]}" "$issue_path" --jq '{number,state,status,type,labels,body}'
  gh api "${headers[@]}" --paginate "$issue_path/issue-field-values"
)
```

更新にはフィールド値専用エンドポイント（`POST`・`PUT`）を使わない。書き込みの動作を確認していないためである。[フィールド値の追加・置換](https://docs.github.com/en/rest/issues/issue-field-values?apiVersion=2026-03-10#add-issue-field-values-to-an-issue)・[GitHub CLIのgh apiリファレンス](https://cli.github.com/manual/gh_api)

#### Issue Statusesの運用

| Status | 用途 |
|---|---|
| `Backlog` | 未着手・仕様検討・保留 |
| `Todo` | 着手可能 |
| `In progress` | 実装・調査中 |
| `In review` | レビュー・マージ待ち |
| `Done` | 完了 |
| `Not planned` | 対応予定なし |
| `Duplicate` | 重複。重複先のIssueを指定する |

基本の遷移は `Backlog` → `Todo` → `In progress` → `In review` → `Done` とする。レビューで修正が必要になったら `In progress` に戻す。保留時は `Backlog` に戻し、理由をIssueにコメントする。着手可能になったら `Todo` に移す。PRを伴わない調査はユーザーが結果を確認した時点で完了とする。

コーディングエージェントは、ユーザーとのやり取りに応じて次のようにStatusを扱う。

- `Backlog` のIssueの確認を求められた場合: 本文・コメント、依存関係、保留理由、設計資料との矛盾を調べて着手可能か判断する。着手可能なら `Todo` への変更を提案し、ユーザーの承認を得てから変更する。着手できない場合は理由を伝える。
- `Backlog` または `Todo` のIssueの開始を依頼された場合: 開始の依頼をStatus変更の指示とみなし、「Issue #XX のStatusを `In progress` にします」と通知してから変更し、作業に着手する。`Backlog` のIssueで依存関係や未確定事項が残っている場合は、変更せずにユーザーに確認する。

GitHubは担当者の割り当てやPRの関連付けなどでStatusを自動更新することがある。`Done`、`Not planned`、`Duplicate` はIssueをクローズする。Issueの作成・編集・コメント投稿・Status変更・クローズ、コミット、push、PR作成、マージはユーザーの指示に従って行う。[GitHub公式のIssue Statusesガイド](https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issue-statuses)

ChatGPTのGitHubプラグインのIssue作成・更新ツールでは現在Statusを直接指定できない。AIチャットサービスのGitHub連携でStatusを指定できない場合は、コーディングエージェントの `gh api` またはGitHubのウェブ画面で変更する。GitHub連携が対応したら、同じ運用のままAIチャットサービスでも直接操作できる。

#### `gh api` によるStatus確認と変更

Issue Statusesはパブリックプレビューで、プレビューに参加しているアカウントで利用できる。APIの仕様は変更される可能性がある。まず一覧と現在のStatusを取得する。利用できないリポジトリでは、一覧のAPIは `404` を返す。導入前に作成されたIssueなどではStatusが未設定の場合がある。[GitHub REST APIのPlanning Statuses](https://docs.github.com/en/rest/repos/planning-statuses)

```bash
repo=yanoryuichi/shopify-test-data-jp
issue_number=3
api_version='X-GitHub-Api-Version: 2026-03-10'

gh api -H 'Accept: application/vnd.github+json' -H "$api_version" \
  "repos/$repo/planning-statuses" --jq '.[] | {id,name,category}'

gh api -H 'Accept: application/vnd.github+json' -H "$api_version" \
  "repos/$repo/issues/$issue_number" --jq '{number,state,status}'
```

一覧の `name` を確認し、更新にはその名前を文字列で指定する。Status IDは一覧とIssueのレスポンスで確認し、固定値に依存しない。以下の更新例は対象と操作がユーザーに承認されている場合に使う。更新後、直前の取得コマンドを再実行し、目的の `status.name` と `state` を確認する。`Duplicate` を指定する場合は、重複先Issueの取得レスポンスにある `.id` を `duplicate_issue_id` に渡す。[GitHub REST APIのIssue取得・更新](https://docs.github.com/en/rest/issues/issues?apiVersion=2026-03-10#update-an-issue) ・ [GitHub CLIのgh apiリファレンス](https://cli.github.com/manual/gh_api)

```bash
target_status='Todo'
gh api --method PATCH -H 'Accept: application/vnd.github+json' -H "$api_version" \
  "repos/$repo/issues/$issue_number" -f "status=$target_status" \
  --jq '{number,state,status}'
```

PRの作成時に `In review`、マージ時に `Done` へ自動遷移し、Issueはクローズされる。遷移後のStatusとStateは取得コマンドで確認する。

#### Repository Boards

リポジトリのIssuesにある保存済みビューをボードレイアウトで表示し、Statusでグループ化して進捗を可視化する。ボード上でIssueを別の列へ移動するとStatusが変わる。この操作もユーザーの指示に従う。GitHub Projectsとステータス管理用ラベルは当面使用しない。[GitHub公式のパブリックプレビュー発表](https://github.blog/changelog/2026-11-23-issue-statuses-and-repository-boards-are-in-public-preview/)

##### Development Boardの作成手順

1. GitHubで `yanoryuichi/shopify-test-data-jp` の **Issues** タブを開き、新しいViewを作成する。
2. `Title` に `Development Board`、`Description` に `TestData JPの開発タスク・進捗管理` を入力し、`Visibility` で `Private` を選択する。
3. 検索条件に `is:issue` を指定する。
4. **View options**（歯車）を開き、`Layout` を `Board`、`Column by` を `Status`、`Swimlane by` を `None` に設定する。
5. `Sort by` を `Order` の昇順に設定し、`Sort Done by recency` を `On` にする。
6. カードの表示項目をIssue番号、タイトル、Type、Order、Priority、Effortに設定し、Labelを非表示にしてViewを保存する。
7. 保存した `Development Board` を開き、Statusごとに列が表示されることを確認する。通常の列はOrderの昇順、例外の `Done` 列は最近完了した順に並ぶ。

## コーディングとテスト

- TypeScriptの型を活用し、不要なanyや型アサーションを避ける。
- サーバー専用コードは `.server.ts` 等で明確に分け、認証情報がクライアントに混入しないようにする。
- 外部入力をValibotで検証する。HTMLフォーム由来の文字列を数値へ変換する際は欠損・空文字・不正値を扱う。
- 生成ロジックは純粋関数に近づけ、乱数シードを使った再現性を検討する。
- Shopify APIアクセスはサービスに集約し、GraphQL errorsとuserErrors、通信失敗を区別する。
- UIは日本語、コード識別子は英語を基本とする。ESLintとPrettierの既存設定は当面維持する。

Node.js 26系とnpmで依存関係をインストールし、リポジトリのルートで品質チェックを実行する。

```bash
npm ci
npm run lint
npm run typecheck
npm test
npm run build
git diff --check
```

### GitHub ActionsによるPRの品質チェック

`develop` 向けのPRを作成・更新・再オープンすると、[CIワークフロー](../.github/workflows/ci.yml) が Ubuntu 24.04 上で実行される。`package.json` の `engines.node` に従って Node.js を用意し、`npm ci` で `package-lock.json` の依存関係をインストールした後、lint、typecheck、test、build を順に実行する。

PRの **Checks** タブにある **Quality checks** で結果を確認する。コマンドが失敗するとジョブが失敗し、ログで失敗したステップを確認できる。後続のステップはスキップされる。修正をPRのブランチにpushすると、更新後の内容で再実行される。

ワークフローのトークン権限は `contents: read`。これらのチェックにストアやShopifyの認証情報は不要。

### 依存パッケージの更新

[Dependabotの設定](../.github/dependabot.yml)により、npmとGitHub Actionsの更新PRが毎週月曜日に `develop` 向けに作成される。React Router、Shopify、その他の本番用、開発用にまとめ、メジャー更新は対象外とする。公開から7日未満の版は見送る。Shopifyのパッケージは、セキュリティ更新がDependabot alertsや `npm audit` に出ない場合があるため、待機期間を設けない。自動マージは行わず、PRの内容とCIの結果を確認してからマージする。

- 脆弱性は `npm audit` と `npm audit --omit=dev` で確認し、実際の利用箇所と影響を調べて対応を決める。`npm audit fix --force` は、パッケージを古い版に下げることがあるため使わない。
- React Routerの一式は同じバージョンに固定する。TLSを終端するプロキシの背後では、7.18.3以降、`allowedActionOrigins` に公開ホストがないとすべてのactionが400になる。CIでは検出できないため、更新時は `npm run dev` で生成などの操作が成功することを確認する。
- `allowedActionOrigins` はホストだけを照合するため、公開ホストの `http://` からの送信も許可される。管理画面のactionはCookieではなくセッショントークンで認証する。

[Dependabotの設定項目](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference)・[テンプレートのIssue 279](https://github.com/Shopify/shopify-app-template-react-router/issues/279)

### 単体テストとテストデータ

`npm test` は `tests/` 配下の `*.test.ts` を Node.js 環境で一度実行する。開発中は `npm run test:watch` で変更を監視できる。テスト用の `vitest.config.ts` を使うため、アプリの起動やストアの認証情報は不要。

- 入力検証とデータ生成は、実際の Valibot と Faker.js を使って直接テストする。件数検証の境界値、日本語の氏名・都道府県の生成の再現性に加え、顧客・商品・注文の生成、複製、削除、Webhookなどの実装をテストから呼び出して確認する。
- Shopify APIなどの外部サービスに依存する処理は、サービスとの境界でレスポンスをモックする。必要に応じて成功・APIエラー・通信失敗を再現し、テストごとにモックを初期化する。DBが必要なテストでは、テスト専用のインメモリSQLiteまたは一時DBを使う。
- 固定のテストデータには架空のストア識別子や予約済みドメインのメールアドレスを使う。Gmail・Microsoftの個人向けメールの別名生成のテストは `foo@gmail.com` などの見本を使い、Shopify APIを模擬する。Faker.js の結果を比較する場合はテスト内でシードを設定し、特定の氏名に依存せず、形式や再現性を確認する。

機能を追加・変更するときは、生成件数・境界値・架空メール・ストア分離・ジョブ排他・部分失敗・削除対象制限をテストする。実際のShopify APIを変更する結合テストは専用開発ストアに限定し、対象・副作用を確認する。

### 入力検証と日本向けテストデータ

- 件数などの入力はValibotのスキーマで検証し、画面とサーバーで共有する。顧客の件数は `app/customer-generation.ts` の `customerCountSchema` で、欠損、空文字、小数、数字以外の文字列、1〜10の範囲外を検証エラーにする。
- 氏名は日本語ロケール `fakerJA` で生成する（`app/services/customer-test-data.server.ts`、`app/services/order-shipping-address.server.ts`）。氏名は実在の人物と偶然一致する場合がある。
- メールアドレスは `app/customer-generation.ts` の `customerRunEmail` で、実行IDと連番から一意に作る。既定は予約済みドメインの `example.com`、利用者が選んだ場合は指定したアドレスの別名とする。
- 電話番号は省略する。住所は郵便番号に対応する町域までとし、番地を省略して「テスト用・配送不可」と明記する。

[Valibot の `safeParse`](https://valibot.dev/api/safeParse/)・[Faker のロケール](https://fakerjs.dev/guide/localization.html)・[予約済みドメイン（RFC 2606）](https://datatracker.ietf.org/doc/html/rfc2606)・[生成データの要件](requirements.md#生成データ)

### ロゴとアイコン

原本は `assets/brand/logo.svg`（#97で承認されたデザイン）。派生ファイルは直接編集せず、原本を変更した場合は `npm run generate:brand`（`scripts/generate-brand-images.ts`）で作り直す。PNGの描画には、商品画像と同じ `@napi-rs/canvas` を使う。

| ファイル | 用途 | 原本との違い |
|---|---|---|
| `assets/brand/app-store-icon.png` | Shopify登録用のアプリアイコン（1200×1200px） | シンボル全体を0.92倍に一様に縮小し、中央に移動 |
| `public/favicon.svg`・`website/logo.svg` | アプリのファビコン、公開ウェブサイトのロゴとファビコン | なし（同一の内容） |
| `public/favicon.png`・`website/favicon.png` | SVGのファビコンに対応しないブラウザ用（32×32px） | なし（PNGに変換） |

登録用アイコンの規格は、1200×1200pxのPNGまたはJPEG、角丸なし、シンボルは縦または横の750〜900px、周囲75px以上の余白で、Shopifyの商標や文字を含めない。原本のままでは高さが900pxを超えるため縮小している。`tests/brand-images.test.ts` で寸法、不透明な背景、シンボルの大きさと位置、SVGの一致を確認する。[アイコンの規格](https://shopify.dev/docs/apps/design/visual-design#app-icon)・[掲載のガイドライン](https://shopify.dev/docs/apps/launch/shopify-app-store/best-practices#2-app-icon)

### スクリーンショットの撮影

App Storeの掲載と資料に使う画像は `assets/screenshots/` に置く。用途、代替テキスト、撮影条件は[App Store掲載情報](app-store-listing.md#スクリーンショット)に記録する。撮影には、普段使うものと分けた専用のユーザーデータディレクトリでChromeを起動し、Chrome DevTools Protocol（CDP）で接続する。依存パッケージは追加しない。

1. 撮影するコミットがFly.ioで稼働していることと、ローカルのプレビューが解除されていることを確認する。
2. CDPを有効にせずに専用のChromeを起動し、開発ストアの管理画面に手動でログインして、すべてのウィンドウを閉じる。ログインが残っていれば省略する。

   ```powershell
   & "<chrome.exeのパス>" --user-data-dir="<専用ディレクトリ>" --no-first-run "https://admin.shopify.com/store/<ストア>/"
   ```

3. 次のオプションを加えて起動し直す。`netstat -ano` で、ポートを `127.0.0.1` だけで待ち受けていることを確認する。

   ```text
   --remote-debugging-port=9223 --force-device-scale-factor=1.25 --hide-scrollbars
   ```

4. Node.jsの `fetch` で `http://127.0.0.1:9223/json/version` を取得し、`WebSocket` で接続する。アプリは別ドメインのiframeなので、`Target.getTargets` で `iframe` のターゲットを探して接続する。
5. `Emulation.setDeviceMetricsOverride` に幅1504・高さ1000・`deviceScaleFactor: 0` を指定し、アプリの幅を1280pxにする。`Page.captureScreenshot` の `clip` で、iframeの左上から1280×720を切り出すと、1600×900pxになる。
6. 画像を開き、寸法、表示の欠け、個人情報やストア名の写り込みを確認する。
7. 専用のChromeのウィンドウをすべて閉じ、ポートが閉じたことを確認する。

- 倍率は起動オプションで指定する。`deviceScaleFactor` に0以外を指定するとiframeには反映されず、アプリの表示がずれる。PC全体の表示設定は変更しない。
- 高さを1000にするのは、管理画面の下端に重なる表示を撮影範囲の外に出すためである。
- CDPのポートを開いている間は、PC内の他のプログラムもログイン済みのChromeを操作できる。撮影の間だけ有効にし、`127.0.0.1` 以外に公開しない。
- 専用ディレクトリにはログイン情報が残る。リポジトリの外に置き、共有しない。パスワードや認証コードをエージェントに渡さない。
- データの生成・削除は、ユーザーが承認した範囲だけで行う。確認ダイアログの内容を照合してから実行する。
- うまく撮影できない場合は、Chrome DevToolsのデバイスモードで手動で撮影する。

## Shopify公式資料・AI開発

- https://shopify.dev/docs/api/shopify-app-react-router/latest
- https://shopify.dev/docs/api/admin-graphql
- https://shopify.dev/docs/apps/build/cli-for-apps/networking-options
- https://shopify.dev/docs/apps/build/ai-toolkit
- https://github.com/Shopify/shopify-app-template-react-router

Shopify APIの作業では、AGENTS.mdの指示に従ってShopify AI Toolkitを使用する。Codex CLI、Claude Codeなどのコーディングエージェントで開発し、CLAUDE.mdは `@AGENTS.md` の参照を維持する。エージェントホストへのツール導入はユーザーの事前承認を得る。認証情報はコミットしない。

## ライセンス管理

独自開発部分のライセンスは `LICENSE`（MIT License）、第三者の素材の表示は `THIRD_PARTY_NOTICES.md` で管理する。

- フォント・画像・ソースコードなど第三者の素材をリポジトリに追加・更新・削除する場合は、配布元、ライセンス、改変の有無、商標を確認し、`THIRD_PARTY_NOTICES.md` を更新する。既存の著作権・ライセンス表示は、対象の素材が残る限り削除しない。
- 依存パッケージを追加する場合は `package-lock.json` の `license` を確認し、コピーレフトやライセンス不明のものは採用前にユーザーに確認する。
- ブラウザに配信するビルド済みJavaScriptに含まれるパッケージの著作権表示とライセンスは、ビルド時に `third-party-licenses.txt` へまとめ、アプリの `/third-party-licenses.txt` で配信する（`scripts/third-party-licenses.ts`）。JavaScriptの先頭に、この場所を示すコメントを付ける。ライセンスファイルのないパッケージが含まれるとビルドが失敗するため、内容を確認して対応を決める。App BridgeとPolarisのスクリプトは、ShopifyのCDNから読み込まれ、このアプリからは配布しない。
- リポジトリではソースコードだけを配布する。`node_modules` を含むDockerイメージやビルド成果物を第三者に配布する場合は、同梱するパッケージとネイティブバイナリのライセンス表示を別途確認する。

## ドキュメント管理

READMEはアプリの概要・機能・公開状況、setup.mdは第三者向けの環境構築手順、AGENTS.mdはエージェントの指示、requirements.mdは仕様、ui-design.mdは画面と操作、architecture.mdは設計、protected-customer-data.mdは保護対象顧客データの要件対応・保持期間・運用手順、production.mdは公開用環境の構築・運用・障害対応、app-store-listing.mdはApp Storeの掲載文と画像、development.mdは開発方法、roadmap.mdは進捗を記載する。仕様変更時は該当資料を更新する。
