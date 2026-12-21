# 開発ガイド

## 確認済みの環境

「初期構築時」は2026年11月の記録、「現在」は2026年12月21日に作者の開発環境で確認した値。

| 項目 | 初期構築時 | 現在 |
|---|---|---|
| OS | WSL1 / Debian | 同じ |
| Node.js | 26.13.1 | 26.14.0 |
| npm | 11.20.0 | 11.21.3 |
| Git | 2.39.5 | 2.39.5 |
| Shopify CLI | 5.1.0 | 5.2.4 |
| GitHub CLI | 2.98.0（認証未設定） | 2.98.0（認証済み。Issue・PRの操作に使用し、アプリの起動には不要） |
| React Router | 7.18.2 | 同じ |
| React | package.jsonで ^18.3.1 | 同じ |
| TypeScript | package.jsonで ^5.9.3 | 同じ |
| ORM | Prisma 6.19.3（初期テンプレート） | Drizzle ORM 0.45.4（#6で移行） |

開発・実行環境はNode.js 26系を前提とする。`package.json` の `engines.node` は `^26.0.0`、Dockerのビルド・実行イメージは `node:26-alpine` を使用する。実際の依存バージョンは `package-lock.json` を正とする。

## ローカル起動

作者のアプリ登録を使う場合の手順を示す。自分のアプリ登録で環境を構築する場合は[環境構築ガイド](setup.md)を参照する。

リポジトリのルートで実行する。

```bash
npm ci
npm run dev:wsl
```

既に依存関係を導入済みなら毎回npm ciは不要。開発サーバーの起動には対象のShopifyアプリと開発ストアへのアクセス権が必要。

開発用のnpm scriptsはローカル用の `shopify.app.toml` を `--config` で明示し、`npm run config:use` で切り替えた既定設定には依存しない。

| コマンド | 実行内容 |
| --- | --- |
| `npm run dev` | `shopify app dev --config shopify.app.toml` |
| `npm run dev:wsl` | `dev` にWSL1向けのHTTP/2トンネル指定（`TUNNEL_TRANSPORT_PROTOCOL=http2`）を追加 |
| `npm run dev:clean` | `shopify app dev clean --config shopify.app.toml` で開発ストアのプレビューを解除 |

