# 開発ロードマップ

2026年11月時点。完了は実際に確認された事項に限定する。

## Phase 1: 初期環境構築（完了）

- [x] アプリ名・開発理念・日本向け方針の決定
- [x] 技術スタック・ルート配置方式の決定
- [x] WSL1 DebianでShopify CLIのReact Routerテンプレート生成
- [x] Shopifyアプリと開発ストアの関連付け
- [x] GitHubリポジトリ作成、初回コミット・push（5e2c919）
- [x] Cloudflare TunnelのQUIC問題をHTTP/2で回避
- [x] Prisma・SQLite初期化、Webhook受信、管理画面表示
- [x] サンプル商品生成によるAdmin GraphQL API動作確認

## Phase 2: 開発基盤（次の作業）

MVPはWSL1のDebianで進める。コンテナが必要な場合はWSL2上のDocker Engineへの接続を試し、ボリュームを使った開発・検証が必要になった段階で開発環境をWSL2に移す。複数プロセスからのSQLiteへの書き込みの検証は、MVP終盤に必要になった時点で行う。[MVPの開発環境とDocker](development.md#mvpの開発環境とdocker)

- [x] README、AGENTS.md、設計資料の初版をレビューし、`develop` に反映
- [x] `origin/develop` を追跡するローカルの `develop` と、作業ブランチ `chore/dev-setup` を作成
- [x] 変更前のgit statusとlint、typecheck、buildの結果を確認
- [x] WSL1用 `dev:wsl` スクリプトを作業ブランチに追加
- [x] GitHub Issues運用を文書化して `develop` に反映（[#3](https://github.com/yanoryuichi/shopify-test-data-jp/issues/3)、`closed` / `Done`）。[PR #4](https://github.com/yanoryuichi/shopify-test-data-jp/pull/4) の作成時に `In review`、マージ時に `Done` へ自動遷移したことを確認
- [x] プライベートView `Development Board` でStatus別の列とOrder昇順の表示を確認（[作成手順](development.md#development-boardの作成手順)）
- [x] 既存16件のTypeとLabelの一致、#5〜#19のOrder 10〜150、#3の `closed` / `Done` 維持を確認
- [x] Issue Types・Issue Fieldsの運用を文書化して `develop` に反映（[#20](https://github.com/yanoryuichi/shopify-test-data-jp/issues/20)、[PR #21](https://github.com/yanoryuichi/shopify-test-data-jp/pull/21)）
- [ ] コーディングエージェント共通のPR作成準備完了の通知ルールと、`Backlog` / `Todo` からのStatus変更ルールを文書化（[#47](https://github.com/yanoryuichi/shopify-test-data-jp/issues/47)、作業ブランチ `docs/47-pr-ready-notification`、PR作成・マージ待ち）
- [x] DrizzleとShopify公式セッションストレージの互換性調査と、WSL1での `better-sqlite3` の基本動作確認（[#5](https://github.com/yanoryuichi/shopify-test-data-jp/issues/5)）
- [x] 公式テンプレートのPrismaセッション保存を、Shopify公式のDrizzleアダプターと `better-sqlite3` に切り替える（[#6](https://github.com/yanoryuichi/shopify-test-data-jp/issues/6)）
- [x] 開発ストアで起動・認証・サンプル商品生成、ローカルでスコープ更新・アンインストールWebhookの回帰確認
- [x] Valibot・Faker.jsの導入（[#7](https://github.com/yanoryuichi/shopify-test-data-jp/issues/7)）
- [x] Vitestによるテスト環境の構築（[#8](https://github.com/yanoryuichi/shopify-test-data-jp/issues/8)）。フォーム入力の境界値と日本語データ生成の再現性を確認する13件のテストを追加し、ローカルで `test`・`lint`・`typecheck`・`build` が通過
- [ ] GitHub ActionsによるCIの構築（[#9](https://github.com/yanoryuichi/shopify-test-data-jp/issues/9)）。ワークフローと[実行手順](development.md#github-actionsによるprの品質チェック)を追加。成功と失敗検出の検証結果は [PR #26](https://github.com/yanoryuichi/shopify-test-data-jp/pull/26) に記録する。
- [x] .gitignoreと.dockerignoreにSQLite関連ファイルを追加
- [ ] Dockerでマイグレーションとアプリ起動を確認
- [ ] npmパッケージ名・pnpm用設定・不要なテンプレート資料の整理（必要性確認後）

変更前のテンプレート（`d770081`）では、Node.js 26.9.0 / npm 11.19.1で `npm run lint`、`npm run typecheck`、`npm run build` がすべて成功した。ビルド時にReact Router v8への移行に関する警告が出力された。

[#6](https://github.com/yanoryuichi/shopify-test-data-jp/issues/6) のローカル検証では、WSL1 Debian / Node.js 26.14.0で `lint`・`typecheck`・`build` が通過した。一時DBで初回と再実行時のマイグレーション、ビルド済みアプリの起動、Webhookの署名検証、スコープ更新、アンインストールと再送、別ストアのセッション保持を確認した。Shopify APIの応答を模擬した初回認証、オフライントークン更新、サンプル商品処理も通過した。

2026年12月4日に開発ストアで、開発プレビューの起動、初回認証、サンプル商品作成とバリエーション価格更新、商品更新イベントの受信を確認した。検証用SQLiteを読み取り専用で調べ、マイグレーション1件の適用、対象ストアのオフラインセッション1件、アクセストークンとリフレッシュトークンおよび両方の有効期限の保存を確認した。実ストアの `app/scopes_update`・`app/uninstalled` の通知とオフライントークン更新、Dockerでの起動は未検証。

[#7](https://github.com/yanoryuichi/shopify-test-data-jp/issues/7) でValibot `1.5.0` とFaker.js `10.6.0` を追加し、Node.js 26系に揃えた。ローカルのNode.js `26.14.0` で開発ガイドの利用例とメモリ上のSQLiteを実行し、`lint`・`typecheck`・`build`・`git diff --check` が通過した。Node.js 26への切り替え後のDockerビルド・起動は未検証。

## Phase 3: アプリ基盤とMVP

- [x] サンプル機能と不要なデモ権限・イベント・メタオブジェクト設定の整理（[#10](https://github.com/yanoryuichi/shopify-test-data-jp/issues/10)、作業ブランチで実装・検証済み）
  - 商品生成・バリエーション更新・メタオブジェクト作成のデモと追加ページを削除し、認証付きホーム画面に置き換えた。
  - アプリ設定からデモ用のアクセススコープ、商品価格変更イベントの購読、商品メタフィールドとメタオブジェクトの定義を削除した。
  - 一時SQLiteとテスト用セッショントークンで、未認証時のアクセス制御、認証済みホーム画面の表示、スコープ更新・アンインストールWebhookを確認した。開発ストアでは設定反映、プレビュー起動、認証時のセッション作成、管理画面での日本語ホーム表示を確認した。
  - `lint`・`typecheck`・`test`（13件）・`build`・`git diff --check` が通過した。
- [x] 日本語のホーム・顧客生成・注文生成・生成履歴への導線、準備中・空状態・ページエラーの表示（[#11](https://github.com/yanoryuichi/shopify-test-data-jp/issues/11)、作業ブランチで実装・検証済み）
  - 顧客・注文それぞれの入力フォームと、入力から確認・実行結果までの流れは、後続の生成機能と合わせて設計・実装する。
  - 一時SQLiteとテスト用セッションで、未認証時のアクセス制御、4画面の表示、存在しないURLの404、予期しないページエラーの日本語表示を確認した。
  - 開発ストアの埋め込み管理画面で、ホーム内の3リンクとサイドメニューの3リンクから顧客生成・注文生成・生成履歴へそれぞれ遷移できることをユーザーが確認した。
  - `lint`・`typecheck`・`test`（13件）・`build`・`git diff --check` が通過した。
- [x] MVP向けの開発ストア判定と、生成・削除の共通ガード（[#12](https://github.com/yanoryuichi/shopify-test-data-jp/issues/12)、作業ブランチで実装・検証済み）
  - 顧客生成・注文生成・生成履歴の書き込み入口に共通ガードを実装した。`shop.plan.partnerDevelopment` の照会はShopify AI ToolkitでAdmin GraphQL `2026-07` のスキーマ検証に通過した。
  - ローカルで許可・拒否・判定不能と、拒否時に書き込み処理が呼ばれないことを確認した。`lint`・`typecheck`・`test`（26件）・`build`・`git diff --check` が通過した。
  - 2026年12月4日に、このアプリの開発ストアで `shopify app execute` を使い、Admin GraphQL `2026-07` の読み取り照会で `partnerDevelopment: true` を確認した。各Actionの許可・拒否はローカルで模擬応答を使って検証した。
- [x] 顧客データ生成とテスト（架空情報・一意性・通知防止、[#13](https://github.com/yanoryuichi/shopify-test-data-jp/issues/13)、作業ブランチで実装・開発ストアで検証済み）
  - ジョブ基盤の完成までは1回1〜10件、初期値10件。日本形式のテスト住所を付け、顧客IDと処理結果をストア別に記録する。
  - 作業ブランチで実装。模擬応答と一時SQLiteで、10件生成、ストア分離、二重送信、住所登録の部分失敗、結果不明時の再送抑止を確認した。Shopify AI Toolkitで顧客作成・住所登録のGraphQLとPolaris 2の画面を検証した。
  - 開発ストアでの初回確認では、顧客が1件作成されたが結果表示は「顧客作成の結果不明」となった。読み取り照会で保護対象顧客データへのアクセス拒否を確認し、生成前にアクセスを照会するガードを追加した。
  - 保護対象顧客データの設定後、開発ストアで1件と10件の生成を実行し、画面にそれぞれ「住所まで登録済み 1件」「住所まで登録済み 10件」と表示された。計11件の顧客ID・識別タグ・既定住所をSQLiteとShopifyの読み取り照会で照合した。ユーザー報告では両実行とも完了まで数秒〜10秒程度。
  - 開発ストアのShopify Flow「最近の実行」は、ユーザー確認時に空だった。ユーザーによると、TestData JP以外のインストール済みアプリはShopify ChatGPT MCP AppとFlowのみで、メール配信・顧客同期用アプリは未導入だった。
- [x] 注文生成APIの仕様・制限・副作用の調査（[#14](https://github.com/yanoryuichi/shopify-test-data-jp/issues/14)）
  - Admin GraphQL `2026-07` のスキーマ検証と、開発ストアでのテスト注文1件の作成・照合・削除を実施した。開発ストア向けMVPでは `orderCreate` と `orderDelete` を採用する。件数は1ジョブ1〜5件、同一ストアで15秒以上の間隔とする。[調査結果](architecture.md#テスト注文の調査結果)に入力・権限・実機検証結果を記載した。メール配信、Flow・外部連携、売上レポートへの反映は未確認。
- [x] バックグラウンドジョブ管理、部分失敗、再起動時の回復処理（[#15](https://github.com/yanoryuichi/shopify-test-data-jp/issues/15)、作業ブランチで実装）
  - 顧客生成をSQLiteの永続キューと単一プロセスのワーカーに移し、生成画面から進捗と結果を確認できるようにした。顧客の件数は1〜10件のままとする。
  - 結果不明の書き込みは、照合で確認できた結果だけを記録する。未送信の処理、明示的に拒否された住所登録、実行前と判定できたスロットリングは再試行できる。
  - `test`（38件）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。一時SQLiteでビルド済みサーバーを起動し、HTTPアクセスなしで中断ジョブを取得し、オフラインセッションがなければ停止することを確認した。実ストアとFly.ioでの動作は未検証。
- [x] 既存の商品バリエーションを使用し、生成済み顧客に関連付けたテスト注文生成（[#16](https://github.com/yanoryuichi/shopify-test-data-jp/issues/16)、作業ブランチで実装・開発ストアで検証済み）
  - MVPではユーザーが生成件数のみを指定する。処理日時はShopifyの既定値を使い、既存バリエーション1種類・数量1で生成する。注文処理日時、バリエーション、個数の指定はMVP後に扱う。
  - 開発ストアの埋め込み画面で「作成済み 1件」が表示され、対応する注文IDの保存をローカルDBで確認した。ユーザーは生成結果から新規入力への遷移と、Shopify管理画面で注文が「決済保留中」と表示されることを確認した。決済状態の追加検証は別チケットで扱う。
- [x] 生成履歴・進捗表示（[#17](https://github.com/yanoryuichi/shopify-test-data-jp/issues/17)、作業ブランチで実装・ローカル検証済み）
  - 顧客・注文の生成履歴をストア別に表示し、実行待ち・処理中の間は進捗を自動更新する。ジョブ導入前の顧客生成も表示する。
  - 一時SQLiteと認証のモックで、他ストアの記録の除外、ジョブの進捗と最終集計、空状態・失敗時の表示を確認した。
  - 開発ストアの埋め込み管理画面で、生成履歴への遷移と、顧客・注文の生成結果が一覧に反映されることをユーザーが確認した。
- [x] アプリ自身が生成したデータの削除と削除条件の確認（[#18](https://github.com/yanoryuichi/shopify-test-data-jp/issues/18)、作業ブランチで実装・開発ストアで削除確認済み）
  - ストア別の生成履歴から実行単位で削除を確認し、Shopifyで削除可能と確認できた対象を処理する。生成件数と削除結果を履歴に表示する。
  - 一時SQLiteとShopifyの模擬応答で、他ストア・確認対象の不一致の拒否、対象ごとの削除可否、部分失敗、結果不明時の再照合、削除結果の履歴反映を確認した。
  - 開発サーバーでユーザーが注文と顧客を削除し、正常に動作することを確認した。ローカルSQLiteの読み取り専用集計で、注文3件・顧客1件の削除結果が履歴データに保存されていることを確認した。
- [x] 商品名の文字画像付きテスト商品の生成（[#44](https://github.com/yanoryuichi/shopify-test-data-jp/issues/44)、作業ブランチで実装・開発ストアで動作確認済み）
  - 注文テスト用の商品を1件ずつ作成する補助機能としてMVPに含める（F08）。商品名の文字だけを描いたPNGをサーバーで生成してメイン画像にし、生成履歴から商品を削除できる。仕様は[要件定義](requirements.md#商品)、設計は[アーキテクチャ](architecture.md#テスト商品の生成44)に記載した。
  - 商品生成は `productSet`、画像の送信は `stagedUploadsCreate`、画像生成は `@napi-rs/canvas` を採用した。スコープの `read_products` を `write_products` に置き換えた。
  - `@napi-rs/canvas` とNoto Sans JP Boldによる画像生成を追加し、WSL1とDocker（`node:26-alpine`）でPNGの生成を確認した。スコープを `write_products` に置き換え、開発ストアで画像の送信、`productSet` による商品作成、テスト注文での利用、`productDelete` による商品と画像の削除を確認した。詳細は[アーキテクチャ](architecture.md#テスト商品の生成44)に記載した。
  - 商品生成画面（入力・確認ダイアログ・進捗と結果・管理画面の商品ページへのリンク）、永続ジョブとワーカーの処理、生成履歴での表示と実行単位の削除を実装した。マイグレーション `0016_product_generation` を追加した。新規依存関係は `@napi-rs/canvas`、同梱フォントはNoto Sans JP Bold（SIL OFL 1.1）。
  - `test`（111件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。照会・書き込みはAdmin GraphQL `2026-07` のスキーマ、画面の部品はPolaris v2.0の型で検証した。
  - 2026年12月10日に開発サーバーでユーザーが商品を1件生成し、確認ダイアログを閉じても入力が保持されること、進捗と結果・商品ページへのリンクの表示、画像の折り返し・価格・在庫を追跡しない設定・販売チャネル非公開を確認した。照会でも同じ内容と画像の `READY` を確認した。生成履歴からの削除で、商品と管理画面の「ファイル」の画像が残らないことをユーザーが確認し、照会で商品が `null`、識別タグの検索が0件であることを確認した。
  - アプリの注文生成で生成した商品を使う操作、円以外の通貨、画像の処理の失敗・時間切れの実環境での表示、Fly.ioでの動作（`write_products` を含む設定のリリース、Fly.ioのシークレットに `SCOPES` がある場合はその更新）は未検証。注文での利用は `orderCreate` の直接実行で確認済み。
- [ ] ストア分離・安全性・異常系の確認

少量のデータで顧客・注文生成の成立性を先に検証する。長時間の生成を有効化する前にジョブ管理を実装する。

## Phase 4: MVPデプロイ

Fly.ioへのデプロイ環境の構築は [#19](https://github.com/yanoryuichi/shopify-test-data-jp/issues/19) で管理する。

MVP開発中は同じShopifyアプリ登録と開発ストアを使い、Fly.ioでの確認時だけ開発プレビューを切り替える。Fly Machineは自動停止・起動を有効にする。定期バックアップは行わず、検証用DBで復元を一度確認する。初回デプロイとGitHub Actionsからの更新は手動で実行する。[運用手順](development.md#flyio-mvp検証環境)

作業ブランチでDocker、Fly.io、Shopify用のデプロイ設定と手動ワークフローを追加した。`fly config validate`、一時SQLiteでの起動・再起動・バックアップ復元を確認済み。Fly.ioのリモートビルドが成功し、`nrt` にMachine 1台と1GBのVolumeを作成した。`/healthz` はHTTP 200を返し、Fly.ioのヘルスチェックも通過した。ユーザーが `shopify.app.flyio.toml` の検証を通過させ、既存アプリのバージョン `testdata-jp-2` をリリースした。開発ストアの管理画面から初回アクセスするとHTTP 401を返した。Fly.ioのSecrets画面でシークレットを登録・反映した後、TestData JPの表示と、顧客および注文の生成・削除をユーザーが確認した。同じMachineが自動停止した後、管理画面からアプリを開くと再起動し、生成・削除履歴が残っていた。

- 顧客10件の生成リクエストを受けた2秒後にMachineに停止シグナルが送られた。再起動後、同じ履歴は住所登録済み10件、失敗・未処理0件だった。ユーザーがFly.io版で10件を削除し、Shopifyに今回のテスト顧客が残っていないことを確認した。停止時点のジョブ状態は未確認。中断した顧客・注文の書き込みを二重送信せずに照合する挙動は、模擬応答を使う既存テストで確認済み。
- Shopify CLIで `app/scopes_update` のサンプルを送信し、Fly.ioのハンドラーが受信してHTTP 200を返したことを確認した。実際の権限変更を起点とする購読からの配信と、GitHub Actionsからのデプロイは未検証。

- [ ] Fly.ioの最新料金とリージョン・サイズ確認
- [x] Dockerfile、fly.toml、Fly Volume、シークレット管理
- [ ] DBマイグレーション・バックアップ・復元手順
- [x] 単一MachineでWebとジョブ処理を起動し、自動停止設定を確認
- [x] Shopify側のデプロイ用URL・Webhook設定を開発用設定と区別
- [ ] デプロイ手順の整備
- [ ] デプロイ先での動作確認

## MVP後の機能追加

- [x] 注文番号・顧客名の画面表示（[#37](https://github.com/yanoryuichi/shopify-test-data-jp/issues/37)、作業ブランチで実装・開発ストアで検証済み）
  - 顧客生成・注文生成の結果、生成履歴、削除画面に表示する。値はDBに保存せず、削除済みなど取得できない対象はIDで表示する。
  - 照会はAdmin GraphQL `2026-07` のスキーマで検証した。`test`（57件）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。
  - ユーザーがブラウザでアプリ管理画面を操作し、動作確認で問題がないことを確認した。
  - 履歴が多い場合の応答時間と、60日より前の注文の表示は未検証。
- [x] メールエイリアスによる顧客の一括生成（[#38](https://github.com/yanoryuichi/shopify-test-data-jp/issues/38)、作業ブランチで実装・動作確認済み）
  - 既定の `example.com` に加え、指定した Gmail・Microsoft の個人向けメール（対象ドメインは[要件定義](requirements.md#顧客)）の `+` 別名を選べる。確認はダイアログで行う。
  - `test`（62件）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。
  - 開発サーバーでユーザーが動作確認し、問題がないことを確認した。
  - 各ドメインの `+` 付き宛先でのメール受信は未検証。

- [x] 顧客を指定したテスト注文の生成（[#39](https://github.com/yanoryuichi/shopify-test-data-jp/issues/39)、作業ブランチで実装・開発ストアで動作確認済み）
  - 生成済み顧客を氏名・メールアドレスで検索して任意で指定できる。確認はダイアログで行い、同じページに進捗と結果を表示する。
  - `test`（64件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。顧客検索の照会はAdmin GraphQL `2026-07` のスキーマ、画面の部品はPolarisの型で検証した。
  - ユーザーが開発ストアで動作を確認した。生成した注文のShopify管理画面のチャネルは「TestData JP」と表示された。
  - Fly.ioでの動作と、生成済み顧客が多い場合の検索の応答時間は未検証。
- [x] アンインストール時のメールアドレス消去と未完了ジョブの管理（[#52](https://github.com/yanoryuichi/shopify-test-data-jp/issues/52)、作業ブランチで実装・開発ストアで回帰確認済み）
  - `app/uninstalled` Webhookで、アンインストール前の実行の受信先アドレスを消去し、未完了のジョブを停止する。消去した実行は `example.com` で作成・照合を再開しない。設計は[アーキテクチャ](architecture.md#ジョブの設計)に記載した。
  - `test`（70件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。マイグレーション `0008_job_base_email_erased` を追加した。
  - PRレビューを受け、実行中のワーカーが各データの処理前・追加の書き込み前にジョブの状態を確認し、停止後に次の生成APIを呼ばないようにした。
  - 開発サーバーでユーザーがアプリをアンインストールし、Webhookの受信とセッションの削除、マイグレーションの適用を確認した。この時点で未完了のジョブと保存済みのアドレスはなく、消去・停止の処理は自動テストで確認した。
  - 未完了のジョブがある状態での実環境のアンインストール、再インストール後の画面表示、Webhookの再送は未検証。再インストール後に遅れて届いた再送が新しいセッションを削除し得る点は、テンプレート由来の既存動作のため対象外とした。

- [x] 注文番号からのテスト注文の複製（[#40](https://github.com/yanoryuichi/shopify-test-data-jp/issues/40)、作業ブランチで実装・開発ストアで動作確認済み）
  - 注文生成画面で商品構成に「注文番号から複製」を選び、同じストアの注文を注文番号で検索して、商品バリエーションと注文時の数量を引き継いだテスト注文を作成する。仕様は[要件定義](requirements.md#注文)、設計は[アーキテクチャ](architecture.md#テスト注文の調査結果)に記載した。
  - `test`（73件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。照会はAdmin GraphQL `2026-07` のスキーマ、画面の部品はPolarisの型で検証した。マイグレーション `0009_job_line_items` を追加した。
  - PRレビューを受け、検索後・検索中に注文番号を変更した場合は、再検索が成功するまで以前の結果を複製元にしないようにした。
  - 開発サーバーでユーザーがブラウザから複製を実行し、問題がないことを確認した。
  - Fly.ioでの動作、60日より前の注文の検索、明細が100件を超える注文、ギフトカードを含む注文の複製は未検証。

- [x] テスト注文の処理日時の指定（[#41](https://github.com/yanoryuichi/shopify-test-data-jp/issues/41)、作業ブランチで実装・開発ストアで動作確認済み）
  - 日本時間の日時を任意で指定し、1回の実行の全件に同じ処理日時を設定する。未来の日時は拒否する。仕様は[要件定義](requirements.md#注文)、設計と検証結果は[アーキテクチャ](architecture.md#テスト注文の調査結果)に記載した。
  - 開発ストアで約90日前の `processedAt` の注文を作成・照会・削除できることを確認し、60日より前の日時も許可した。
  - `test`（76件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。`orderCreate` はAdmin GraphQL `2026-07` のスキーマ、画面の部品はPolarisの型で検証した。マイグレーション `0010_job_processed_at` を追加した。
  - 画面上の表記は「注文日時」とした。
  - 開発サーバーでユーザーが日時を指定して注文を生成し、正常に作成されることを確認した。分析での日付の扱いは未検証。

- [x] テスト注文の追加項目と配送の指定（[#42](https://github.com/yanoryuichi/shopify-test-data-jp/issues/42)、作業ブランチで実装・開発ストアで動作確認済み）
  - 注文番号からの複製では、元注文の追加項目（追加の詳細）を全件に引き継ぐ。通常の注文生成では、配送先（なし・テスト顧客の住所・架空住所）と、ストアの配送設定にある日本向けの固定料金の配送方法を指定できる。仕様は[要件定義](requirements.md#注文)、設計は[アーキテクチャ](architecture.md#テスト注文の調査結果)に記載した。
  - `test`（82件、`--pool=threads` で実行）・`lint`・`typecheck`・`build` が通過した。照会・`orderCreate` はAdmin GraphQL `2026-07` のスキーマ、画面の部品はPolarisの型で検証した。マイグレーション `0011_job_order_details` を追加した。
  - `read_shipping` なしでは開発ストアで配送設定を読めず権限の案内が表示されたため、アプリ設定のスコープに `read_shipping` を追加した。Fly.io版への設定のリリースは未実施。
  - 開発サーバーでユーザーが配送先「テスト顧客の住所」と配送方法を指定して注文を生成した。照会で配送先・配送方法の反映と、顧客の既定住所が変わらないことを確認した。
  - 架空住所の注文で、配送先の反映を確認した。テスト顧客の既定住所が生成した住所に変わり、住所録に追加されることが分かったため、実行の最後に既定住所を元に戻す処理を追加した（マイグレーション `0012_job_restore_address`）。生成した住所は住所録に残る。
  - 開発ストアで架空住所の注文を作成し、実行後に既定住所が元に戻ることを確認した。
  - 開発ストアで、追加の詳細（配送希望日）がある注文を複製し、生成した注文に同じ項目が引き継がれることを確認した。
  - PRレビューを受け、例外で終了する場合も既定住所を戻すようにした。元のエラーを残し、戻せなかった場合は実行結果に表示する。
  - Fly.ioでの動作（`read_shipping` を含む設定のリリース）、運送会社の計算料金や市場別の配送設定を使うストア、アンインストール時の追加項目の消去の実環境での動作は未検証。

- [x] 注文生成の入力項目拡張と複製時の引き継ぎ項目選択（[#59](https://github.com/yanoryuichi/shopify-test-data-jp/issues/59)、作業ブランチで実装・開発ストアで動作確認済み）
  - 通常の注文生成と複製で追加項目と注文メモを入力・編集でき、複製では追加項目・注文メモ・タグの引き継ぎを選べる。アプリの管理用タグは引き継がない。仕様は[要件定義](requirements.md#注文)、設計は[アーキテクチャ](architecture.md#テスト注文の調査結果)に記載した。
  - `test`（85件、`--pool=threads` で実行）・`lint`・`typecheck`・`build` が通過した。照会・`orderCreate` はAdmin GraphQL `2026-07` のスキーマ、画面の部品はPolarisの型で検証した。マイグレーション `0013_job_note_tags` を追加した。
  - 開発ストアで、通常の注文生成での追加項目・注文メモの入力と、複製でのタグの引き継ぎ・管理用タグの除外・追加項目と注文メモの編集が反映されることを確認した（#1036、#1037）。
  - PRレビューを受け、複製元を切り替えたときに引き継ぎの選択を初期状態に戻すようにし、開発ストアで確認した。`test` は86件が通過した。
  - Shopifyでのタグ・追加項目の上限、タグの引き継ぎによるShopify Flowの動作、アンインストール時の消去の実環境での動作は未検証。

- [ ] 注文複製でメタフィールドを引き継ぐ（[#61](https://github.com/yanoryuichi/shopify-test-data-jp/issues/61)、作業中）
  - 公式資料で名前空間・アクセス権・型・上限を確認し、引き継ぐ対象・除外する対象をユーザーと決定した。仕様は[要件定義](requirements.md#注文)、設計は[アーキテクチャ](architecture.md#テスト注文の調査結果)に記載した。
  - 開発ストアのテスト注文 #1033 に検証用のメタフィールドと定義2件を設定し、照会結果・照会コスト・定義違反の値の書き込みを確認した。
  - 複製でメタフィールドの引き継ぎを選べるようにした。`test`（88件、`--pool=threads` で実行）・`lint`・`typecheck`・`build` が通過した。照会はAdmin GraphQL `2026-07` のスキーマ、画面の部品はPolarisの型で検証した。マイグレーション `0014_job_metafields` を追加した。
  - 開発ストアで、引き継ぐ・引き継がないメタフィールドの表示と確認ダイアログを確認した。定義に違反する値を含めて生成すると、`orderCreate` が注文全体を拒否し、作成失敗として表示されることを確認した。
  - 違反する値を直した後に生成した注文（#1038）に、引き継いだ4件だけが同じ値で付き、除外した2件が付かないことを照会で確認した。
  - 他アプリのメタフィールドの照会結果、メタフィールドの引き継ぎによるShopify Flowの動作、アンインストール時の消去の実環境での動作は未検証。

- [x] 顧客未指定時に注文ごとに別の顧客をランダムに割り当てる（[#56](https://github.com/yanoryuichi/shopify-test-data-jp/issues/56)、作業ブランチで実装・開発ストアで動作確認済み）
  - 顧客を指定しない場合、生成済み顧客をランダムな順に並べて注文ごとに割り当て、足りなければ一巡後に重複して使う。配送先が「テスト顧客の住所」の場合は既定の住所がある顧客だけを使い、架空住所では使用した全顧客の既定住所を戻す。仕様は[要件定義](requirements.md#注文)、設計は[アーキテクチャ](architecture.md#テスト注文の調査結果)に記載した。
  - `test`（94件、`--pool=threads` で実行）・`lint`・`typecheck`・`build` が通過した。照会はAdmin GraphQL `2026-07` のスキーマで検証した。マイグレーション `0015_order_customer_id` を追加した。
  - 開発ストアで、顧客を指定せず3件ずつ生成した。配送先なし（#1039〜#1041）、テスト顧客の住所（#1042〜#1044）、架空住所（#1045〜#1047）のいずれも、ローカルSQLiteの読み取り専用の確認で3件が別々の顧客に割り当てられていた。架空住所では3人分の元の既定住所が記録され、Shopifyの応答で戻ったことを確認した（`restored: true`）。
  - 住所のない顧客を除外する動作と、再開時に割り当てを引き継ぐ動作は自動テストでのみ確認した。
  - PRレビューを受け、既定住所の読み取り中にジョブが停止した場合は注文を作成しないようにし、回帰テストを追加した。`test` は95件が通過した。

- [x] 生成履歴のページネーション（[#50](https://github.com/yanoryuichi/shopify-test-data-jp/issues/50)、作業ブランチで実装・開発ストアで動作確認済み）
  - 生成履歴を20件ずつ表示し、表の前後ページのボタンで移動できる。DBからは表示するページの分だけ取得し、注文番号・顧客名・商品名の照会もそのページの対象に限る。設計は[アーキテクチャ](architecture.md#生成履歴)に記載した。
  - 自動更新と照会の判定は表示中のページの行だけで行う（Issueのコメントでユーザーと決定）。ページ外に実行中のジョブがあっても、完了済みのページは自動更新せず、開いたときに1回だけ照会する。
  - `test`（114件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。画面の部品はPolarisの型とShopify AI Toolkitの検証で確認した。
  - 開発ストアでユーザーが生成履歴の表示・ページ移動・削除画面からの戻り・実行中ジョブの自動更新を確認し、問題がないことを確認した。
  - 履歴が非常に多い場合の応答時間は未検証。

- [ ] 生成履歴から選択したデータを一括削除する（[#46](https://github.com/yanoryuichi/shopify-test-data-jp/issues/46)、作業中）
  - #45 より先に着手するため、Issueの依存関係から #45 を外した。部分失敗の理由は従来の削除画面で確認し、詳細ダイアログでの表示と個別削除の導線は #45 で検討する。削除順序・商品の扱い・選択範囲などの決定はIssueのコメントに記録した。設計は[アーキテクチャ](architecture.md#生成履歴)に記載した。
  - 一覧の行にチェックボックスを追加し、確認ダイアログで対象ストアと種別ごとの件数を確認して削除できるようにした。従来の実行単位の削除画面は残した。
  - `test`（117件、`--pool=threads` で実行）・`lint`・`typecheck`・`build` が通過した。画面の部品はPolarisの型とShopify AI Toolkitの検証で確認した。Shopifyへの照会・削除の操作は変更していない。
  - 開発ストアで、顧客1件の実行と、その顧客に割り当てた注文2件（#1051、#1052）の実行を選んで削除した。確認ダイアログに対象ストア・種別ごとの件数・注意文が表示された。ローカルSQLiteの読み取り専用の確認で、注文2件の削除後に顧客が削除され、3件とも削除済みと記録されていることを確認した。削除後も2行は一覧に残り、対象の「（削除済み）」表示と削除件数が反映され、チェックボックスは選択できない状態になった。
  - 顧客の実行だけを選んだ場合の拒否の記録、商品の実行を含む削除、多数の実行を選んだ場合の応答時間は、開発ストアでは未検証（自動テストで確認）。

## Phase 5: 将来候補（優先順位未確定）

- [ ] ストアオーナーによる通常ストアのオプトイン。開発ストアのみを許可する設定を初期値とし、生成・削除の共通ガードにストア単位の許可確認を追加する。提供前の検証条件は[要件定義](requirements.md#生成削除を許可するストア)を参照する。

商品の一括生成・バリエーション・コレクション生成（#44の1件ずつの商品生成を除く）、注文日・金額・リピーター率・季節性の分布設定、乱数シード、複数言語、PostgreSQL移行、Worker分離、App Store公開・課金を検討する。一般公開に際しては、Shopifyの審査・保護対象顧客データ・プライバシーポリシー等の要件を確認する。

## 作業ブランチ

新規の作業ブランチは `<ラベル名>/<Issue番号>-<作業内容>` とする。Issue Typeに対応するLabel、作成元とPRのマージ先は [開発ガイド](development.md#git運用) を参照。初期構築のブランチ名は履歴として記録する。

| ブランチ | 内容 |
|---|---|
| `docs/project-guidelines` | 初期ドキュメント（履歴） |
| `chore/dev-setup` | テンプレートのチェック、WSL1向け起動スクリプト、開発方針の反映（履歴） |
| `docs/3-issue-workflow` | GitHub Issues運用の文書化（#3） |
| `docs/20-issue-types-fields` | Issue Types・Issue Fieldsの運用文書化（#20） |

今後の作業ブランチには各Phaseに記載したIssueの番号と対応するLabelを使い、依存関係やレビュー単位に応じて作業粒度を調整する。進捗は実際のテスト結果に基づいて更新する。
