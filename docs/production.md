# 公開用環境の構築と運用

Shopify App Storeへの公開申請の前に行う、公開用環境の構築、運用、障害対応の手順をまとめる（#95）。

- **公開用環境は未構築で、この手順は公開用環境では未検証。** 現在あるのは設定ファイルのひな形だけで、アプリ登録、Fly.ioのアプリ、デプロイ、申請は行っていない。
- 構築、デプロイ、費用が発生する操作は、実行の直前に対象・影響・費用を確認し、ユーザーの承認を得て行う。
- 公式資料は2026年12月25日に確認した。申請前に再確認する。
- 性能要件、負荷試験、高可用性、スケールアウトは対象外とする。

現在の検証環境（以下「開発用」）の操作は[開発ガイド](development.md#flyio-mvp検証環境)、データの保持期間と要件への対応は[保護対象顧客データの取り扱い](protected-customer-data.md)を参照する。

## 環境の構成

| 項目 | ローカル | 開発用（Fly.io） | 公開用（未構築） |
|---|---|---|---|
| Shopifyのアプリ設定 | `shopify.app.local.toml` | `shopify.app.development.toml` | `shopify.app.production.toml.example`（ひな形） |
| Shopifyのアプリ登録 | 開発用と共用 | 既存の登録 | 新しく作る |
| Fly.ioの構成 | なし | `fly.development.toml` | `fly.production.toml.example`（ひな形） |
| Fly.ioのアプリ・DB・Secrets | なし（DBは `data/app.sqlite`） | `testdata-jp-mvp` | 新しく作る |
| デプロイ元 | 作業ブランチ | `develop` | `main` |
| GitHub Actions | なし | `deploy-fly.yml` | `deploy-fly-production.yml.example`（ひな形） |
| デプロイトークン | なし | `FLY_API_TOKEN` | `FLY_API_TOKEN_PRODUCTION` |
| Machineの最小稼働数 | なし | 0（無通信で停止） | 1（常時稼働） |
| 定期スナップショット | なし | 無効 | 1日1回、保持1日 |

どちらも東京リージョン（`nrt`）、共有CPU、512MB、Machine 1台、Volume 1GBとする。SQLiteのVolumeは複数のMachineで共有できないため、台数を増やさない。

`shopify.app.toml` と `fly.toml` は置かない。環境の指定を忘れたコマンドが既定の設定で動くことを減らすためだが、**省略すれば必ずエラーになるわけではない。** Shopify CLIは、`shopify app config use` などで選んだ設定があると、`--config` を省略してもその設定で実行する。Fly.ioのCLIも、`-a` のほかに環境変数 `FLY_APP` で対象が決まる場合がある。[Shopifyの公式資料](https://shopify.dev/docs/apps/build/cli-for-apps/manage-app-config-files)

このため、環境に作用するコマンドでは次を必須とする。

1. `shopify app` のコマンドには `--config`、`fly` のコマンドには `--config` か `-a` を必ず付ける。npm scriptsがある操作は、それを使う。
2. 公開用の設定を `shopify app config use` で既定にしない。
3. アプリ設定をリリースする前に `shopify app config validate --config <環境>` を実行し、ファイル名と、その中の `client_id`・`application_url` が対象の環境のものか確認する。
4. リリースの確認画面で、アプリ名と変更内容（URL、スコープ、Webhook）を確認してから承認する。`--allow-updates` などで確認を省略しない。

## 構築手順

### 1. 費用とアカウントの確認

1. Fly.ioの料金を確認する。常時稼働のため、CPU・RAMは24時間分、Volumeは停止中も課金される。Freeプランの無料枠（月5米ドル、Machine 3台まで）は、開発用を含む個人組織の全体で使う。超過するとDeveloperプランに自動で移行し、課金される。請求画面の契約と使用量を見て判断し、料金表だけで無料と断定しない。[料金](https://docs.fly.io/about/pricing)・[Freeプラン](https://docs.fly.io/about/free-plan)
2. [アカウントの確認](#アカウントと認証情報)を済ませる。

### 2. Shopifyのアプリ登録

1. Dev Dashboardで公開用のアプリを新しく作る。開発用の登録は流用しない。
2. `shopify.app.production.toml.example` を `shopify.app.production.toml` にコピーし、`REPLACE_` で始まる値を公開用のClient IDとホスト名に置き換える。スコープとWebhookは `shopify.app.development.toml` と同じ内容に保つ（テストで照合している）。
3. `shopify app config validate --config production` で確認する。

### 3. Fly.ioのアプリ

1. `fly.production.toml.example` を `fly.production.toml` にコピーし、`REPLACE_` で始まる値を置き換えて、`fly config validate --strict --config fly.production.toml` で確認する。
2. 承認を得て `fly apps create <公開用アプリ名> --org <組織>` を実行する。
3. Fly.ioのSecrets画面で、公開用の `SHOPIFY_API_KEY`、`SHOPIFY_API_SECRET`、`SHOPIFY_APP_URL` を登録する。開発用の値を使わない。`SHOPIFY_APP_URL` は `fly.production.toml` の `[build.args]` と同じ値にする。
4. 置き換えた2つのTOMLは秘密情報を含まないため、レビューを経て `main` に含める。
5. `main` の確認済みのソースから `fly deploy --config fly.production.toml --remote-only --ha=false` を実行する。GitHub Actionsを使う場合は[デプロイ](#デプロイ)を参照する。
6. `/healthz` が200を返した後に、`shopify app deploy --config production` でアプリ設定をリリースする。順序を逆にすると、受け口がない状態でWebhookが届く。

### 4. 構築後の確認

`<app>` は公開用のアプリ名に置き換える。

| 確認 | 方法 |
|---|---|
| Machineが1台で、ヘルスチェックが通る | `fly status -a <app>`、`fly checks list -a <app>` |
| 無通信でも停止しない | 1時間以上アクセスせずに `fly status -a <app>` |
| HTTPSへ転送される | `curl -sI http://<ホスト>/healthz` が301でHTTPSを示す |
| Volumeが1個で暗号化されている | `fly volumes list -a <app>` の `ENCRYPTED` が `true` |
| スナップショットが有効で、保持が1日 | `fly volumes show <Volume ID> -a <app>` |
| スナップショットが取得され、1日で消える | 2日以上、`fly volumes snapshots list <Volume ID> -a <app>` を記録する |
| データが再起動後も残る | 承認を得て `fly machine restart <Machine ID> -a <app>` を実行し、履歴を確認する |
| 期限切れデータの消去が1時間ごとに成功する | [ログ](#ログ) |

`scheduled_snapshots` と `snapshot_retention` は、`fly deploy` が新しく作るVolumeにだけ適用される。既存のVolumeは `fly volumes update <Volume ID> --scheduled-snapshots=true --snapshot-retention 1 -a <app>` で変更する。新しい保持期間は、取得済みのスナップショットには適用されない。[スナップショット](https://docs.fly.io/volumes/snapshots)

### 5. IP allowlist

すべての公開アプリに、有効なNetwork policyが必要となる。[公式資料](https://shopify.dev/docs/apps/build/dev-dashboard/ip-allowlist)

対象は、アプリのトークンを使う**Admin APIへの送信元**だけで、マーチャントからアプリへのアクセスやWebhookの受信は制限しない。Fly.ioの送信元IPは変わり得るため、公式資料がFly.ioの例で案内しているASN方式を第一候補とする。

| 方式 | 費用 | 許可される範囲 |
|---|---|---|
| ASN + 国（第一候補） | なし | Fly.ioのASNのうち、日本と判定されたIP。同じ範囲にいる他のFly.io利用者も含む |
| 固定送信元IP | 1リージョン月約3.60米ドル | 自分のアプリだけ。採用する場合は費用の承認を得る |

**ASNと国の確認。** Fly.io, Inc. 名義のASNとして `AS40509` が登録・経路広告されていることを、RIPEstatで確認した。東京のMachineが実際にこのASNから送信しているか、Shopifyが使うGeoLiteで日本と判定されるかは**未確認**で、次の手順で確定する。

1. 公開用アプリから開発ストアのAdmin APIを実行する。開発プレビューの要求は対象外なので、確認に使わない。
2. Dev Dashboardの **Logs** で、種類をGraphQL requestにして **Client IP** を控える。Fly.ioはIPv6でも送信するため、IPv4とIPv6の両方を見る。IPアドレスは公開のIssueに書かない。
3. 各IPのASNを、RIPEstatなどで確認する。

**設定。**

1. アプリの **Settings → IP allowlist → Create policy** を開き、**Allow some external requests** を選ぶ。
2. **Add rule → Networks (ASN)** で、確認したASNと、**Countries** に `JP` を指定する。
3. **Assigned apps** が公開用アプリだけであることを確認する。開発用アプリの設定は変更しない。
4. **Test policy** で、直近の要求を判定する。遮断される自分の要求があれば、表示されたASN・国を確認して規則を見直す。**Unverifiable IP** は、有効にすると遮断される。
5. **Enforced** にして保存し、**All changes applied** になるまで待つ（最大30分）。
6. アプリからの要求が成功することと、範囲外のアドレスからの要求が403になることを確認する。範囲外からの確認にはトークンが必要なため、開発ストアの短期のトークンだけを使い、画面・履歴・ログに残さない。

国が日本と判定されない場合や、判定が安定しない場合は、国の指定を外して範囲を広げるか、固定IPにするかを独自に決めず、ユーザーに確認する。設定後に403が続く場合は、**Not enforced** に戻して影響を止め、LogsのIPを確認する。

## デプロイ

- 自動デプロイは行わない。Fly.ioへのデプロイと、Shopifyのアプリ設定のリリースは別の操作である。
- 新しいWebhookの受け口を追加する場合は、Fly.ioを先にデプロイし、その後でアプリ設定をリリースする。受け口をなくす場合は逆の順序とする。
- GitHub Actionsを使う場合は、`.github/workflows/deploy-fly-production.yml.example` を `deploy-fly-production.yml` にコピーし、`develop`（既定のブランチ）と `main` の両方に含める。手動起動は既定のブランチにあるワークフローだけが対象になり、実行には選んだブランチの内容が使われる。`main` 以外を選ぶとジョブは実行されない。
- デプロイの後に、`/healthz`、`fly status`、[ログ](#ログ)の消去の成功を確認する。

## ロールバック

コード、アプリ設定、Secrets、DBは別々に管理されている。**1つを戻しても、ほかは戻らない。**

| 対象 | 手順 |
|---|---|
| アプリのコード | `fly releases --image -a <app>` で以前のイメージを確認し、承認を得て `fly deploy --config fly.production.toml --image <イメージ> --ha=false` を実行する。構成は現在の `fly.production.toml`、Secretsは現在の値が使われる |
| Shopifyのアプリ設定 | `shopify app versions list --config production` でバージョンを確認し、`shopify app release --config production --version <バージョン>` を実行する。Dev Dashboardの **Versions** からも行える |
| Secrets | 正しい値をSecrets画面で登録し直す |
| DB | [復元](#復元)を参照する |

- Fly.ioは、古いイメージを削除することがある。見つからない場合は、対象のコミットからビルドし直す。[ロールバックの公式資料](https://docs.fly.io/blueprints/rollback-guide)
- 以前のアプリ設定に戻すと、その時点のURL・スコープ・Webhookになる。必須のコンプライアンスWebhookが含まれるバージョンだけに戻す。
- 起動時のマイグレーションは元に戻らない。古いコードが新しいスキーマで動く保証はなく、現時点では後方互換性の対策もしない。本番運用を始める前に、移行の方針を決める。

## 日常の確認

運営者は1人で、自動通知の機能はない。ヘルスチェックに失敗してもFly.ioは要求の転送を止めるだけで、Machineを自動では再起動しない。[ヘルスチェック](https://docs.fly.io/reference/health-checks)

| 頻度 | 確認 | 異常時 |
|---|---|---|
| 毎日 | `fly status` と `/healthz`。直近2時間の[ログ](#ログ)に消去の成功がある | [Machineの停止](#machineの停止とヘルスチェックの失敗)、[消去の失敗](#期限切れデータの消去の失敗) |
| 毎日 | Dev Dashboardの **Logs** で、種類がWebhook、状態が失敗の配信。必須Webhookの失敗は1件でも調べる | [Webhookの配信の失敗](#webhookの配信の失敗) |
| 毎週 | [運営者の記録](#運営者の記録)の消去・匿名化、[開示要求](development.md#顧客データの開示要求への対応)、[監査ログ](protected-customer-data.md#監査ログ)、スナップショットの件数と保持期間、Admin APIの送信元IP | 各手順。想定外のアクセスは[インシデント対応](protected-customer-data.md#インシデント対応) |
| 毎月 | Fly.ioの使用量、デプロイトークンの期限、[アカウント](#アカウントと認証情報)のアクセス権限 | 更新・削除 |

毎日の確認は、消去の期限に対する[余裕が1日弱](#消去の期限とバックアップ)しかないためである。毎日確認できない期間がある場合は、公開を始める前に、通知の仕組みや期限の短縮を検討する。

### ログ

ワーカーは、起動時と1時間ごとに期限切れのデータを消去し、結果を出力する。コンプライアンスWebhookは、本文を拒否した理由を出力する。

| 出力 | 意味 |
|---|---|
| `Expired data erasure succeeded.` | 成功。1時間ごとに出る。対象がなくても出る |
| `Expired data erasure failed.` | 失敗。続く行はエラーの種類と発生箇所だけで、本文は出さない。1分後に再試行し、成功するまで生成ジョブを実行しない |
| `Unexpected <トピック> payload: <項目>: <検証の種類>, …` | コンプライアンスWebhookの本文が想定と違い、400で拒否した。項目の位置と型だけで、値は出さない。Shopifyの再送が終わる前に原因を直す |
| `The store in the <トピック> payload is not that of its header` | 本文とヘッダーのストアが一致せず、400で拒否した |

消去の結果がどちらもない場合は、Machineが停止しているか、ワーカーが動いていない。

```bash
fly logs --no-tail -a <app> | grep 'Expired data erasure'
```

`fly logs --no-tail` は直近の行だけを表示する。それより前は、Fly.ioのダッシュボードで確認する。

| 記録 | 保持期間 |
|---|---|
| Fly.ioのログ | 7日。Fly.ioの保管用の写しは、米国のS3で30日 |
| Fly.ioの障害調査用のトレース（通信の一部を抽出。接続元のIPアドレスを含む） | 米国で最長60日 |
| Dev DashboardのLogs | 30日。一度に表示できる範囲は7日。広い範囲では抜粋の場合がある |
| アプリの監査ログ | 90日 |

[Fly.ioの回答（COMPLIANCE-12）](https://fly.io/legal/security-questionnaire/)・[Dev DashboardのLogs](https://shopify.dev/docs/apps/build/dev-dashboard/monitoring-and-logs#logs)

## 障害対応

データやトークンの漏えいが疑われる場合は、復旧より先に[インシデント対応](protected-customer-data.md#インシデント対応)に従う。

### Machineの停止とヘルスチェックの失敗

1. `fly status`、`fly checks list`、`fly logs --no-tail` で状態と原因を確認する。
2. 停止していれば `fly machine start <Machine ID> --wait -a <app>`、起動しているのに応答がなければ `fly machine restart <Machine ID> -a <app>` を実行する。中断したジョブは、起動時に再開される。
3. 起動しない場合は、直前のデプロイが原因なら[ロールバック](#ロールバック)、Volumeの障害なら[復元](#復元)に進む。Fly.ioの障害は、公式のステータスページで確認する。
4. ログで、起動後の消去の成功を確認する。
5. 4時間を超えて停止していた場合は、Shopifyの再送（4時間で8回）が終わっている可能性があるため、[停止中の配信を照合](#webhookの配信の失敗)する。
6. 消去が24時間近く動いていなかった場合は、期限を超えたデータの有無と超過の時間を、個人データを含めずに記録する。

### 期限切れデータの消去の失敗

1. ログのエラーの種類と発生箇所から、原因を確認する（空き容量、DBのロック、マイグレーションなど）。空き容量は `fly ssh console -a <app> -C "df -h /data"` で確認する。
2. 原因を取り除き、手動で実行する。CLIはどのコマンドでも、最初に同じ消去を行う。終了コードが0で一覧が表示されれば成功している。

   ```bash
   fly ssh console -a <app> -C "sh -c 'cd /app && npm run data-requests -- list'"
   ```

3. 次の1時間以内に、ログにも成功が出ることを確認する。

### Webhookの配信の失敗

Shopifyは、失敗した配信を4時間に最大8回再送した後にやめる。失敗が続くと、購読そのものが削除される。

1. Dev Dashboardの **Logs** で、種類をWebhookにし、`app/uninstalled`・`customers/data_request`・`customers/redact`・`shop/redact` を1つずつ絞り込む。範囲を狭め、抜粋ではなく全件を確認する。
2. 最後の試行まで失敗した配信を抽出する。各配信の詳細で、ストアと、HTTPヘッダーの `X-Shopify-Triggered-At` を確認する。
3. 次のとおり補う。

   | トピック | 対応 |
   |---|---|
   | `app/uninstalled`、`shop/redact` | [消去の再実行](#消去の再実行) |
   | `customers/redact` | 本文の顧客ID・注文IDが必要。Dev DashboardのLogsにはヘッダーと本文のサイズだけが表示され、本文は確認できない（2026年12月27日に確認）。Shopify Supportに相談し、期限（受信から30日）までに解決する |
   | `customers/data_request` | 本文は同じく確認できない。ストア所有者に連絡して要求の内容を確かめる |

4. 購読が削除されていた場合は、`shopify app deploy --config production` でアプリ設定をリリースし直す。

**既知の制約。** `app/uninstalled` と `shop/redact` の両方を受信できなかったストアは、アプリでは検出できず、データが残り続ける。30日を過ぎると配信の記録も確認できない。30日近く照合できなかった場合は、Dev Dashboardのインストール中のストアの一覧と、アプリが記録しているストアを照合する。一致しないストアの扱いは、Shopify Supportとユーザーに確認して決める。

### 消去の再実行

受信できなかった `app/uninstalled`・`shop/redact` と同じ消去を行う。対象のストアと時刻を配信の記録と照合してから実行する。**指定した時刻までのデータは元に戻せない。**

```bash
npm run replay-erasure -- app/uninstalled example.myshopify.com 2027-01-15T03:04:05Z
npm run replay-erasure -- shop/redact example.myshopify.com 2027-01-17T03:04:05Z
```

- 時刻は `X-Shopify-Triggered-At` の値とし、タイムゾーンを含める。試行の時刻は使わない。
- 両方が必要な場合は、アンインストールを先に実行する。同じ指定で繰り返しても結果は変わらない。
- 再インストールされている場合は、Webhookを受信したときと同じ規則で、後のデータを残す。
- 実行のたびに、保持期間を過ぎたデータも消去する。28日以上前のアンインストールを指定した場合は、ストアの全データがその場で消去され、ワーカーの実行を待たない。
- 監査ログには `operator` の `erase` として記録する。
- DBを失うと監査ログも失うため、実行したトピック・ストア・指定した時刻・実行日時を、[運営者の記録](#運営者の記録)に残す。

Fly.ioでは、`fly ssh console -a <app>` で接続し、`/app` で実行する。

### 運営者の記録

CLIによる開示の完了（`data-requests -- complete`）と消去の再実行（`replay-erasure`）は、Webhookではないため、Shopifyの配信記録に残らない。監査ログも同じDBにあり、復元すると失われる。このため、実行のたびに、DBの外の非公開の記録に次を残す。

- 実行日時、コマンドの種類、ストア、要求IDまたは指定した時刻
- 顧客ID、メールアドレス、抽出したデータは書かない

**保持期間。** ストアと要求IDはマーチャントのデータにあたるため、復元に必要な間だけ残す。

| 記録 | 保持期間 |
|---|---|
| ストアを特定できる項目（ストア、要求ID、指定した時刻） | 操作より前に取得したスナップショットがすべて消えるまで（保持1日なら通常は約1日）。消えたことを `fly volumes snapshots list` で確認して消去する。スナップショットが残っていても、**対象ストアのアンインストールから30日以内**に必ず消去する |
| 匿名化した証跡（実行日、コマンドの種類、結果） | 90日。ほかの記録と合わせてもストアや顧客を再特定できない形にする |

- 消去・匿名化は操作の翌日以降に行い、[毎週の確認](#日常の確認)で残っていないか確かめる。記録の写しやバックアップからも消去する。
- アンインストールから30日を過ぎて消去を再実行した場合は、ストアを特定できる項目を残さない。
- 項目を消去した操作より前のスナップショットは、照合できないため運用に戻さない。

実行がなかったことも復元時に確かめられるように、[毎週の確認](#日常の確認)で、実行の有無を記録する。

## バックアップと復元

Fly.ioの定期スナップショットだけを使う。外部のバックアップやDB独自の暗号化は追加しない。

- Volumeは既定で暗号化され（LUKS2、AES-256）、スナップショットも暗号化されたまま保存される。保存先はリージョンにかかわらず米国（AWS S3 us-east-1）。[Fly.ioの回答（DATA-6、DATA-7）](https://fly.io/legal/security-questionnaire/)
- スナップショットは1日1回のため、復元すると最大で約1日分の記録を失う。その間に生成したデータは、Shopifyに残っていてもアプリの履歴から削除できない。共通タグ `testdata-jp` で確認するよう、利用者に案内する。

### 復元

元のVolumeが読める場合は、そのまま使う方がよい。復元は、Volumeを失った場合か、DBが壊れた場合に限る。

1. 障害の時刻と、使うスナップショットの取得時刻を記録する。公開を止める。`fly machine stop` だけでは、要求が届くと自動で起動するため、`fly.production.toml` の `auto_start_machines` を `false` にして反映してから停止する。
2. 承認を得て、同じリージョンに新しいVolumeを作る。元のVolumeはまだ削除しない。

   ```bash
   fly volumes snapshots list <Volume ID> -a <app>
   fly volumes create app_data --snapshot-id <スナップショットID> --region nrt --size 1 --snapshot-retention 1 -a <app>
   ```

3. 復元したVolumeを、公開サービスを持たない一時的なMachineにマウントする。アプリは起動しない。`/app` で `npm run setup` と `npm run data-requests -- list` を実行し、マイグレーションの適用と期限切れのデータの消去を行う。続けて、`PRAGMA integrity_check` が `ok` を返すことを確認する。
4. スナップショットの取得時刻以降の `app/uninstalled`・`shop/redact`・`customers/redact`・`customers/data_request` を、成功した配信も含めてDev DashboardのLogsで洗い出す。復元したDBには、その処理の記録がない。
5. [消去の再実行](#消去の再実行)と、[配信の失敗](#webhookの配信の失敗)の表に従って補う。
6. [運営者の記録](#運営者の記録)で、スナップショットの取得時刻以降に行った操作を洗い出し、やり直す。取得より前に受けた開示要求を取得後に完了していると、復元で未対応に戻り、消去した顧客ID・メールアドレス・隔離データも復活する。
   - 開示の完了: `npm run data-requests -- list` で `open` に戻った要求を記録と照合し、完了済みの要求に `npm run data-requests -- complete <ストア> <要求ID>` を再実行する。回答は済んでいるため、`show` は実行しない。
   - 消去の再実行: 記録した同じ指定で `npm run replay-erasure` を実行する。
7. 次のすべてを満たす場合だけ、復元したVolumeを運用に使う。**1つでも確認できなければ運用に戻さず**、空のVolumeで開始し、利用者に再認証してもらう。
   - 手順4の期間の配信を、抜粋ではなく全件確認できた。
   - 必要な消去をすべて再実行でき、対象のデータが残っていない。
   - `customers/redact` がないか、対象の顧客を特定して消去できた。
   - 運営者の記録がそろっており、取得後の開示の完了と消去をすべてやり直した。`open` の要求は、実際に未対応のものだけになっている。
8. 公開用のMachineに切り替え、自動起動の設定を戻し、[構築後の確認](#4-構築後の確認)を行う。
9. 一時的なMachineと使わないVolumeを、対象を確認し、承認を得て削除する。削除したVolumeは、Fly.ioに24時間残る。

手順3と8のMachineの操作は、公開用環境の構築時に架空のデータで実施し、実際のコマンドと所要時間を記録する。

ローカルでは、架空のデータを入れた一時DBで、バックアップ、復元、マイグレーション、整合性の確認、期限切れの消去、取得後のアンインストールとストア消去の再実行を確認した（2026年12月25日）。Fly.ioのスナップショットからの復元は**未検証**。

### 消去の期限とバックアップ

アンインストールしたストアのデータは、30日以内にバックアップからも消去する必要がある。`shop/redact` が届かない場合や、未回答の開示要求がある場合が最も長い。

| 段階 | 経過（最長） |
|---|---|
| アプリのDBからの消去（28日 + 確認の間隔1時間） | 28日と1時間 |
| 直前のスナップショットの期限切れ（1日） | 29日と1時間 |
| 期限までの余裕 | 約23時間 |

次の場合は30日を超え得る。

| 要因 | 影響 |
|---|---|
| Machineの停止や消去の失敗が約23時間続く | 停止した時間だけ遅れる |
| スナップショットの削除が、保持期間の終了より遅れる | 実際の時刻は未測定 |
| Fly.ioがVolumeを別のホストへ移す | 移動元の写しが**7日間**残る。消去の直前に移されると、約35日になる。[Fly.ioの回答（COMPLIANCE-37）](https://fly.io/legal/security-questionnaire/) |

**申請前の必須事項。** 実際の取得・削除の時刻を測り、上の要因を含めて対策を決める。候補は、DBから消去するまでの期間（`holdLimitMs`、28日）の短縮。たとえば21日にすると、移動元の写しの7日を加えても約28日になる。短縮すると、未回答の開示要求に答えられる期間も短くなるため、ユーザーに確認して決める。現時点では変更していない。

## アカウントと認証情報

運営者は本人1人とする。次の確認は**運営者本人が行い**、結果は実施日と可否だけを記録する。秘密情報、復旧コード、設定画面の画像を、チャット・GitHub・ログに出さない。[Shopifyの公式資料](https://shopify.dev/docs/apps/build/security/infrastructure-and-accounts/protect-the-accounts-that-control-your-app)

| 対象 | 確認すること |
|---|---|
| 登録メールアカウント | パスキー、または二要素認証。ほかのアカウントのパスワードを再設定できるため、最初に確認する |
| Shopify | 二段階認証。組織のメンバー、権限、緊急時の開発者連絡先 |
| Fly.io | 二要素認証。GitHubやGoogleでログインしている場合は、その提供元の設定。組織のメンバーと、有効なトークンの一覧 |
| GitHub | パスキー、または二要素認証。リポジトリの共同編集者、連携アプリ、Deploy key、Actionsのシークレット |

- パスキーに対応するサービスでは、2つ以上登録する。対応しない場合は認証アプリを使い、SMS・メールのコードは、ほかに方法がない場合だけにする。
- パスワードは固有の強固なものとし、復旧コードはオフラインで保管する。
- 使わないメンバー、トークン、連携を削除する。

**デプロイトークン。** アプリ単位で、有効期限を付けて発行する。`--expiry` を省略すると20年になる。

```bash
fly tokens create deploy --name github-production --expiry 2160h -a <app>
```

出力は、`FlyV1 ` を含めた全体をGitHubのシークレット `FLY_API_TOKEN_PRODUCTION` に登録し、画面と履歴に残さない。上の例は90日。更新時は、新しいトークンでのデプロイを確認してから、`fly tokens list -a <app>` でIDを確認し、`fly tokens revoke <ID>` で古いものを失効させる。

**Client secret。** 漏えいした場合は、Dev Dashboardで更新し、Fly.ioのSecretsに反映する。

## 申請前チェックリスト

公開用環境での確認が済むまで、[申請回答案](protected-customer-data.md#データ保護の設問)の「回答できる条件」を満たしたことにしない。

- [ ] 費用の承認を得て、公開用のアプリ登録、Fly.ioのアプリ、DB、認証情報を開発用と分けて作成した
- [ ] [構築後の確認](#4-構築後の確認)をすべて行った（HTTPS、暗号化、常時稼働、永続化、スナップショット）
- [ ] 1時間ごとの消去の成功を、48時間以上続けて確認した
- [ ] スナップショットの取得と削除の実際の時刻を測り、[30日の期限への対策](#消去の期限とバックアップ)を決めた
- [ ] 架空のデータで、[復元](#復元)の全手順を実施した（取得後に完了した開示要求のやり直しを含む）
- [ ] [運営者の記録](#運営者の記録)の保管場所と、期限までに消去・匿名化する方法を決めた
- [ ] 送信元のASNと国を確認し、[IP allowlist](#5-ip-allowlist)を有効にして、許可と拒否を確認した
- [ ] コードとアプリ設定の[ロールバック](#ロールバック)を、それぞれ一度行った
- [ ] 公開用のアプリのClient IDで、マーケット主導の配送への互換性を[申告フォーム](https://shopify.dev/docs/apps/build/orders-fulfillment/market-driven-shipping/upgrade-your-app#confirm-compatibility)から申告し、インストール時の警告が消えたことを確認した。申告はClient IDごとで、反映に最大48時間かかる。分割配送と店舗受け取りへの対応は検証していないため、申告に含めない（#134）
- [ ] 必須Webhookの実際の配信と、配信の記録で本文の顧客IDを確認できるかを調べた（#99）
- [ ] [アカウントと認証情報](#アカウントと認証情報)を本人が確認した
- [ ] [日常の確認](#日常の確認)を続けられる体制と、障害に早く気づく方法を決めた
- [ ] 本番運用開始後の、DBのマイグレーションの方針を決めた
- [ ] `https://<ホスト>/third-party-licenses.txt` が表示される
- [ ] [公開ウェブサイトの申請前の事項](website.md#申請前に残る事項)を終えた（サポート用メールアドレスの差し替えと受信確認、文書の正式な内容の確認）
- [ ] 公式資料の要件と期限を再確認した