`shopify.app.toml` はローカル開発専用で、Shopifyにリリースしない。`application_url` と `redirect_urls` の `example.com` はテンプレートの仮の値で、`automatically_update_urls_on_dev = true` により開発プレビューではトンネルのURLに置き換わる。この設定をリリースすると、Shopify管理画面でアプリが開けなくなる（[復旧手順](#examplecomが表示された場合の復旧)）。

初期構築時の記録: 確認に使用した開発ストアでは、公式テンプレートの表示、商品生成（Yellow Snowboard）、Webhook受信を確認した。テンプレートの生成時点で初回コミット `5e2c919` を作成し、mainにpush済み。

### SQLiteの初期化と復旧

開発時の保存先は `data/app.sqlite`、Dockerでは `/data/app.sqlite`。別のファイルを使う場合は、初期化と起動の両方に同じ `SQLITE_DB_PATH` を設定する。Shopify CLIからの開発起動とDockerコンテナはアプリの起動前に `npm run setup` を実行する。ビルド済みのアプリを `npm run start` で直接起動する場合は、先に `npm run setup` を実行する。

スキーマ変更時は `npm run db:generate -- --name <変更名>` で `drizzle/` のマイグレーションを生成し、SQLとスナップショットを確認する。`npm run setup` は未適用のマイグレーションを実行する。Dockerでデータを永続化する場合は `/data` に書き込み可能なボリュームをマウントする。

新規開発環境では、初回認証で新しいDBにセッションを作る。初期化に失敗して保存すべきデータがない場合は、アプリを停止し、別のファイルを `SQLITE_DB_PATH` に指定して初期化した後、管理画面でアプリを開く。保持すべきデータがある場合は、アプリとDBに接続する処理を停止し、整合性のあるバックアップを別のパスに復元する。そのファイルにマイグレーションを適用して起動と認証を確認し、切り戻しに備えて元ファイルを保管する。DBとバックアップはトークンを含むためアクセスを制限する。

## Fly.io MVP検証環境

Fly.ioの `personal` 組織にある `testdata-jp-mvp` を使用する。構成は東京リージョン（`nrt`）、共有CPU・512MBのMachine 1台、1GBのVolume。アプリ名を変更する場合は `fly.toml` のアプリ名と `shopify.app.flyio.toml` のアプリURL・認証リダイレクトURLを合わせる。既存のShopifyアプリ登録（同一のclient_id）と開発ストアを共用する。24時間稼働の参考見積もりは30日で約5米ドル。自動停止を有効にするためCPU・RAMは稼働時間に応じて課金される。Volume、停止中のルートファイルシステム、通信量は別途料金に反映される。実際の請求は組織のプランと使用量による。[Fly.ioの料金](https://docs.fly.io/about/pricing)

### デプロイ用のnpm scripts

Shopify側の設定リリースとFly.ioへのアプリのデプロイは別の操作で、片方を実行してももう片方は更新されない。

| コマンド | 実行内容 | 更新対象 |
| --- | --- | --- |
| `npm run deploy:shopify` | `shopify app deploy --config flyio` | Shopifyのアプリ設定（URL、スコープ、Webhook）を `shopify.app.flyio.toml` からリリース |
| `npm run deploy:flyio` | `fly deploy --remote-only --ha=false` | Fly.io上のアプリのコード |

- Shopify側へのリリースは必ず `npm run deploy:shopify` を使う。`--config` を指定せずに `shopify app deploy` を実行すると、既定の設定（通常はローカル用の `shopify.app.toml`）がリリースされ得る。
- `deploy:shopify` の前に `shopify app config validate --config flyio` を実行し、対象のアプリと設定を確認する。デプロイ時に表示される変更の要約も確認してから承認する。
- スコープやWebhookを変更するときは、`shopify.app.toml` と `shopify.app.flyio.toml` の両方に反映し、`shopify app config validate --config shopify.app.toml` と `shopify app config validate --config flyio` で検証する。URL関連の値と `automatically_update_urls_on_dev` は環境ごとに異なるため揃えない。
- 同じアプリと開発ストアを共用するため、ローカルの開発プレビューが有効な間は、開発ストアではFly.io版ではなくプレビューが表示される。

### 初回デプロイとShopify設定

対象組織、アプリ名、料金、変更するShopify設定を提示し、承認された操作を実行する。

1. `fly apps create testdata-jp-mvp --org personal` でアプリを作成する。`fly.toml` のマウント設定により、初回デプロイで東京に `app_data` を作成する。
2. [Fly.ioの `testdata-jp-mvp` のSecrets画面](https://fly.io/apps/testdata-jp-mvp/secrets)を開く。既存のTestData JPのClient IDを `SHOPIFY_API_KEY`、Client secretを `SHOPIFY_API_SECRET`、`https://testdata-jp-mvp.fly.dev` を `SHOPIFY_APP_URL` として登録する。認証情報はShopify Dev Dashboardの **Settings → Credentials** で確認する。稼働中のアプリで更新した場合は、Secrets画面で **Deploy Secrets** を選択して反映する。Shopifyのスコープはアプリ設定から管理する。[Shopifyの認証情報](https://shopify.dev/docs/apps/build/authentication-authorization/manage-credentials)・[Fly.ioのSecrets画面](https://community.fly.io/t/press-this-button-and-deploy-secrets-from-ui/26286)
3. リポジトリのルートで `npm run deploy:flyio` を実行する。`fly status` と `fly volumes list` でMachine 1台と `/data` 用のVolumeを確認し、`curl -fsS https://testdata-jp-mvp.fly.dev/healthz` で起動を確認する。各起動でマイグレーションが完了してからHTTPサーバーが起動する。
4. Shopify CLIで `shopify app config validate --config flyio` を実行し、対象のアプリ名と設定を確認する。`npm run deploy:shopify` で既存アプリにFly.io向け設定をリリースする。この操作はShopify側のURLとWebhook設定を更新する。スコープ・Webhook設定を変更する場合は、ローカル用の `shopify.app.toml` にも必要な変更を反映する。
5. 下記の[Fly.ioへの切り替え](#flyioへの切り替え)に従い、ローカルのプレビューを解除して管理画面で表示を確認する。

### Fly.ioへの切り替え

1. ローカル開発サーバーをCLIの `q` または `Ctrl+C` で停止する。
2. `npm run dev:clean` または開発ストアのDev Consoleでローカルのプレビューを解除する。[開発プレビューの解除](https://shopify.dev/docs/apps/build/cli-for-apps/test-apps-locally)
3. 承認された開発ストアの管理画面からアプリを開き、Fly.io上のTestData JPが表示され、認証が通ることを確認する。

開発に戻るときは `npm run dev` または `npm run dev:wsl` でプレビューを起動する。プレビューの起動中は開発ストアでローカル版が表示されるため、Fly.ioで確認するときは再び上記の手順で切り替える。

### example.comが表示された場合の復旧

Fly.io上のアプリは稼働しているのに、Shopify管理画面でアプリを開くとexample.comの案内が表示される場合は、ローカル用の `shopify.app.toml` の設定がリリースされたと考えられる。2026年12月12日の発生時は、Fly.io向け設定の再リリース（手順3）で正常表示に戻った。

1. `curl -fsS https://testdata-jp-mvp.fly.dev/healthz` でFly.io上のアプリが稼働していることを確認する。
2. Dev Dashboardのバージョン履歴で、最新のアクティブなバージョンのアプリURLを確認する。
3. `shopify app config validate --config flyio` を実行してから `npm run deploy:shopify` でFly.io向けの設定を再リリースする。
4. ローカルのプレビューが残っている場合は `npm run dev:clean` で解除し、管理画面からアプリを開いて表示を確認する。

### 検証と復旧

- 生成した顧客・注文は生成した環境で削除する。Fly.ioの確認時は、生成・履歴表示・削除を済ませてからローカルに戻る。Webhookは承認された開発ストアの操作で確認する。
- 無通信で停止した後、管理画面を開いて自動起動し、再起動前の履歴が残ることを確認する。回復の確認時は、許可されたテストデータの生成中に `fly machine stop <Machine ID>` を実行し、再アクセス後に処理が回復することとShopify上で重複がないことを照合する。書き込み結果が不明だった対象の扱いは既存の回復処理に従う。
- バックアップ復元は実トークンを入れていない検証用DBで一度行う。`better-sqlite3` の `Database#backup` で検証用DBをバックアップし、別パスにコピーして `SQLITE_DB_PATH` を指定する。`npm run setup` と `PRAGMA integrity_check` を実行し、投入したセッション・生成履歴のテストレコードを読み出せることを確認する。
- MVP開発中は定期バックアップを設定しない。DBを失った場合は新規DBを初期化して再認証する。Shopifyに生成済みデータが残っている場合は、対象を確認して管理画面から片付ける。起動時のマイグレーションが失敗した場合は、ログと `SQLITE_DB_PATH` を確認し、移行を修正して再デプロイする。新規DBでの再開を選ぶ場合は `/data` 内の別パスを指定する。

### GitHub Actionsからのデプロイ

アプリ単位のFlyデプロイトークンを期限付きで発行し、GitHub Actionsのシークレット `FLY_API_TOKEN` に登録する。ワークフローが `develop` に入った後、Actionsの **Deploy to Fly.io** を `develop` から手動起動する。実行後にMachine数、ヘルスチェック、アプリの動作を確認する。このワークフローは `npm run deploy:flyio` と同じオプションでFly.io側だけを更新する。Shopify側のアプリ設定を変更するときは別途 `npm run deploy:shopify` でリリースする。[Fly.ioのGitHub Actions連携](https://docs.fly.io/launch/continuous-deployment-with-github-actions)

### WSL1のトンネル問題

標準の `shopify app dev` ではCloudflare Tunnelの起動に失敗した。詳細ログに `quic: transport closed: invalid IPTOS size` が出力された。HTTP/2指定により起動に成功したため、WSL1では上記のコマンドを使用する。WSL2移行やOS設定変更は現時点で不要。

`npm run dev:wsl` は `TUNNEL_TRANSPORT_PROTOCOL=http2 shopify app dev --config shopify.app.toml` を実行する。通常の起動には `npm run dev` を使う。

開発サーバー再起動後、開いていたアプリ画面からの遷移で `trycloudflare.com` の HTTP 530 が出た場合は、CLIの `Ready, watching for changes in your app` を確認し、Shopify管理画面のアプリ一覧から開き直す。530が続く場合は、レスポンスに含まれるCloudflareの1XXXエラーコードを確認する。[CloudflareのHTTP 530の説明](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-530/)

### MVPの開発環境とDocker

Shopifyアプリの開発とコーディングエージェントの実行は、引き続きWSL1のDebianで行う。MVPの実装中は起動・認証・Webhookなどの基本動作を確認する。複数プロセスからのSQLiteへの書き込みなど、並行動作の検証はMVP終盤に、その構成が必要になった時点で行う。

コンテナが必要になったら、WSL2上のDocker EngineにWSL1のDocker CLIから `DOCKER_HOST` を指定して接続する構成を試す。接続にはSSHを使える。この環境での接続は未検証。bind mountのパスはDocker Engineが動くホストを基準に解決される。開発ディレクトリのbind mountやボリュームを使った開発・検証が必要になった段階で、開発環境をWSL2に移す。[Dockerのリモート接続](https://docs.docker.com/engine/security/protect-access/)・[bind mountの仕様](https://docs.docker.com/engine/storage/bind-mounts/)

### ブラウザ

CLIの `p` はWindowsの意図しないブラウザを開くことがある。開発用ブラウザで対象ストアのShopify管理画面を開き、アプリ一覧からTestData JPを選択する。管理画面のアプリURLをブックマークしてもよい。Cloudflareの一時URLを固定値として保存しない。Windows既定ブラウザの変更は不要。

### 停止と確認

CLIで `q` または `Ctrl+C` を押し、`git status` を確認する。開発時に作成されたサンプル商品はストアに残り得る。

## Git運用

リポジトリは `git@github.com:yanoryuichi/shopify-test-data-jp.git`。既存のSSH接続で認証できることを確認済み。ローカルのコミット情報は設定済み。個人のメールアドレスや他アカウントの情報を資料に記載する必要はない。

`main` はリリース用の安定版、`develop` は開発の基点とする。作業ブランチは最新の `develop` から作成する。PRのマージ先は原則 `develop` とし、`main` へのマージはリリース時に行う。

コミットメッセージは英語で変更の目的を簡潔に記述する。ローカルに `develop` がない場合のブランチ作成手順は以下のとおり。

```bash
git fetch origin
git switch -c develop --track origin/develop
git switch -c docs/3-issue-workflow
git status
git diff
```

ローカルに `develop` がある場合は、`git switch develop` と `git merge --ff-only origin/develop` で同期してから作業ブランチを作成する。

コミット前に差分、秘密情報、生成物を確認する。初回テンプレートに行末空白の警告が1件あるが、初期状態を保存する目的で未修正。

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

このリポジトリの設定は個人アカウントに属する。前回の検証ではTypeとフィールドの定義一覧がHTTP 403を返し、GitHub CLIの認証に `read:user` を追加した後、両方の一覧を取得できた。スコープ追加はユーザーの承認を得て実施する。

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

Typeだけの更新は `PATCH` に `type` の名前を送る。Issue #5では `-f type=Research` で更新し、Order 10、Priority High、Effort Mediumを含む既存項目の維持を確認した。

フィールド値の `PATCH` では、送信する配列が既存値を置き換える挙動をIssue #20で確認した。既存値のあるIssueでは、直前のGETで取得した値から更新後の全フィールドを組み立てる。維持対象の値も含めて送信できることを確認し、更新対象だけの配列や空配列による上書きを避ける。名前と型で定義を照合して `field_id` を取得し、Number型は数値、単一選択は選択肢名を文字列で送る。Type・Fieldsの更新リクエストにはStatus、State、本文、Labelを含めず、更新後のGETでこれらと他のフィールド値を照合する。

以下の例はIssue #20のフィールド値を全置換する。対象・操作の承認を得て実行する。Order・Priority・Effort以外の値がある場合は、保持する値を送信配列に含めるか、更新を中断する。この例は全ページの取得に失敗した場合や、3項目以外の値が見つかった場合に、書き込み前に停止する。全ページの値の集計には `jq` コマンドを使う。`gh api` の `--slurp` は `--jq`・`--template` と併用できないため、`--slurp` の出力をパイプで `jq` に渡す。`pipefail` により、`gh api` の失敗もパイプラインの失敗として扱う。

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

Issue #20ではType DocsとOrder 5を設定した後に、Priorityだけを送るとOrderが外れることを再取得で確認した。全3フィールドをJSONで送信し、Order 5、Priority High、Effort Lowを確認した。Type Docs、Label `docs`、本文、コメント、`open` / `Backlog` も照合した。フィールド値専用エンドポイントの `POST` と `PUT` による書き込みは未検証。[フィールド値の追加・置換](https://docs.github.com/en/rest/issues/issue-field-values?apiVersion=2026-03-10#add-issue-field-values-to-an-issue)・[GitHub CLIのgh apiリファレンス](https://cli.github.com/manual/gh_api)

既存16件（#3、#5〜#19）ではTypeとLabelの一致を確認した。#5〜#19のOrderは10〜150を10刻みで設定し、#3のOrderと `closed` / `Done` を維持した。全16件についてState、Status、Priority、Effort、本文、コメント、Labelの維持を再取得で確認した。

2026年12月9日に [Issue #60](https://github.com/yanoryuichi/shopify-test-data-jp/issues/60) で、`--slurp` と `--jq` の併用がGitHub CLI 2.98.0で `the --slurp option is not supported with --jq or --template` となり、終了コード1で停止することを確認した。`| jq` に渡す修正後の手順では、#60のOrder以外の値を0件と判定した。存在しないIssueを指定した場合は、書き込み前に終了コード1で停止した。この場合は `pipefail` がなくても `jq` のエラーで停止したため、`pipefail` 単独の効果は未検証。#60には既存値がOrderだけだったため、Order 215だけを送信してOrder 215を同じ値で上書きした。更新後のGETでOrder 215、Type Docs、Label `docs`、本文、コメント0件、`open` / `In progress` の維持を確認した。Type・Priority・Effortの更新は行っていない。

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

2026年11月29日に [Issue #3](https://github.com/yanoryuichi/shopify-test-data-jp/issues/3) で検証した。一覧で7種類を取得し、変更前は `Backlog` だった。`Todo`、`In progress` の順で更新し、各更新後のGETで指定したStatusと `state: open` を確認した。

#3は [PR #4](https://github.com/yanoryuichi/shopify-test-data-jp/pull/4) 作成時に `In review`、マージ時に `Done` へ自動遷移し、クローズされた。自動遷移は [Issue #20](https://github.com/yanoryuichi/shopify-test-data-jp/issues/20) に記録された確認結果で、今回のAPI取得でもPRのマージと#3の `closed` / `Done` を確認した。#20では `Backlog` → `Todo` → `In progress` をAPIで更新し、各段階で `open` とType・Fields・Labelの維持を確認した。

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

初期設定ではユーザーがプライベートViewの表示と、[Issue #3](https://github.com/yanoryuichi/shopify-test-data-jp/issues/3) の `In progress` 列への表示を確認した。[Issue #20](https://github.com/yanoryuichi/shopify-test-data-jp/issues/20) の報告では、上記の最新設定でOrder昇順の表示も確認済み。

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

### 単体テストとテストデータ

`npm test` は `tests/` 配下の `*.test.ts` を Node.js 環境で一度実行する。開発中は `npm run test:watch` で変更を監視できる。テスト用の `vitest.config.ts` を使うため、アプリの起動やストアの認証情報は不要。

- 入力検証とデータ生成は、実際の Valibot と Faker.js を使って直接テストする。件数検証の境界値、日本語の氏名・都道府県の生成の再現性に加え、顧客・商品・注文の生成、複製、削除、Webhookなどの実装をテストから呼び出して確認する。
- Shopify APIなどの外部サービスに依存する処理は、サービスとの境界でレスポンスをモックする。必要に応じて成功・APIエラー・通信失敗を再現し、テストごとにモックを初期化する。DBが必要なテストでは、テスト専用のインメモリSQLiteまたは一時DBを使う。
- 固定のテストデータには架空のストア識別子や予約済みドメインのメールアドレスを使う。Gmail・Microsoftの個人向けメールの別名生成のテストは `foo@gmail.com` などの見本を使い、Shopify APIを模擬する。Faker.js の結果を比較する場合はテスト内でシードを設定し、特定の氏名に依存せず、形式や再現性を確認する。

機能を追加・変更するときは、生成件数・境界値・架空メール・ストア分離・ジョブ排他・部分失敗・削除対象制限をテストする。実際のShopify APIを変更する結合テストは専用開発ストアに限定し、対象・副作用を確認する。

### 入力検証と日本向けテストデータの利用例

以下は導入時（#7）に作成した、ローカルで実行できる利用例。アプリの件数の上限は[要件定義](requirements.md#生成データ)を参照する。

```js
import * as v from "valibot";

const countSchema = v.pipe(
  v.string(),
  v.trim(),
  v.regex(/^[0-9]+$/),
  v.transform(Number),
  v.safeInteger(),
  v.minValue(1),
);

const form = new FormData();
form.set("count", "10");
const result = v.safeParse(countSchema, form.get("count"));
// result.success が true のとき result.output は数値の 10
```

フォーム項目の欠損、空文字、負数、小数、数字以外の文字列、安全な整数の範囲外は検証エラーになる。

```js
import { fakerJA } from "@faker-js/faker";

const fullName = fakerJA.person.fullName();
const prefecture = fakerJA.location.state();
const exampleEmail = "testdata-1@example.com";
```

- サーバー側の生成処理で日本語ロケール `fakerJA` を使う。氏名は偶然一致する場合があり、一部の項目には英語のデータが使われる。
- メールは `example.com` などの予約済みドメインを固定し、アプリ側で同じストア内の一意性を確保する。例の固定文字列は形式の見本。アプリでの生成方法は[要件定義の顧客](requirements.md#顧客)を参照する。
- 電話番号は省略する。住所は郵便番号に対応する町域までとし、番地を省略して「テスト用・配送不可」と明記する。

[Valibot の `safeParse`](https://valibot.dev/api/safeParse/)・[Faker のロケール](https://fakerjs.dev/guide/localization.html)・[予約済みドメイン（RFC 2606）](https://datatracker.ietf.org/doc/html/rfc2606)・[生成データの要件](requirements.md#生成データ)

## Shopify公式資料・AI開発

- https://shopify.dev/docs/api/shopify-app-react-router/latest
- https://shopify.dev/docs/api/admin-graphql
- https://shopify.dev/docs/apps/build/cli-for-apps/networking-options
- https://shopify.dev/docs/apps/build/ai-toolkit
- https://github.com/Shopify/shopify-app-template-react-router

公式テンプレートのAGENTS.mdにあるShopify AI Toolkit利用指示を維持する。Codex CLI、Claude Codeなどのコーディングエージェントで開発し、CLAUDE.mdは `@AGENTS.md` の参照を維持する。エージェントホストへのツール導入はユーザーの事前承認を得る。認証情報はコミットしない。

## ライセンス管理

独自開発部分のライセンスは `LICENSE`（MIT License）、第三者の素材の表示は `THIRD_PARTY_NOTICES.md` で管理する。

- フォント・画像・ソースコードなど第三者の素材をリポジトリに追加・更新・削除する場合は、配布元、ライセンス、改変の有無、商標を確認し、`THIRD_PARTY_NOTICES.md` を更新する。既存の著作権・ライセンス表示は、対象の素材が残る限り削除しない。
- 依存パッケージを追加する場合は `package-lock.json` の `license` を確認し、コピーレフトやライセンス不明のものは採用前にユーザーに確認する。
- リポジトリではソースコードだけを配布する。`node_modules` を含むDockerイメージやビルド成果物を第三者に配布する場合は、同梱するパッケージとネイティブバイナリのライセンス表示を別途確認する。

## ドキュメント管理

READMEはアプリの概要・機能・公開状況、setup.mdは第三者向けの環境構築手順、AGENTS.mdはエージェントの指示、requirements.mdは仕様、ui-design.mdは画面と操作、architecture.mdは設計、development.mdは開発方法、roadmap.mdは進捗を記載する。仕様変更時は該当資料を更新する。CHANGELOG.mdは公式テンプレートの変更履歴として保存し、本アプリの変更は追記しない。元のREADMEはGitの初回コミットから参照できる。
