# 開発ロードマップ

2026年12月25日時点。MVPと、その後に計画した機能の開発は完了し、同日にGitHubリポジトリを一般公開した。Shopify App Storeには未申請・未掲載で、審査の準備を進めている。

- `[x]` は、Issueの完了とPRのマージ、または記載した確認が済んだことを示す。全項目の実機検証が済んだことは意味しない。
- 各項目の検証結果と「未検証」の記載は、特記がない限り、その作業を行った時点の記録である。Shopify App Storeでの公開までに確認する事項は[未検証・保留事項](#未検証保留事項)にまとめる。

## Phase 1: 初期環境構築（完了）

- [x] アプリ名・開発理念・日本向け方針の決定
- [x] 技術スタック・ルート配置方式の決定
- [x] WSL1 DebianでShopify CLIのReact Routerテンプレート生成
- [x] Shopifyアプリと開発ストアの関連付け
- [x] GitHubリポジトリ作成、初回コミット・push（5e2c919）
- [x] Cloudflare TunnelのQUIC問題をHTTP/2で回避
- [x] Prisma・SQLite初期化、Webhook受信、管理画面表示
- [x] サンプル商品生成によるAdmin GraphQL API動作確認

## Phase 2: 開発基盤（完了）

開始時の方針: MVPはWSL1のDebianで進める。コンテナが必要な場合はWSL2上のDocker Engineへの接続を試し、ボリュームを使った開発・検証が必要になった段階で開発環境をWSL2に移す。複数プロセスからのSQLiteへの書き込みの検証は、MVP終盤に必要になった時点で行う。[開発環境とDocker](development.md#開発環境とdocker)

- [x] README、AGENTS.md、設計資料の初版をレビューし、`develop` に反映
- [x] `origin/develop` を追跡するローカルの `develop` と、作業ブランチ `chore/dev-setup` を作成
- [x] 変更前のgit statusとlint、typecheck、buildの結果を確認
- [x] WSL1用 `dev:wsl` スクリプトを作業ブランチに追加
- [x] GitHub Issues運用を文書化して `develop` に反映（[#3](https://github.com/yanoryuichi/shopify-test-data-jp/issues/3)、`closed` / `Done`）。[PR #4](https://github.com/yanoryuichi/shopify-test-data-jp/pull/4) の作成時に `In review`、マージ時に `Done` へ自動遷移したことを確認
- [x] プライベートView `Development Board` でStatus別の列とOrder昇順の表示を確認（[作成手順](development.md#development-boardの作成手順)）
- [x] 既存16件のTypeとLabelの一致、#5〜#19のOrder 10〜150、#3の `closed` / `Done` 維持を確認
- [x] Issue Types・Issue Fieldsの運用を文書化して `develop` に反映（[#20](https://github.com/yanoryuichi/shopify-test-data-jp/issues/20)、[PR #21](https://github.com/yanoryuichi/shopify-test-data-jp/pull/21)）
- [x] コーディングエージェント共通のPR作成準備完了の通知ルールと、`Backlog` / `Todo` からのStatus変更ルールを文書化（[#47](https://github.com/yanoryuichi/shopify-test-data-jp/issues/47)、[PR #48](https://github.com/yanoryuichi/shopify-test-data-jp/pull/48)）
- [x] DrizzleとShopify公式セッションストレージの互換性調査と、WSL1での `better-sqlite3` の基本動作確認（[#5](https://github.com/yanoryuichi/shopify-test-data-jp/issues/5)、[PR #22](https://github.com/yanoryuichi/shopify-test-data-jp/pull/22)）
- [x] 公式テンプレートのPrismaセッション保存を、Shopify公式のDrizzleアダプターと `better-sqlite3` に切り替える（[#6](https://github.com/yanoryuichi/shopify-test-data-jp/issues/6)、[PR #23](https://github.com/yanoryuichi/shopify-test-data-jp/pull/23)）
- [x] 開発ストアで起動・認証・サンプル商品生成、ローカルでスコープ更新・アンインストールWebhookの回帰確認
- [x] Valibot・Faker.jsの導入（[#7](https://github.com/yanoryuichi/shopify-test-data-jp/issues/7)、[PR #24](https://github.com/yanoryuichi/shopify-test-data-jp/pull/24)）
- [x] Vitestによるテスト環境の構築（[#8](https://github.com/yanoryuichi/shopify-test-data-jp/issues/8)、[PR #25](https://github.com/yanoryuichi/shopify-test-data-jp/pull/25)）。フォーム入力の境界値と日本語データ生成の再現性を確認する13件のテストを追加し、ローカルで `test`・`lint`・`typecheck`・`build` が通過
- [x] GitHub ActionsによるCIの構築（[#9](https://github.com/yanoryuichi/shopify-test-data-jp/issues/9)）。ワークフローと[実行手順](development.md#github-actionsによるprの品質チェック)を追加。成功と失敗検出の検証結果は [PR #26](https://github.com/yanoryuichi/shopify-test-data-jp/pull/26) に記録した。
- [x] .gitignoreと.dockerignoreにSQLite関連ファイルを追加
- [x] Dockerでマイグレーションとアプリ起動を確認。Fly.ioのリモートビルドで作成したイメージが、起動時のマイグレーションを経て稼働し、`/healthz` がHTTP 200を返した（#19）。ローカルのDockerでのアプリ起動は未検証
- [x] npmパッケージ名を `test-data-jp` に設定。テンプレート由来の `CHANGELOG.md` は #88 で、pnpm用などの使っていない設定は #105 で削除した

変更前のテンプレート（`d770081`）では、Node.js 26.9.0 / npm 11.19.1で `npm run lint`、`npm run typecheck`、`npm run build` がすべて成功した。ビルド時にReact Router v8への移行に関する警告が出力された。

[#6](https://github.com/yanoryuichi/shopify-test-data-jp/issues/6) のローカル検証では、WSL1 Debian / Node.js 26.14.0で `lint`・`typecheck`・`build` が通過した。一時DBで初回と再実行時のマイグレーション、ビルド済みアプリの起動、Webhookの署名検証、スコープ更新、アンインストールと再送、別ストアのセッション保持を確認した。Shopify APIの応答を模擬した初回認証、オフライントークン更新、サンプル商品処理も通過した。

2026年12月4日に開発ストアで、開発プレビューの起動、初回認証、サンプル商品作成とバリエーション価格更新、商品更新イベントの受信を確認した。検証用SQLiteを読み取り専用で調べ、マイグレーション1件の適用、対象ストアのオフラインセッション1件、アクセストークンとリフレッシュトークンおよび両方の有効期限の保存を確認した。実ストアの `app/scopes_update`・`app/uninstalled` の通知とオフライントークン更新、Dockerでの起動は未検証。

[#7](https://github.com/yanoryuichi/shopify-test-data-jp/issues/7) でValibot `1.5.0` とFaker.js `10.6.0` を追加し、Node.js 26系に揃えた。ローカルのNode.js `26.14.0` で開発ガイドの利用例とメモリ上のSQLiteを実行し、`lint`・`typecheck`・`build`・`git diff --check` が通過した。Node.js 26への切り替え後のDockerビルド・起動は未検証。

## Phase 3: アプリ基盤とMVP（開発完了）

- [x] サンプル機能と不要なデモ権限・イベント・メタオブジェクト設定の整理（[#10](https://github.com/yanoryuichi/shopify-test-data-jp/issues/10)、[PR #27](https://github.com/yanoryuichi/shopify-test-data-jp/pull/27)、検証済み）
  - 商品生成・バリエーション更新・メタオブジェクト作成のデモと追加ページを削除し、認証付きホーム画面に置き換えた。
  - アプリ設定からデモ用のアクセススコープ、商品価格変更イベントの購読、商品メタフィールドとメタオブジェクトの定義を削除した。
  - 一時SQLiteとテスト用セッショントークンで、未認証時のアクセス制御、認証済みホーム画面の表示、スコープ更新・アンインストールWebhookを確認した。開発ストアでは設定反映、プレビュー起動、認証時のセッション作成、管理画面での日本語ホーム表示を確認した。
  - `lint`・`typecheck`・`test`（13件）・`build`・`git diff --check` が通過した。
- [x] 日本語のホーム・顧客生成・注文生成・生成履歴への導線、準備中・空状態・ページエラーの表示（[#11](https://github.com/yanoryuichi/shopify-test-data-jp/issues/11)、[PR #28](https://github.com/yanoryuichi/shopify-test-data-jp/pull/28)、検証済み）
  - 顧客・注文それぞれの入力フォームと、入力から確認・実行結果までの流れは、後続の生成機能と合わせて設計・実装する。
  - 一時SQLiteとテスト用セッションで、未認証時のアクセス制御、4画面の表示、存在しないURLの404、予期しないページエラーの日本語表示を確認した。
  - 開発ストアの埋め込み管理画面で、ホーム内の3リンクとサイドメニューの3リンクから顧客生成・注文生成・生成履歴へそれぞれ遷移できることをユーザーが確認した。
  - `lint`・`typecheck`・`test`（13件）・`build`・`git diff --check` が通過した。
- [x] MVP向けの開発ストア判定と、生成・削除の共通ガード（[#12](https://github.com/yanoryuichi/shopify-test-data-jp/issues/12)、[PR #29](https://github.com/yanoryuichi/shopify-test-data-jp/pull/29)、検証済み）
  - 顧客生成・注文生成・生成履歴の書き込み入口に共通ガードを実装した。`shop.plan.partnerDevelopment` の照会はShopify AI ToolkitでAdmin GraphQL `2026-07` のスキーマ検証に通過した。
  - ローカルで許可・拒否・判定不能と、拒否時に書き込み処理が呼ばれないことを確認した。`lint`・`typecheck`・`test`（26件）・`build`・`git diff --check` が通過した。
  - 2026年12月4日に、このアプリの開発ストアで `shopify app execute` を使い、Admin GraphQL `2026-07` の読み取り照会で `partnerDevelopment: true` を確認した。各Actionの許可・拒否はローカルで模擬応答を使って検証した。
- [x] 顧客データ生成とテスト（架空情報・一意性・通知防止、[#13](https://github.com/yanoryuichi/shopify-test-data-jp/issues/13)、[PR #30](https://github.com/yanoryuichi/shopify-test-data-jp/pull/30)、開発ストアで検証済み）
  - ジョブ基盤の完成までは1回1〜10件、初期値10件。日本形式のテスト住所を付け、顧客IDと処理結果をストア別に記録する。
  - 模擬応答と一時SQLiteで、10件生成、ストア分離、二重送信、住所登録の部分失敗、結果不明時の再送抑止を確認した。Shopify AI Toolkitで顧客作成・住所登録のGraphQLとPolaris 2の画面を検証した。
  - 開発ストアでの初回確認では、顧客が1件作成されたが結果表示は「顧客作成の結果不明」となった。読み取り照会で保護対象顧客データへのアクセス拒否を確認し、生成前にアクセスを照会するガードを追加した。
  - 保護対象顧客データの設定後、開発ストアで1件と10件の生成を実行し、画面にそれぞれ「住所まで登録済み 1件」「住所まで登録済み 10件」と表示された。計11件の顧客ID・識別タグ・既定住所をSQLiteとShopifyの読み取り照会で照合した。ユーザー報告では両実行とも完了まで数秒〜10秒程度。
  - 開発ストアのShopify Flow「最近の実行」は、ユーザー確認時に空だった。ユーザーによると、TestData JP以外のインストール済みアプリはShopify ChatGPT MCP AppとFlowのみで、メール配信・顧客同期用アプリは未導入だった。
- [x] 注文生成APIの仕様・制限・副作用の調査（[#14](https://github.com/yanoryuichi/shopify-test-data-jp/issues/14)、[PR #31](https://github.com/yanoryuichi/shopify-test-data-jp/pull/31)）
  - Admin GraphQL `2026-07` のスキーマ検証と、開発ストアでのテスト注文1件の作成・照合・削除を実施した。開発ストア向けMVPでは `orderCreate` と `orderDelete` を採用する。件数は1ジョブ1〜5件、同一ストアで15秒以上の間隔とする。設計は[アーキテクチャ](architecture.md#注文の作成)、実機検証の結果は [PR #31](https://github.com/yanoryuichi/shopify-test-data-jp/pull/31) に記載した。メール配信、Flow・外部連携、売上レポートへの反映は未確認。
- [x] バックグラウンドジョブ管理、部分失敗、再起動時の回復処理（[#15](https://github.com/yanoryuichi/shopify-test-data-jp/issues/15)、[PR #32](https://github.com/yanoryuichi/shopify-test-data-jp/pull/32)）
  - 顧客生成をSQLiteの永続キューと単一プロセスのワーカーに移し、生成画面から進捗と結果を確認できるようにした。顧客の件数は1〜10件のままとする。
  - 結果不明の書き込みは、照合で確認できた結果だけを記録する。未送信の処理、明示的に拒否された住所登録、実行前と判定できたスロットリングは再試行できる。
  - `test`（38件）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。一時SQLiteでビルド済みサーバーを起動し、HTTPアクセスなしで中断ジョブを取得し、オフラインセッションがなければ停止することを確認した。実ストアとFly.ioでの動作は未検証。
- [x] 既存の商品バリエーションを使用し、生成済み顧客に関連付けたテスト注文生成（[#16](https://github.com/yanoryuichi/shopify-test-data-jp/issues/16)、[PR #33](https://github.com/yanoryuichi/shopify-test-data-jp/pull/33)、開発ストアで検証済み）
  - MVPではユーザーが生成件数のみを指定する。処理日時はShopifyの既定値を使い、既存バリエーション1種類・数量1で生成する。注文処理日時、バリエーション、個数の指定はMVP後に扱う。
  - 開発ストアの埋め込み画面で「作成済み 1件」が表示され、対応する注文IDの保存をローカルDBで確認した。ユーザーは生成結果から新規入力への遷移と、Shopify管理画面で注文が「決済保留中」と表示されることを確認した。決済状態の追加検証は別チケットで扱う。
- [x] 生成履歴・進捗表示（[#17](https://github.com/yanoryuichi/shopify-test-data-jp/issues/17)、[PR #34](https://github.com/yanoryuichi/shopify-test-data-jp/pull/34)、ローカル検証済み）
  - 顧客・注文の生成履歴をストア別に表示し、実行待ち・処理中の間は進捗を自動更新する。ジョブ導入前の顧客生成も表示する。
  - 一時SQLiteと認証のモックで、他ストアの記録の除外、ジョブの進捗と最終集計、空状態・失敗時の表示を確認した。
  - 開発ストアの埋め込み管理画面で、生成履歴への遷移と、顧客・注文の生成結果が一覧に反映されることをユーザーが確認した。
- [x] アプリ自身が生成したデータの削除と削除条件の確認（[#18](https://github.com/yanoryuichi/shopify-test-data-jp/issues/18)、[PR #35](https://github.com/yanoryuichi/shopify-test-data-jp/pull/35)、開発ストアで削除確認済み）
  - ストア別の生成履歴から実行単位で削除を確認し、Shopifyで削除可能と確認できた対象を処理する。生成件数と削除結果を履歴に表示する。
  - 一時SQLiteとShopifyの模擬応答で、他ストア・確認対象の不一致の拒否、対象ごとの削除可否、部分失敗、結果不明時の再照合、削除結果の履歴反映を確認した。
  - 開発サーバーでユーザーが注文と顧客を削除し、正常に動作することを確認した。ローカルSQLiteの読み取り専用集計で、注文3件・顧客1件の削除結果が履歴データに保存されていることを確認した。
- [x] 商品名の文字画像付きテスト商品の生成（[#44](https://github.com/yanoryuichi/shopify-test-data-jp/issues/44)、[PR #67](https://github.com/yanoryuichi/shopify-test-data-jp/pull/67)、開発ストアで動作確認済み）
  - 注文テスト用の商品を1件ずつ作成する補助機能としてMVPに含める。商品名の文字だけを描いたPNGをサーバーで生成してメイン画像にし、生成履歴から商品を削除できる。仕様は[要件定義](requirements.md#商品)、設計は[アーキテクチャ](architecture.md#商品生成)に記載した。
  - 商品生成は `productSet`、画像の送信は `stagedUploadsCreate`、画像生成は `@napi-rs/canvas` を採用した。スコープの `read_products` を `write_products` に置き換えた。
  - `@napi-rs/canvas` とNoto Sans JP Boldによる画像生成を追加し、WSL1とDocker（`node:26-alpine`）でPNGの生成を確認した。スコープを `write_products` に置き換え、開発ストアで画像の送信、`productSet` による商品作成、テスト注文での利用、`productDelete` による商品と画像の削除を確認した。詳細は[アーキテクチャ](architecture.md#商品生成)に記載した。
  - 商品生成画面（入力・確認ダイアログ・進捗と結果・管理画面の商品ページへのリンク）、永続ジョブとワーカーの処理、生成履歴での表示と実行単位の削除を実装した。マイグレーション `0016_product_generation` を追加した。新規依存関係は `@napi-rs/canvas`、同梱フォントはNoto Sans JP Bold（SIL OFL 1.1）。
  - `test`（111件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。照会・書き込みはAdmin GraphQL `2026-07` のスキーマ、画面の部品はPolaris v2.0の型で検証した。
  - 2026年12月10日に開発サーバーでユーザーが商品を1件生成し、確認ダイアログを閉じても入力が保持されること、進捗と結果・商品ページへのリンクの表示、画像の折り返し・価格・在庫を追跡しない設定・販売チャネル非公開を確認した。照会でも同じ内容と画像の `READY` を確認した。生成履歴からの削除で、商品と管理画面の「ファイル」の画像が残らないことをユーザーが確認し、照会で商品が `null`、識別タグの検索が0件であることを確認した。
  - アプリの注文生成で生成した商品を使う操作、円以外の通貨、画像の処理の失敗・時間切れの実環境での表示、Fly.ioでの動作（`write_products` を含む設定のリリース、Fly.ioのシークレットに `SCOPES` がある場合はその更新）は未検証。注文での利用は `orderCreate` の直接実行で確認済み。
  - 2026年12月10日の開発ストアでのAPI検証: 販売チャネルに非公開の商品のバリエーションで `orderCreate` のテスト注文（#1048）を作成できた。注文が残る状態で商品を削除すると、明細の商品名・数量は残り、`variant`・`product` は `null` になった。画像は作成から約30秒後の照会で `READY` だった。`productSet` の応答で `read_publications` が必要な `resourcePublicationsCount` を選択すると、アクセス拒否のエラーが返ったが、商品は作成されていた。
- [ ] ストア分離・安全性・異常系の確認。各機能の自動テストと、上記の範囲の開発ストアでの確認は実施済み。公開版での総合的な確認は [#99](https://github.com/yanoryuichi/shopify-test-data-jp/issues/99) で行う

少量のデータで顧客・注文生成の成立性を先に検証する。長時間の生成を有効化する前にジョブ管理を実装する。

## Phase 4: MVPデプロイ（開発完了）

Fly.ioへのデプロイ環境の構築は [#19](https://github.com/yanoryuichi/shopify-test-data-jp/issues/19)（[PR #36](https://github.com/yanoryuichi/shopify-test-data-jp/pull/36)）で行った。

MVP開発中は同じShopifyアプリ登録と開発ストアを使い、Fly.ioでの確認時だけ開発プレビューを切り替える。Fly Machineは自動停止・起動を有効にする。定期バックアップは行わず、検証用DBで復元を一度確認する。初回デプロイとGitHub Actionsからの更新は手動で実行する。[運用手順](development.md#flyio-mvp検証環境)

作業ブランチでDocker、Fly.io、Shopify用のデプロイ設定と手動ワークフローを追加した。`fly config validate`、一時SQLiteでの起動・再起動・バックアップ復元を確認済み。Fly.ioのリモートビルドが成功し、`nrt` にMachine 1台と1GBのVolumeを作成した。`/healthz` はHTTP 200を返し、Fly.ioのヘルスチェックも通過した。ユーザーが `shopify.app.flyio.toml` の検証を通過させ、既存アプリのバージョン `testdata-jp-2` をリリースした。開発ストアの管理画面から初回アクセスするとHTTP 401を返した。Fly.ioのSecrets画面でシークレットを登録・反映した後、TestData JPの表示と、顧客および注文の生成・削除をユーザーが確認した。同じMachineが自動停止した後、管理画面からアプリを開くと再起動し、生成・削除履歴が残っていた。

- 顧客10件の生成リクエストを受けた2秒後にMachineに停止シグナルが送られた。再起動後、同じ履歴は住所登録済み10件、失敗・未処理0件だった。ユーザーがFly.io版で10件を削除し、Shopifyに今回のテスト顧客が残っていないことを確認した。停止時点のジョブ状態は未確認。中断した顧客・注文の書き込みを二重送信せずに照合する挙動は、模擬応答を使う既存テストで確認済み。
- Shopify CLIで `app/scopes_update` のサンプルを送信し、Fly.ioのハンドラーが受信してHTTP 200を返したことを確認した。実際の権限変更を起点とする購読からの配信は未検証。
- GitHub Actionsの **Deploy to Fly.io** は、2026年12月5日から13日までに `develop` から7回手動起動し、6回成功、1回失敗した（12月11日）。直近の12月13日の実行は成功した。
- 2026年12月12日、Fly.io上のアプリは稼働していたが、管理画面でexample.comの案内が表示された。Fly.io向け設定をバージョン `testdata-jp-4` としてリリースし直して復旧した。[#72](https://github.com/yanoryuichi/shopify-test-data-jp/issues/72) で、npm scriptsが使用するTOMLを `--config` で明示し、Shopify側の設定リリース（`deploy:shopify`）とFly.ioへのデプロイ（`deploy:flyio`）を分けた。曖昧な `deploy` scriptは削除した。切り替え・復旧手順は[運用手順](development.md#flyio-mvp検証環境)に記載した。誤更新を引き起こした操作は未特定。

- [x] Fly.ioの料金とリージョン・サイズの確認（[MVP検証環境の構成](development.md#flyio-mvp検証環境)）。本番運用環境の構成と費用は [#95](https://github.com/yanoryuichi/shopify-test-data-jp/issues/95) で扱う
- [x] Dockerfile、fly.toml、Fly Volume、シークレット管理
- [x] MVP検証環境のDBマイグレーション・バックアップ・復元手順。復元は一時SQLiteで確認した。本番運用環境のバックアップ・復旧は [#95](https://github.com/yanoryuichi/shopify-test-data-jp/issues/95) で扱う
- [x] 単一MachineでWebとジョブ処理を起動し、自動停止設定を確認
- [x] Shopify側のデプロイ用URL・Webhook設定を開発用設定と区別
- [x] デプロイ手順の整備（[#72](https://github.com/yanoryuichi/shopify-test-data-jp/issues/72)、[PR #73](https://github.com/yanoryuichi/shopify-test-data-jp/pull/73)）
- [x] デプロイ先でのMVPの動作確認（アプリの表示、顧客・注文の生成と削除、自動停止・起動後の履歴の保持）。MVP後に追加した機能のFly.ioでの動作確認の記録はなく、公開版の確認は [#99](https://github.com/yanoryuichi/shopify-test-data-jp/issues/99) で行う

## MVP後の機能追加（完了）

用途別プリセットの追加（[#43](https://github.com/yanoryuichi/shopify-test-data-jp/issues/43)）は `Not planned` とし、実装していない。

- [x] 注文番号・顧客名の画面表示（[#37](https://github.com/yanoryuichi/shopify-test-data-jp/issues/37)、[PR #49](https://github.com/yanoryuichi/shopify-test-data-jp/pull/49)、開発ストアで検証済み）
  - 顧客生成・注文生成の結果、生成履歴、削除画面に表示する。値はDBに保存せず、削除済みなど取得できない対象はIDで表示する。
  - 照会はAdmin GraphQL `2026-07` のスキーマで検証した。`test`（57件）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。
  - ユーザーがブラウザでアプリ管理画面を操作し、動作確認で問題がないことを確認した。
  - 履歴が多い場合の応答時間と、60日より前の注文の表示は未検証。
- [x] メールエイリアスによる顧客の一括生成（[#38](https://github.com/yanoryuichi/shopify-test-data-jp/issues/38)、[PR #51](https://github.com/yanoryuichi/shopify-test-data-jp/pull/51)、動作確認済み）
  - 既定の `example.com` に加え、指定した Gmail・Microsoft の個人向けメール（対象ドメインは[要件定義](requirements.md#顧客)）の `+` 別名を選べる。確認はダイアログで行う。
  - `test`（62件）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。
  - 開発サーバーでユーザーが動作確認し、問題がないことを確認した。
  - 各ドメインの `+` 付き宛先でのメール受信は未検証。

- [x] 顧客を指定したテスト注文の生成（[#39](https://github.com/yanoryuichi/shopify-test-data-jp/issues/39)、[PR #53](https://github.com/yanoryuichi/shopify-test-data-jp/pull/53)、開発ストアで動作確認済み）
  - 生成済み顧客を氏名・メールアドレスで検索して任意で指定できる。確認はダイアログで行い、同じページに進捗と結果を表示する。
  - `test`（64件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。顧客検索の照会はAdmin GraphQL `2026-07` のスキーマ、画面の部品はPolarisの型で検証した。
  - ユーザーが開発ストアで動作を確認した。生成した注文のShopify管理画面のチャネルは「TestData JP」と表示された。
  - Fly.ioでの動作と、生成済み顧客が多い場合の検索の応答時間は未検証。
- [x] アンインストール時のメールアドレス消去と未完了ジョブの管理（[#52](https://github.com/yanoryuichi/shopify-test-data-jp/issues/52)、[PR #54](https://github.com/yanoryuichi/shopify-test-data-jp/pull/54)、開発ストアで回帰確認済み）
  - `app/uninstalled` Webhookで、アンインストール前の実行の受信先アドレスを消去し、未完了のジョブを停止する。消去した実行は `example.com` で作成・照合を再開しない。設計は[アーキテクチャ](architecture.md#アンインストール時の処理)に記載した。
  - `test`（70件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。マイグレーション `0008_job_base_email_erased` を追加した。
  - PRレビューを受け、実行中のワーカーが各データの処理前・追加の書き込み前にジョブの状態を確認し、停止後に次の生成APIを呼ばないようにした。
  - 開発サーバーでユーザーがアプリをアンインストールし、Webhookの受信とセッションの削除、マイグレーションの適用を確認した。この時点で未完了のジョブと保存済みのアドレスはなく、消去・停止の処理は自動テストで確認した。
  - 未完了のジョブがある状態での実環境のアンインストール、再インストール後の画面表示、Webhookの再送は未検証。再インストール後に遅れて届いた再送が新しいセッションを削除し得る点は、テンプレート由来の既存動作のため対象外とした。

- [x] 注文番号からのテスト注文の複製（[#40](https://github.com/yanoryuichi/shopify-test-data-jp/issues/40)、[PR #55](https://github.com/yanoryuichi/shopify-test-data-jp/pull/55)、開発ストアで動作確認済み）
  - 注文生成画面で商品構成に「注文番号から複製」を選び、同じストアの注文を注文番号で検索して、商品バリエーションと注文時の数量を引き継いだテスト注文を作成する。仕様は[要件定義](requirements.md#注文)、設計は[アーキテクチャ](architecture.md#既存注文の複製)に記載した。
  - `test`（73件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。照会はAdmin GraphQL `2026-07` のスキーマ、画面の部品はPolarisの型で検証した。マイグレーション `0009_job_line_items` を追加した。
  - PRレビューを受け、検索後・検索中に注文番号を変更した場合は、再検索が成功するまで以前の結果を複製元にしないようにした。
  - 開発サーバーでユーザーがブラウザから複製を実行し、問題がないことを確認した。
  - Fly.ioでの動作、60日より前の注文の検索、明細が100件を超える注文、ギフトカードを含む注文の複製は未検証。

- [x] テスト注文の処理日時の指定（[#41](https://github.com/yanoryuichi/shopify-test-data-jp/issues/41)、[PR #57](https://github.com/yanoryuichi/shopify-test-data-jp/pull/57)、開発ストアで動作確認済み）
  - 日本時間の日時を任意で指定し、1回の実行の全件に同じ処理日時を設定する。未来の日時は拒否する。仕様は[要件定義](requirements.md#注文)、設計は[アーキテクチャ](architecture.md#注文日時)に記載した。
  - 開発ストアで約90日前の `processedAt` の注文を作成・照会・削除できることを確認し、60日より前の日時も許可した。
  - `test`（76件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。`orderCreate` はAdmin GraphQL `2026-07` のスキーマ、画面の部品はPolarisの型で検証した。マイグレーション `0010_job_processed_at` を追加した。
  - 画面上の表記は「注文日時」とした。
  - 開発サーバーでユーザーが日時を指定して注文を生成し、正常に作成されることを確認した。分析での日付の扱いは未検証。

- [x] テスト注文の追加項目と配送の指定（[#42](https://github.com/yanoryuichi/shopify-test-data-jp/issues/42)、[PR #58](https://github.com/yanoryuichi/shopify-test-data-jp/pull/58)、開発ストアで動作確認済み）
  - 注文番号からの複製では、元注文の追加項目（追加の詳細）を全件に引き継ぐ。通常の注文生成では、配送先（なし・テスト顧客の住所・架空住所）と、ストアの配送設定にある日本向けの固定料金の配送方法を指定できる。仕様は[要件定義](requirements.md#注文)、設計は[アーキテクチャ](architecture.md#配送先と配送方法)に記載した。
  - `test`（82件、`--pool=threads` で実行）・`lint`・`typecheck`・`build` が通過した。照会・`orderCreate` はAdmin GraphQL `2026-07` のスキーマ、画面の部品はPolarisの型で検証した。マイグレーション `0011_job_order_details` を追加した。
  - `read_shipping` なしでは開発ストアで配送設定を読めず権限の案内が表示されたため、アプリ設定のスコープに `read_shipping` を追加した。Fly.io版への設定のリリースは未実施。
  - 開発サーバーでユーザーが配送先「テスト顧客の住所」と配送方法を指定して注文を生成した。照会で配送先・配送方法の反映と、顧客の既定住所が変わらないことを確認した。
  - 架空住所の注文で、配送先の反映を確認した。テスト顧客の既定住所が生成した住所に変わり、住所録に追加されることが分かったため、実行の最後に既定住所を元に戻す処理を追加した（マイグレーション `0012_job_restore_address`）。生成した住所は住所録に残る。
  - 開発ストアで架空住所の注文を作成し、実行後に既定住所が元に戻ることを確認した。
  - 開発ストアで、追加の詳細（配送希望日）がある注文を複製し、生成した注文に同じ項目が引き継がれることを確認した。
  - PRレビューを受け、例外で終了する場合も既定住所を戻すようにした。元のエラーを残し、戻せなかった場合は実行結果に表示する。
  - Fly.ioでの動作（`read_shipping` を含む設定のリリース）、運送会社の計算料金や市場別の配送設定を使うストア、アンインストール時の追加項目の消去の実環境での動作は未検証。
  - 追加項目の複製元には、テーマのカートページに「カスタムLiquid」で置いた入力欄からカート更新API（`/cart/update.js`）でカート属性を保存し、ストアから注文したものを使った。`form="cart"` でフォームに関連付ける方式では、注文に属性が保存されなかった。

- [x] 注文生成の入力項目拡張と複製時の引き継ぎ項目選択（[#59](https://github.com/yanoryuichi/shopify-test-data-jp/issues/59)、[PR #63](https://github.com/yanoryuichi/shopify-test-data-jp/pull/63)、開発ストアで動作確認済み）
  - 通常の注文生成と複製で追加項目と注文メモを入力・編集でき、複製では追加項目・注文メモ・タグの引き継ぎを選べる。アプリの管理用タグは引き継がない。仕様は[要件定義](requirements.md#注文)、設計は[アーキテクチャ](architecture.md#追加項目注文メモ)に記載した。
  - `test`（85件、`--pool=threads` で実行）・`lint`・`typecheck`・`build` が通過した。照会・`orderCreate` はAdmin GraphQL `2026-07` のスキーマ、画面の部品はPolarisの型で検証した。マイグレーション `0013_job_note_tags` を追加した。
  - 開発ストアで、通常の注文生成での追加項目・注文メモの入力と、複製でのタグの引き継ぎ・管理用タグの除外・追加項目と注文メモの編集が反映されることを確認した（#1036、#1037）。
  - PRレビューを受け、複製元を切り替えたときに引き継ぎの選択を初期状態に戻すようにし、開発ストアで確認した。`test` は86件が通過した。
  - Shopifyでのタグ・追加項目の上限、タグの引き継ぎによるShopify Flowの動作、アンインストール時の消去の実環境での動作は未検証。

- [x] 注文複製でメタフィールドを引き継ぐ（[#61](https://github.com/yanoryuichi/shopify-test-data-jp/issues/61)、[PR #64](https://github.com/yanoryuichi/shopify-test-data-jp/pull/64)、開発ストアで動作確認済み）
  - 公式資料で名前空間・アクセス権・型・上限を確認し、引き継ぐ対象・除外する対象をユーザーと決定した。仕様は[要件定義](requirements.md#注文)、設計は[アーキテクチャ](architecture.md#メタフィールドの引き継ぎ)に記載した。
  - 開発ストアのテスト注文 #1033 に検証用のメタフィールドと定義2件を設定し、照会結果・照会コスト・定義違反の値の書き込みを確認した。
  - 複製でメタフィールドの引き継ぎを選べるようにした。`test`（88件、`--pool=threads` で実行）・`lint`・`typecheck`・`build` が通過した。照会はAdmin GraphQL `2026-07` のスキーマ、画面の部品はPolarisの型で検証した。マイグレーション `0014_job_metafields` を追加した。
  - 開発ストアで、引き継ぐ・引き継がないメタフィールドの表示と確認ダイアログを確認した。定義に違反する値を含めて生成すると、`orderCreate` が注文全体を拒否し、作成失敗として表示されることを確認した。
  - 違反する値を直した後に生成した注文（#1038）に、引き継いだ4件だけが同じ値で付き、除外した2件が付かないことを照会で確認した。
  - 他アプリのメタフィールドの照会結果、メタフィールドの引き継ぎによるShopify Flowの動作、アンインストール時の消去の実環境での動作は未検証。
  - 検証用の値は、定義なし（`tdjp_undefined`、`tdjp_json`）、顧客への参照（`tdjp_customer`）、このアプリ専用（`tdjp_own`）、定義あり（`tdjp_defined`）、値の設定後に作成した定義（最大5文字）に違反するもの（`tdjp_invalid`）の6件。違反する値は `metafieldsSet` では `type` を指定すると受け付けられたが、`orderCreate` では `type` を指定しても `INVALID` で注文全体が拒否された。照会コストは、注文1件で要求58、注文番号の検索で要求108（上限2000）だった。検証用の値と定義は #1033 に残している。

- [x] 注文複製でメタフィールドの値を編集して設定する（[#65](https://github.com/yanoryuichi/shopify-test-data-jp/issues/65)、[PR #71](https://github.com/yanoryuichi/shopify-test-data-jp/pull/71)）
  - Issueの方針案とコメントの補足仕様に基づき、編集できる型（テキスト・数値・真偽値・日付・日時・`json` と対応する `list.` 型）、空欄の扱い、個別の除外、サーバー側の照合方式を決定した。`date_time` を含めること、編集できる `list.` 型の範囲、数値に整数・小数の両方を含めることはユーザーの確認を得た。仕様は[要件定義](requirements.md#注文)、設計は[アーキテクチャ](architecture.md#メタフィールドの引き継ぎ)に記載した。
  - 複製の画面で引き継ぐメタフィールドの値を編集し、個別に除外できるようにした。読み取り専用の型は値の表示と除外だけを扱う。サーバーは複製元を再取得して名前空間・キー・型と読み取り専用の値を照合し、編集した値を型ごとに再検証する。
  - `test`（122件、`--pool=threads` で実行）・`lint`・`typecheck`・`build` が通過した。画面の部品はShopify AI Toolkitの検証で確認した。DBのスキーマは変更していない。
  - 開発ストアで、#1033 を複製元に、不正な入力（JSONの誤り・空欄）のエラー表示、値の編集と「複製元の値に戻す」、個別の除外、確認ダイアログの表示を確認した。生成した注文（#1053）を照会し、編集後の値と除外が反映され、複製元が変わっていないことを確認した。
  - 開発ストアの検証用メタフィールドにない型（数値・真偽値・日付・日時・`list.` 型・読み取り専用の型）の画面での編集とShopifyの受け付け、タイムゾーン付きの日時や `[]` の書き込み、他アプリのメタフィールド、Shopify Flowの動作、アンインストール時の消去の実環境での動作は未検証。これらは自動テストで検証規則だけを確認した。

- [x] 顧客未指定時に注文ごとに別の顧客をランダムに割り当てる（[#56](https://github.com/yanoryuichi/shopify-test-data-jp/issues/56)、[PR #66](https://github.com/yanoryuichi/shopify-test-data-jp/pull/66)、開発ストアで動作確認済み）
  - 顧客を指定しない場合、生成済み顧客をランダムな順に並べて注文ごとに割り当て、足りなければ一巡後に重複して使う。配送先が「テスト顧客の住所」の場合は既定の住所がある顧客だけを使い、架空住所では使用した全顧客の既定住所を戻す。仕様は[要件定義](requirements.md#注文)、設計は[アーキテクチャ](architecture.md#テスト顧客の選択と割り当て)に記載した。
  - `test`（94件、`--pool=threads` で実行）・`lint`・`typecheck`・`build` が通過した。照会はAdmin GraphQL `2026-07` のスキーマで検証した。マイグレーション `0015_order_customer_id` を追加した。
  - 開発ストアで、顧客を指定せず3件ずつ生成した。配送先なし（#1039〜#1041）、テスト顧客の住所（#1042〜#1044）、架空住所（#1045〜#1047）のいずれも、ローカルSQLiteの読み取り専用の確認で3件が別々の顧客に割り当てられていた。架空住所では3人分の元の既定住所が記録され、Shopifyの応答で戻ったことを確認した（`restored: true`）。
  - 住所のない顧客を除外する動作と、再開時に割り当てを引き継ぐ動作は自動テストでのみ確認した。
  - PRレビューを受け、既定住所の読み取り中にジョブが停止した場合は注文を作成しないようにし、回帰テストを追加した。`test` は95件が通過した。

- [x] 生成履歴のページネーション（[#50](https://github.com/yanoryuichi/shopify-test-data-jp/issues/50)、[PR #68](https://github.com/yanoryuichi/shopify-test-data-jp/pull/68)、開発ストアで動作確認済み）
  - 生成履歴を20件ずつ表示し、表の前後ページのボタンで移動できる。DBからは表示するページの分だけ取得し、注文番号・顧客名・商品名の照会もそのページの対象に限る。設計は[アーキテクチャ](architecture.md#生成履歴)に記載した。
  - 自動更新と照会の判定は表示中のページの行だけで行う（Issueのコメントでユーザーと決定）。ページ外に実行中のジョブがあっても、完了済みのページは自動更新せず、開いたときに1回だけ照会する。
  - `test`（114件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。画面の部品はPolarisの型とShopify AI Toolkitの検証で確認した。
  - 開発ストアでユーザーが生成履歴の表示・ページ移動・削除画面からの戻り・実行中ジョブの自動更新を確認し、問題がないことを確認した。
  - 履歴が非常に多い場合の応答時間は未検証。

- [x] 生成履歴から選択したデータを一括削除する（[#46](https://github.com/yanoryuichi/shopify-test-data-jp/issues/46)、[PR #69](https://github.com/yanoryuichi/shopify-test-data-jp/pull/69)、開発ストアで動作確認済み）
  - #45 より先に着手するため、Issueの依存関係から #45 を外した。部分失敗の理由は従来の削除画面で確認し、詳細ダイアログでの表示と個別削除の導線は #45 で検討する。削除順序・商品の扱い・選択範囲などの決定はIssueのコメントに記録した。設計は[アーキテクチャ](architecture.md#生成履歴)に記載した。
  - 一覧の行にチェックボックスを追加し、確認ダイアログで対象ストアと種別ごとの件数を確認して削除できるようにした。従来の実行単位の削除画面は残した。
  - `test`（117件、`--pool=threads` で実行）・`lint`・`typecheck`・`build` が通過した。画面の部品はPolarisの型とShopify AI Toolkitの検証で確認した。Shopifyへの照会・削除の操作は変更していない。
  - 開発ストアで、顧客1件の実行と、その顧客に割り当てた注文2件（#1051、#1052）の実行を選んで削除した。確認ダイアログに対象ストア・種別ごとの件数・注意文が表示された。ローカルSQLiteの読み取り専用の確認で、注文2件の削除後に顧客が削除され、3件とも削除済みと記録されていることを確認した。削除後も2行は一覧に残り、対象の「（削除済み）」表示と削除件数が反映され、チェックボックスは選択できない状態になった。
  - 顧客の実行だけを選んだ場合の拒否の記録、商品の実行を含む削除、多数の実行を選んだ場合の応答時間は、開発ストアでは未検証（自動テストで確認）。
  - PRレビューを受け、確認ダイアログを開いた時点の対象・件数・確認用ハッシュを固定して表示と送信に使うようにした。確認用ハッシュに対象の削除状態を含め、対象IDが同じでも削除状態が変われば、Shopifyを照会せずに拒否するようにした（実行単位の削除画面と共通）。回帰テストを追加し、`test`（118件）・`lint`・`typecheck`・`build` が通過した。開発ストアで、2つの実行を選んで確認ダイアログを開いたまま、別のタブで一方の実行（注文3件）を実行単位の削除画面から削除した。元のダイアログで削除を実行すると、選び直しを求めるメッセージが表示された。ローカルSQLiteの読み取り専用の確認で、別のタブで削除した注文3件以外に新しい削除の記録がなく、もう一方の実行が削除されていないことを確認した。

- [x] UI設計仕様に基づく管理画面の改善（[#74](https://github.com/yanoryuichi/shopify-test-data-jp/issues/74)、[PR #76](https://github.com/yanoryuichi/shopify-test-data-jp/pull/76)）
  - [UI設計](ui-design.md)（#45）に基づき、トップページ、顧客・商品・注文の生成画面、生成履歴、個別・一括削除の画面を実装した。調整した点と理由は[UI設計の第13章](ui-design.md#13-実装での調整74)に記録した。
  - 生成履歴の一覧はShopifyを照会せず、表示名は詳細ダイアログを開いたときに1実行分だけ取得する。設計は[アーキテクチャ](architecture.md#生成履歴)に記載した。
  - 開発ストアでの表示は、ユーザーが画面ごとに確認しながら調整した（[PR #76](https://github.com/yanoryuichi/shopify-test-data-jp/pull/76)）。確認した操作の内訳は記録していない。

- [x] 注文の新規作成で商品バリエーションと数量を指定する（[#77](https://github.com/yanoryuichi/shopify-test-data-jp/issues/77)、[PR #78](https://github.com/yanoryuichi/shopify-test-data-jp/pull/78)、開発ストアで動作確認済み）
  - 公式資料（Admin GraphQL `2026-07`）で `productVariants` の検索構文・ページング、`InventoryItem.tracked` の権限（`read_products` で可）、`orderCreate` の `inventoryBehaviour` を確認した。明細数・数量の上限は資料に記載がないため、ユーザーと合意して明細50行・数量1〜999とした。`BYPASS` は既存の実装で指定済みで、複製と共通である。仕様は[要件定義](requirements.md#注文)、設計は[アーキテクチャ](architecture.md#商品バリエーションと数量)、画面は[UI設計](ui-design.md#7-注文生成)に記載した。
  - 新規作成の商品の自動選択をやめ、検索・絞り込み（初期値はテスト商品）・複数選択・数量編集・行削除と、通常商品を含む場合の注意を追加した。テスト商品はアプリの生成記録で判定する。サーバーは送信時と各注文の作成前にバリエーションを再取得し、削除・価格変更などがあれば置き換えずに拒否・停止する。マイグレーション `0018_order_line_item_source` を追加した。#77以前の実行は従来どおり再開・表示できる。
  - 開発中の画面をユーザーが確認し、Issueのコメントで補足仕様を決めた。商品の検索を商品追加ダイアログに分け（チェックボックスでの複数選択、追加済みの選択不可、検索条件を変えても選択を保持、キャンセルで反映しない）、「数量を追加」を廃止し、ラベルを見直した。商品区分は横並びの切り替え、検索語は約400msのデバウンスで自動検索とした。Polarisに選択状態を持つ横並びの部品がないため、切り替えは `s-clickable-chip` で実装した（[UI設計の第13章](ui-design.md#13-実装での調整74)）。参考図 `order-create.svg` を更新し、`order-add-products.svg` を追加した。
  - `test`（143件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。照会はAdmin GraphQL `2026-07` のスキーマ、画面の部品はPolarisの型とShopify AI Toolkitの検証で確認した。
  - 2026年12月12日に、ユーザーが開発ストアで動作を確認した。
  - [PR #78](https://github.com/yanoryuichi/shopify-test-data-jp/pull/78) のレビューを受け、「さらに表示」が検索語の変更直後に別の検索条件のカーソルを使わないよう、結果に検索条件を保持して同じ条件の続きだけを読み込むようにした。また、確認時の通貨を送信し、サーバーで再取得したストアの通貨と照合して、不一致や通貨の混在を拒否するようにした。回帰テストを追加し、`test`（144件）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。2026年12月12日に、修正後の動作をユーザーが開発ストアで確認した。ダイアログの開閉・キャンセル・複数追加・検索条件変更時の選択保持・追加済みの重複防止の画面操作は、自動テストの対象外である。

- [x] 既存顧客をテスト用顧客として登録する（[#79](https://github.com/yanoryuichi/shopify-test-data-jp/issues/79)、[PR #81](https://github.com/yanoryuichi/shopify-test-data-jp/pull/81)）
  - 公式資料（Admin GraphQL `2026-07`）で `customers` の検索構文・並び順・必要な権限（`read_customers`、既存の `write_customers` に含まれる）を確認した。未確定だった4点はユーザーが決定した。登録・解除は新しいページで行う。検索はShopifyの顧客検索を使う。アンインストール時に登録を削除し、プライバシー関連Webhookは今回追加しない。元の既定の住所がない顧客は実行を止めず、結果で明示する。仕様は[要件定義](requirements.md#テスト用に登録した既存顧客79)、設計は[アーキテクチャ](architecture.md#テスト顧客の登録)、画面は[UI設計](ui-design.md#テスト顧客の登録79)に記載した。
  - 登録テーブル `test_customer`（マイグレーション `0019_test_customers`）、「テスト顧客の登録」ページ、注文生成での登録顧客の指定（新規・複製）、各注文の作成前の再確認、アンインストール時の登録の削除、既定の住所を戻せない場合の表示を追加した。依存関係は追加していない。
  - `test`（151件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。照会はAdmin GraphQL `2026-07` のスキーマ、画面の部品はShopify AI Toolkitの検証で確認した。
  - 2026年12月13日に、ユーザーが開発ストアで確認した。管理画面で作った既存顧客2人（既定の住所あり・住所も氏名もなし）の検索・登録・解除、登録顧客への注文の新規作成・複製、配送先（指定しない・顧客の住所・架空の住所）ごとの生成、生成した注文の削除を行った。DBの記録とShopifyの読み取りで、次を照合した。
    - 指定した実行は登録顧客で作成され、自動選択の5件はアプリが生成した顧客だけを使った。
    - 既定の住所がある顧客は元の住所に戻り、既定の住所がない顧客は「戻せない」と記録された。
    - 削除したのはアプリが記録した注文だけで、登録顧客本体と、アプリ以外で作った同じ顧客の注文は残った。
  - 開発ストアで、氏名が未設定の顧客に架空住所の注文を作ると、Shopifyが架空の氏名を顧客の氏名に設定することが分かった。氏名がある顧客の氏名は変わらなかった。配送先の説明と確認ダイアログに明記した（[アーキテクチャ](architecture.md#テスト顧客の登録)）。
  - アプリが作る注文は、明細の `requiresShipping` を渡していないため配送不要になり、マイページの注文状況画面で配送先が表示されないことが分かった。#79以前からの動作のため、別のIssueで扱う（ユーザーの決定）。
  - [PR #81](https://github.com/yanoryuichi/shopify-test-data-jp/pull/81) のレビューを受け、2点に対応した。
    - Shopifyで登録顧客を削除した後の実行と再開で、別の顧客に置き換えずに停止することを自動テストに追加した。開発ストアでは、生成中に顧客を削除した場合に3件とも作成されて完了し、注文の顧客が `null` になった。削除と作成の前後関係は確認していない。稀なケースのため、ユーザーの判断でこれ以上調べず、コードは変えない（[アーキテクチャ](architecture.md#テスト顧客の登録)）。
    - 既定の住所を戻せない警告を、その顧客の注文が作成済みか結果不明の場合だけ表示するようにした。注文を送る前の停止と作成の拒否では表示しない。回帰テストを追加した。
    - `test`（153件、`--pool=threads`）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。
  - 開発ストアで、登録顧客を指定した5件の生成中に登録を解除した。2件の作成後に `selected_customer` で停止し、残り3件は未処理のまま作成されなかった（画面の表示とDBの記録で確認）。解除後の再開での再停止は自動テストだけで確認した。登録したままShopifyで削除した顧客での新しい実行・再開と、アンインストール時の登録の削除は、開発ストアでは未検証（自動テストで確認）。

- [x] テスト注文を「配送が必要」な注文として作成する（[#82](https://github.com/yanoryuichi/shopify-test-data-jp/issues/82)、[PR #83](https://github.com/yanoryuichi/shopify-test-data-jp/pull/83)）
  - 公式資料（Admin GraphQL `2026-07`）で、`OrderCreateLineItemInput.requiresShipping`（省略時は `false`、バリエーションから引き継がない）、`InventoryItem.requiresShipping`（`read_inventory` または `read_products` で読める）、`LineItem.requiresShipping` を確認した。スコープは追加していない。仕様は[要件定義](requirements.md#注文)、設計は[アーキテクチャ](architecture.md#配送先と配送方法)、画面は[UI設計](ui-design.md#7-注文生成)に記載した。
  - 新規作成ではバリエーションの設定を、複製では複製元の明細の値を明細ごとに `orderCreate` に渡すようにした。配送が必要な明細がある場合は配送先を画面・サーバーで必須にし、複製でも配送先を指定できるようにした。確認ダイアログに外部連携の注意を追加し、実行結果・生成履歴の詳細に複製の配送先を表示するようにした。配送の要否はジョブの `lineItems`（JSON）に保存するため、マイグレーションは追加していない。#82以前のジョブは従来どおり配送の要否を渡さずに作成・再開する。依存関係は追加していない。
  - `test`（156件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。照会はAdmin GraphQL `2026-07` のスキーマ、画面の部品はShopify AI Toolkitの検証で確認した。
  - 参考図 `order-copy.svg` は更新していない（配送欄は文字の画面構成図に追加した）。
  - 開発ストアでユーザーが画面を確認し、配送が必要な商品を含む場合の案内が通常の黒い文字で分かりにくいとの指摘を受けた。「指定しない」の間だけ配送先の欄のエラー（赤字）で表示し、配送先を選ぶと消すようにした（[UI設計](ui-design.md#7-注文生成)）。
  - 2026年12月13日に、ユーザーが開発ストアで新規作成・複製・作成した注文の表示を確認した。管理画面で明細と注文が「配送が必要」になり配送先が入っていること、フルフィルメントの操作ボタンが表示されること（操作はしていない）、マイページの注文状況画面に配送先が表示されることを確認した。Shopify CLIの読み取り専用の照会とローカルSQLiteの読み取りで、次を照合した。
    - #1081（新規作成、配送不要・配送が必要の混在、テスト顧客の住所）: 明細ごとに `requiresShipping` が `false`・`true`、注文の `requiresShipping` が `true`、配送先あり、`test: true`。
    - #1082（既存注文の複製、テスト顧客の住所）: 複製元の明細の `requiresShipping: true` を引き継ぎ、配送先あり。
    - #1083（新規作成、配送が必要な商品のみ、テスト顧客の住所）: 明細と注文が `requiresShipping: true`、配送先あり。
    - #1084（新規作成、配送不要の商品のみ、テスト顧客の住所）: 明細と注文が `requiresShipping: false`。
    - #1085（新規作成、配送不要の商品のみ、配送先の指定なし）: 配送先なしで確認・生成でき、明細と注文が `requiresShipping: false`、配送先は `null`。
    - ジョブの `lineItems` に明細ごとの `requiresShipping` が保存されていた。
  - 開発ストアでは未検証（自動テストで確認）: 架空の住所での生成、確認後・実行中の配送設定の変更による拒否・停止、#82以前のジョブの再開。

- [x] 注文生成の顧客選択を検索ダイアログに変更する（[#80](https://github.com/yanoryuichi/shopify-test-data-jp/issues/80)、[PR #84](https://github.com/yanoryuichi/shopify-test-data-jp/pull/84)、開発ストアで概ね確認済み）
  - 新規作成と複製で共通の顧客選択ダイアログを追加し、注文生成画面には確定した顧客と選択・変更・解除の操作だけを表示するようにした。検索対象（テスト顧客・通常顧客・すべて）の切り替え、表での単一選択とテスト顧客の区分（生成済み・登録済み・未登録）の表示、「さらに表示」、未確定の選択の保持を実装した。仕様は[要件定義](requirements.md#注文)、設計は[アーキテクチャ](architecture.md#テスト顧客の選択と割り当て)、画面は[UI設計](ui-design.md#7-注文生成)に記載した。
  - 未登録の顧客の登録導線は、入力中の注文フォームを失わないよう、ユーザーの決定によりダイアログ内で#79と同じ注意の確認と明示的な確定を経て登録する方式とした。登録処理は#79のActionをそのまま使う。
  - 公式資料（Admin GraphQL `2026-07`）で `customers` のカーソルによるページング（`after`、`pageInfo`）を確認し、スキーマで検証した。スコープは追加していない。Polarisの単一選択は行ごとの `s-choice-list` で実装し、Shopify AI Toolkitで部品を検証した。マイグレーションと依存関係は追加していない。参考図 `order-choose-customer.svg` を追加し、`order-create.svg`・`order-copy.svg` の顧客欄を更新した。
  - 開発中の画面をユーザーが確認し、検索結果を表にして各顧客の区分を列に含めること、顧客区分の名前を他の画面の用語に合わせることの指摘を受けた。表の氏名の列にラジオボタンを置き、区分の名前を「テスト顧客」「すべて」に変更した（[UI設計](ui-design.md#7-注文生成)）。
  - Issueのコメント「顧客選択ダイアログのUI変更案」（追加合意）に従い、用語を「検索対象」「テスト顧客／すべての顧客」「生成済み・登録済み・未登録」に変えた（「テスト顧客の登録」ページのバッジも「生成済み」に変更）。検索条件を見出し付きの枠にまとめて検索結果と区切り線で分け、表示中の件数を表示するようにした。検索はデバウンスと切り替え時の自動検索をやめ、初回の表示と、検索ボタン・Enterキーでの明示的な実行だけにした。「さらに表示」は実行済みの検索条件のカーソルを使う。参考図 `order-choose-customer.svg` を更新した。
  - ユーザーの指摘により、検索結果の操作列のボタンを「登録」から「テスト顧客に登録」に変えた。
  - ユーザーの確認を受け、基本設定の顧客欄の説明を、合意した用語（生成済み・登録済みのテスト顧客）に合わせ、配送先が「テスト顧客の住所」の場合は既定の住所がある顧客から選ぶことを加えた。自動選択の動作は変えていない。
  - ユーザーの指摘により、テスト注文に指定できるのはテスト顧客だけであることを示すため、基本設定の欄のラベルを「顧客」から「テスト顧客」に変え、ボタンとダイアログの見出しを「テスト顧客を選択」「テスト顧客を変更」にした。実行結果・生成履歴の生成条件の項目名も「テスト顧客」に揃えた。欄の説明に、通常の顧客はテスト顧客に登録すると指定できることを加えた。
  - ユーザーの指示により、検索対象を「テスト顧客」「通常顧客」「すべて」の3つにした（Issueのコメントで合意した「テスト顧客」「すべての顧客」から変更。商品追加ダイアログに合わせ、登録したい顧客を探しやすくするため）。「通常顧客」はShopifyの検索結果からテスト顧客を除いて表示し、20人に達するまで最大5ページを読む。
  - 最終的に `test`（162件、`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` が通過した。ダイアログの開閉・キャンセル・選択の保持・登録の画面操作は自動テストの対象外である。変更内容はIssue #80 にコメントした。
  - 2026年12月13日に、ユーザーが開発サーバー（開発ストア）で画面を確認し、網羅的ではないがおおむね問題ないとの結果だった。確認した項目の内訳は記録していない。ローカルSQLiteの読み取り専用の確認で、確認中にテスト顧客の登録が1件記録されていた（ダイアログからの登録と考えられる）。この時点では、実装後の注文生成の記録はなかった。
  - その後、PR #84 のレビュー時に、ユーザーが開発ストアで、ダイアログから登録済みの顧客を選択してテスト注文を1件生成し、指定した顧客と生成された注文の顧客が一致することを確認した（[PR #104](https://github.com/yanoryuichi/shopify-test-data-jp/pull/104) のレビューコメントに記録）。
  - ダイアログで指定した顧客での複製と、自動選択の回帰は、開発ストアでは未検証（自動テストで確認）。公開版での総合的な確認は [#99](https://github.com/yanoryuichi/shopify-test-data-jp/issues/99) で行う。

## Phase 5: GitHub一般公開（完了）

- [x] MIT Licenseの適用と第三者ライセンスの確認（[#85](https://github.com/yanoryuichi/shopify-test-data-jp/issues/85)、[PR #101](https://github.com/yanoryuichi/shopify-test-data-jp/pull/101)）
  - `LICENSE`（`Copyright (c) 2026 Ryuichi`）と `THIRD_PARTY_NOTICES.md` を追加し、`package.json` と `package-lock.json` に `"license": "MIT"` を設定した。`package.json` の `private: true` はnpmへの誤公開を防ぐため維持した。
  - 2026年12月21日に次を確認した。リポジトリでソースコードを配布する範囲では、ライセンス上の未解決事項はない。
    - Shopify公式テンプレート: MIT License。取り込み時のファイルに `LICENSE.md` が含まれていなかったため、配布元の著作権表示と許諾文を `THIRD_PARTY_NOTICES.md` に転記した。
    - Noto Sans JP Bold: SIL Open Font License 1.1。フォントとライセンス文は配布元と一致し、無改変である。ライセンス文に含まれない著作権表示は、フォントのメタデータから `THIRD_PARTY_NOTICES.md` に記載した。
    - `public/favicon.ico`: 配布元のテンプレートと一致するRemixのロゴ。テンプレートのMIT Licenseの対象だが、名称とロゴはShopify Inc.の商標のため、その旨を記載した。独自アイコンの作成は[#97](https://github.com/yanoryuichi/shopify-test-data-jp/issues/97)で扱う。
    - `docs/ui-design/` のSVG: 外部画像の埋め込みやフォントの同梱はない。
    - npmパッケージ: リポジトリに含まれない。`package-lock.json` の記載では、本番依存はMIT、ISC、Apache-2.0、BSD系などの許諾型と、`caniuse-lite` のCC-BY-4.0だった。開発依存には `axe-core` のMPL-2.0がある。`@shopify/polaris-types`（開発時の型定義のみ）はライセンスの記載がないが、再配布していない。
  - 2026年12月21日に、既定ブランチの `develop` へのマージ後、GitHubが「MIT License」と自動判定したことを確認した。
  - 未検証: Dockerイメージやビルド成果物を第三者に配布する場合の、同梱パッケージとネイティブバイナリ（`@napi-rs/canvas` のSkiaなど）の表示条件。現在は配布していない。法律の専門家による確認は受けていない。
- [x] 公開前の情報点検と整理（[#86](https://github.com/yanoryuichi/shopify-test-data-jp/issues/86)、[PR #102](https://github.com/yanoryuichi/shopify-test-data-jp/pull/102)）
  - 2026年12月21日に、現行ファイル、全ブランチのコミット履歴（110件）とPRの参照、Issue・PRの本文・コメント・レビュー・編集履歴、Actionsのログ（59件）を、パターン検索と文脈の確認で点検した。タグ・リリース・Actionsの成果物・添付画像はなかった。
  - 認証情報、実在の顧客・取引先の情報、個人のメールアドレス、実ストアのドメインは見つからなかった。コミットのメールアドレスはGitHubのnoreplyである。
  - `public/favicon.ico`（Remixのロゴ）を削除し、`THIRD_PARTY_NOTICES.md` を更新した。過去のコミットには残る。独自アイコンは[#97](https://github.com/yanoryuichi/shopify-test-data-jp/issues/97)で扱う。
  - 開発ストアでの検証注文の記載、ShopifyアプリのID、デプロイログのFly.ioのマシンIDとイメージ名は、秘密情報ではないため、ユーザーの判断により現状のまま公開可とした。履歴の書き換えと認証情報の変更は行っていない。
  - 未検証: 専用の秘密情報スキャナーは使用していない。
- [x] 第三者向けの環境構築手順・設定ファイルの整備（[#87](https://github.com/yanoryuichi/shopify-test-data-jp/issues/87)、[PR #103](https://github.com/yanoryuichi/shopify-test-data-jp/pull/103)）
  - [環境構築ガイド](setup.md)を追加した。第三者は `shopify.app.toml` を編集せず、`--client-id` で自分のアプリを指定して起動する。Fly.io用の設定ファイルには作者の環境専用であることを記載した。
  - 2026年12月21日に、WSL1のDebianとNode.js 26.14.0で、変更前の `develop` を別ディレクトリに新規クローンし、`npm ci`、`npm run setup`、lint、typecheck、test（162件、threadsプール）、buildの通過を確認した。
  - Shopify CLI 5.2.4のヘルプとソースで、`--client-id` が `client_id` だけを起動時に上書きすることを確認した。
  - 同日、新規クローンから、作者のアプリとは別に登録したアプリと新しい開発ストアを使い、`npm run dev:wsl -- --client-id <Client ID>` で起動した。4つのスコープの自動付与、管理画面での表示、顧客1件の生成と削除をユーザーが確認した。検証用DBの記録でも、生成の完了と削除済みを照合した。注文・商品の生成はこの環境では確認していない。終了後の `git status` に差分はなく、アプリ登録と保護対象顧客データの設定の手順に、実際の画面との相違はなかった。
  - 未検証: 作者と異なるShopifyアカウント・組織での構築、WSL1以外のOSでの起動（`npm run dev` を含む）、第三者のFly.io環境へのデプロイ。
- [x] 公開用README・関連ドキュメントの整備（[#88](https://github.com/yanoryuichi/shopify-test-data-jp/issues/88)）
  - READMEを現行の実装に合わせて全面的に書き直し、機能、利用上の制限、公開状況、技術スタックを記載した。
  - `AGENTS.md`、要件定義、アーキテクチャ、開発ガイドの古い記述を更新し、過去の経緯と現行仕様を区別した。開発ガイドは現在のソースコードに対する手順書とし、過去のコードや検証の経緯の記述を除いた。アーキテクチャは機能別に再構成して現在の設計とその理由に絞り、ほかに残っていない検証記録は本資料の各項目に移した。`CHANGELOG.md` は公式テンプレートの変更履歴で、本アプリの履歴と誤解されやすいため削除した。
  - ロードマップの完了状況をIssue・PR・GitHub Actionsの記録と照合し、Phase 5・6と将来候補を整理した。
  - 2026年12月21日に、Markdownの相対リンクと見出しへのリンクに切れがないこと、`test`（`--pool=threads` で実行）・`lint`・`typecheck`・`build`・`git diff --check` の通過を確認した。アプリのコードと設定は変更していない。
  - 未検証: 資料・コード・GitHub上の記録に基づく確認で、実機での再検証は行っていない。外部リンクの到達確認と、GitHub上での表示確認も行っていない。
- [x] テンプレート由来の不要な設定ファイルの整理（[#105](https://github.com/yanoryuichi/shopify-test-data-jp/issues/105)）
  - `pnpm-workspace.yaml`、`.eslintignore`、`.editorconfig`、Cursor用の `.cursor/mcp.json`、Gemini CLI用の `.gemini/` と、`package.json` のpnpm・Yarn・Bun用の項目（`pnpm`・`resolutions`・`trustedDependencies`）を削除した。`.prettierignore` と `.dockerignore` からも、対応する不要な行を除いた。
  - `package-lock.json` を再生成しても差分がなく、依存関係は変わらない。Prettierの整形結果は、対象136ファイルで `.editorconfig` の削除前後とも同じだった。
  - 2026年12月21日に、変更後のファイルを別ディレクトリにコピーし、`npm ci`・`lint`・`typecheck`・`test`（162件、`--pool=threads` で実行）・`build` が通過した。
  - 未検証: `.dockerignore` の変更後のDockerビルド。
- [x] AI駆動開発とIssue・PRを活用した開発プロセスの紹介（[#89](https://github.com/yanoryuichi/shopify-test-data-jp/issues/89)）
  - [TestData JPのAI駆動開発](ai-driven-development.md)と構成図 `ai-driven-development/collaboration.svg` を追加し、READMEの「AI駆動開発と開発プロセス」からリンクした。内容はユーザーとChatGPTが検討し、ユーザーが承認した。人間・ChatGPT・Claude Codeの役割分担、GitHubを介した連携、開発プロセスと検証の分担、実例3件（#77・#43と#59・#20）、メリットと課題を記載している。
  - 2026年12月25日に、実例で参照するIssue・PR・コメント・コミット・CIの実行結果をGitHubの記録と照合し、記述との相違がないことを確認した。相対リンクと見出しへのリンクに切れはない。メールアドレス、ストアのドメイン、トークンの形式の文字列は、パターン検索で見つからなかった。
  - Mermaidの図は、公式パーサー（11.17.2）で構文エラーがないことを確認した。SVGは、XMLとして正しいことと、スタイルを展開した一時コピーの描画で文字が枠内に収まることを確認した。
  - 未検証: GitHub上での表示（Mermaidの描画、SVGの矢印とフォントを含む）。開発環境のWSL1でChromiumが起動しないため、ブラウザでの表示も確認していない。
- [x] GitHubリポジトリの一般公開（[#90](https://github.com/yanoryuichi/shopify-test-data-jp/issues/90)、[PR #109](https://github.com/yanoryuichi/shopify-test-data-jp/pull/109)）
  - 2026年12月25日に、ユーザーがリポジトリをPublicに変更した。公開したのはソースコードとIssue・PRなどの開発記録で、Shopify App Storeでのアプリの公開ではない。
  - 公開前に、READMEの個人情報の注意事項と公開状況の記述を修正した。`main` を `develop` と同じ `feefe2a` までfast-forwardで更新し、マージ済みのリモート作業ブランチ2本を削除した。履歴の書き換えは行っていない。
  - 公開後に、未ログインのブラウザでREADME、ソースコード、Issue・PR、MIT License、AI駆動開発の紹介を閲覧できることをChatGPTが確認した。
  - セキュリティ設定は、Dependency graph、Dependabot alerts、Secret scanning、Push protectionを有効にした。Dependabot security updatesによる自動PR作成は無効とした。Actionsの既定のトークン権限は読み取りで、ActionsによるPRの作成・承認は許可していない。フォークからのPRのワークフローは、初回のコントリビューターに承認を必須とする。
  - Secret scanningのアラートは、有効化直後の確認時点で0件だった。
  - Dependabotの未解決アラートは、確認時点で17件だった。ユーザーの合意により一般公開の阻害条件とせず、調査と対策は[#108](https://github.com/yanoryuichi/shopify-test-data-jp/issues/108)で扱う。
  - 未検証: Secret scanningによる全履歴のスキャンの完了、専用の秘密情報スキャナーによる全履歴の検査、Push protectionが実際にpushを阻止する動作、共同編集者の一覧。公開に伴う実機の再テストとデプロイは行っていない。

## Phase 6: Shopify App Store審査準備

無料・日本語対応・開発ストア限定の公開アプリを目指す。審査の申請時期は未定。新機能の追加は原則停止し、審査・公開に必要な修正と準備に限定する。

- [ ] Shopify App Storeの公開要件・配布方針の確認（[#91](https://github.com/yanoryuichi/shopify-test-data-jp/issues/91)）
- [ ] Shopify App Store審査要件への適合性調査（[#92](https://github.com/yanoryuichi/shopify-test-data-jp/issues/92)）
- [x] ストアドメイン手入力フォームの削除（[#111](https://github.com/yanoryuichi/shopify-test-data-jp/issues/111)）
  - `/` の入力フォームとaction、不要になったエラー文言とSDKの `login` のexportを削除し、Shopify管理画面から開く案内に変更した。`/auth/login` は500の代わりに `/` へ転送する。
  - 2026年12月25日に、`lint`・`typecheck`・`test`（166件、`--pool=threads` で実行）・`build`・`git diff --check` の通過を確認した。変更前後のビルドをダミーの認証情報で起動して応答を比較し、`/?shop=` から `/app` への転送、`/app` と `/auth/*`（`/auth/login` を除く）の認証前の応答、保存済みセッションでの `/app` の表示に、ステータスと転送先の違いがないことを確認した。
  - 未検証: 実ストアでのインストール・再インストールと管理画面からの起動、ブラウザでの案内ページの見た目。実ストアでの動作は #99 で確認する。
- [x] 依存パッケージの脆弱性調査と対策（[#108](https://github.com/yanoryuichi/shopify-test-data-jp/issues/108)）
  - React Router一式を7.18.8、`@shopify/shopify-app-react-router` を4.0.8（`@shopify/shopify-api` は15.2.0）、セッション保存用パッケージを6.0.8、`cross-spawn` を7.1.2、`typescript-eslint` を8系に更新した。未使用のGraphQL Codegenの依存関係・スクリプト・設定を削除した。
  - React Router 7.18.3以降はTLSを終端するプロキシの背後でactionが400になるため、`react-router.config.ts` で公開ホストを `allowedActionOrigins` に設定した。Dockerのビルドでは `SHOPIFY_APP_URL` を必須とした。
  - Dependabotのバージョン更新を設定した。運用は[開発ガイド](development.md#依存パッケージの更新)を参照する。
  - `npm audit` は44件（Critical 1、High 33、Moderate 10）から6件（すべてModerate）、`npm audit --omit=dev` は7件から2件になった。残りは `minimatch`（`@react-router/fs-routes` 経由。ビルド時に固定のパターンだけを処理）と、`drizzle-kit` が使う古い `esbuild`（影響する開発サーバー機能は未使用）に由来する。実際の影響がないため強制的な上書きはせず、上流の更新を待つ。
  - 2026年12月25日に、`lint`・`typecheck`・`test`（166件、`--pool=threads` で実行）・`build`・`git diff --check` の通過を確認した。ダミーの認証情報で本番サーバーと開発サーバーを起動し、プロキシ相当のリクエストで、公開ホストからのactionが認証処理まで届き（401）、外部のOriginからのactionが400で拒否されることを確認した。
  - ユーザーが `npm run dev:wsl` で起動し、Shopify管理画面から商品を生成・削除できることを確認した。
  - 未検証: Dockerイメージのビルド、Fly.ioでの動作、Dependabotによる実際のPR作成。
- [x] 必須コンプライアンスWebhookの実装（[#93](https://github.com/yanoryuichi/shopify-test-data-jp/issues/93)）
  - 3つのWebhookを両方のアプリ設定で購読し、開示要求の記録、顧客・ストア単位の消去、運営者用のCLIを追加した。設計は[アーキテクチャ](architecture.md#コンプライアンスwebhook)、対応手順は[開発ガイド](development.md#顧客データの開示要求への対応)に記載した。
  - アンインストール時は、トークンの状態にかかわらずセッションを削除し、再インストール後のセッションは残すようにした。
  - ユーザーが次の4点を決定した。複製元の注文ID・顧客IDをジョブに保存する。開示要求はID中心に記録し、完了後は要求IDと日時だけを残す。開示前に消去の通知が届いた場合は、必要なデータだけを期限付きで隔離する。Webhookの検証はローカルで行う。
  - 2026年12月25日に、`lint`・`typecheck`・`test`（188件、`--pool=threads` で実行）・`build`・両方の設定の `shopify app config validate`・`git diff --check` の通過を確認した。ビルドしたアプリを一時DBとダミーの秘密鍵で起動し、HTTPで不正な署名の拒否（401）、期限切れセッションでの処理、再送、CLIでの抽出と完了を確認した。
  - PRレビューを受けて、アンインストール時にも未対応の開示要求のデータを隔離し、`shop/redact` の消去期限をアンインストールから起算し、アンインストールの記録と通知の対応付けを見直した。Machine停止中の期限内の消去の保証と、ストア消去後に再送された開示要求の扱いは #94・#95 で扱う。
  - 未検証: Shopifyからの実際の配信、Dockerイメージ内でのCLIの実行、Fly.ioでの動作。#99で確認する。
- [x] 非開発ストアでのデータ閲覧の制限（[#112](https://github.com/yanoryuichi/shopify-test-data-jp/issues/112)）
  - 生成・削除と同じ開発ストア判定を、全画面のLoaderと、検索・配送方法・履歴詳細の読み取り処理に適用した。開発ストア以外には案内画面、判定不能時には再試行の案内を表示する。設計は[アーキテクチャ](architecture.md#通信と認証)に記載した。
  - 安全性を優先し、判定結果はキャッシュしない。検索のたびに起きていた画面のLoaderの再実行をなくし、照会の増加を抑えた。
  - 判定時の429・5xxなどのHTTPエラーは、SDKが投げる応答をそのまま返さず、判定不能として扱うようにした。書き込みとジョブの判定にも適用される。
  - 2026年12月25日に、`lint`・`typecheck`・`test`（235件、`--pool=threads` で実行）・`build`・`git diff --check` の通過を確認した。
  - PRレビューを受けて、画面を開いた後の検索・詳細・送信の応答で非開発ストアと判定された場合も、表示済みのデータを残さず案内画面に切り替えるようにした。判定不能の場合は入力中の画面を維持する。
  - 未検証: 実際の開発ストア・非開発ストアでの表示と動作、ブラウザでの案内画面の見た目と「再試行」の操作、表示中の画面からの切り替え、照会の実際のコスト。#99で確認する。
- [x] 保護対象顧客データの審査対策（[#94](https://github.com/yanoryuichi/shopify-test-data-jp/issues/94)）
  - Level 1・2の要件との対応表、フィールドとスコープの利用目的、保持期間、インシデント対応などの手順、Dev Dashboardの申請回答案を[保護対象顧客データの取り扱い](protected-customer-data.md)にまとめた。申請は行っていない。
  - 期限切れデータの自動消去、Webhookの重複防止、監査ログと確認用のCLI（`npm run audit-log`）を追加した。`shop/redact` が届かない場合も、アンインストールから28日で消去する。
  - 遅れて届いた開示・消去の要求で、再インストール後のデータを開示・消去したり、消去済みの顧客IDなどを再保存したりしないようにした。
  - 通常のログを点検し、アクセスログのクエリ文字列（セッショントークンを含み得る）、エラーの本文、ストア名を出力しないようにした。
  - 2026年12月25日に、`lint`・`typecheck`・`test`（271件、`--pool=threads` で実行）・`build`・`git diff --check` の通過を確認した。ビルドしたアプリを一時DBとダミーの秘密鍵で起動し、旧版のDBからの移行と期限切れの入力の消去、HTTPでの同じ配信の再送、2つのCLI、ログにトークン・メールアドレス・ストア名が出ないことを確認した。
  - PRレビューを受けて、次の3点を修正した。
    - アンインストールの記録が消去された後に古い開示・消去の要求が届いても、再インストール後のデータを対象にしない。発生から24時間を過ぎた要求では、後のアンインストールの記録より発生時刻を優先する。
    - アンインストールを1回ごとに記録し（マイグレーション `0022`）、後のアンインストールが先の消去期限を延ばさず、先の `shop/redact` が後の記録を消去しないようにした。
    - アプリのDBから顧客・注文のIDや入力内容を返す表示も監査ログに記録する。
  - 未検証: Machine停止中の期限管理、バックアップと復元（#95）、Shopifyからの実際の配信と実ストアでの監査ログ、DockerイメージとFly.ioでの動作、ブラウザでの消去後の画面（#99）、Dev Dashboardの実際の設問（#100）。
- [x] 本番運用環境の整備（[#95](https://github.com/yanoryuichi/shopify-test-data-jp/issues/95)）
  - 範囲を、設定ファイルのひな形と運用手順の整備に変更した。**公開用環境の構築・デプロイ・検証は公開申請前に延期し、行っていない。** 手順と申請前チェックリストは[公開用環境の構築と運用](production.md)に記載した。
  - 設定ファイルを環境ごとの名前（`shopify.app.local.toml`・`shopify.app.development.toml`・`fly.development.toml`）に変更し、公開用のアプリ設定・Fly.ioの構成・デプロイワークフローのひな形を追加した。環境の指定を忘れたコマンドが既定の設定で動くことを減らすため、`shopify.app.toml` と `fly.toml` は置かない。
  - 期限切れデータの消去の成功・失敗をログに出力するようにした。失敗時は1分後に再試行し、成功するまでジョブを処理しない。
  - 受信できなかった `app/uninstalled`・`shop/redact` の消去を再実行するCLI（`npm run replay-erasure`）を追加した。
  - PRレビューを受けて、消去の再実行時に期限切れのデータも消去し、復元時に運営者による開示の完了と消去もやり直す手順を加え、設定の明示を必須の運用ルールとした。DBの外に残す運営者の記録は、ストアを特定できる項目をアンインストールから30日以内に消去する。
  - ブラウザに配信するJavaScriptに含まれるパッケージ（7件、すべてMIT License）の著作権表示とライセンスを、`/third-party-licenses.txt` で配信するようにした。
  - 2026年12月25日に、`lint`・`typecheck`・`test`（273件、`--pool=threads` で実行）・`build`・`git diff --check`、3環境のアプリ設定とFly.ioの構成の検証（公開用は仮の値を入れた複製で実施）を確認した。一時DBで、新規構築、バックアップ、復元、期限切れの消去、消去の再実行を確認した。Dockerイメージをローカルでビルドし、起動、ヘルスチェック、運営者用CLIを確認した。
  - 現行のFly.io環境は読み取りだけで確認した。Volumeは暗号化され、定期スナップショットは無効で、スナップショットはない。Machineは1台で、自動停止していた。環境への変更は行っていない。
  - 未検証: Fly.ioのスナップショットの取得・復元・削除の時刻、Fly.ioの送信元のASNと国の判定、名前を変えた設定での `npm run dev` とデプロイ、アカウントの二要素認証。
  - 未解決: 消去の期限の余裕は約23時間で、Fly.ioがVolumeを別のホストへ移した場合は30日を超え得る。[対策](production.md#消去の期限とバックアップ)を申請前に決める。
- [x] プライバシーポリシー・利用規約・サポート窓口の整備（[#96](https://github.com/yanoryuichi/shopify-test-data-jp/issues/96)）
  - アプリの紹介、プライバシーポリシー、利用規約、サポート情報の4ページを `website/` に作成し、GitHub Pagesへの手動の公開用ワークフローを追加した。構成、公開手順、申請前に残る事項は[公開ウェブサイト](website.md)に記載した。
  - サポート用メールアドレスは仮のもので、問い合わせは受け付けていない。
  - Fly.ioが接続元のIPアドレスを含むトレースを米国で最長60日保持することを公式資料で確認し、プライバシーポリシーと[公開用環境の資料](production.md#ログ)に加えた。
  - 2026年12月26日に、ローカルで `/shopify-test-data-jp/` の下に配信し、全ページの表示、ページ間のリンク、相対パスを確認した。Microsoft Edgeのヘッドレスモードで、幅1280・375・320pxのいずれでも横方向のはみ出しがないことを確認した。
  - PRレビューを受けて、DBの外に残す運営者の記録（予定）をプライバシーポリシーに加え、既存顧客の登録条件を#79の仕様に揃え、同意の取得・維持の方法の確認を申請前の事項に加えた。
  - 2026年12月26日に、ユーザーの承認を得て `main` を `5e568db` に進め、GitHub Pagesを設定して[公開した](https://yanoryuichi.github.io/shopify-test-data-jp/)（[実行結果](https://github.com/yanoryuichi/shopify-test-data-jp/actions/runs/51941620898)）。ログインなしで、4ページとCSSが `main` の内容と一致すること、HTTPSへの転送、ページ間と外部のリンク、`website/` の外の資料が配信されていないことを確認した。
  - Pagesを有効にすると `develop` からの公開も自動で許可されたため、公開の前に外し、`main` だけを許可した。
  - 未検証: 公開後のURLのブラウザでの見た目（同じ内容をローカルでは確認済み）。申請前に残る事項は[公開ウェブサイト](website.md#申請前に残る事項)を参照する。
- [x] アプリアイコン・ロゴの作成（[#97](https://github.com/yanoryuichi/shopify-test-data-jp/issues/97)）
  - 承認されたSVGを `assets/brand/logo.svg` に原本として保存し、Shopify登録用アイコン `assets/brand/app-store-icon.png` と、アプリ・公開ウェブサイトのファビコンを生成した。公開ウェブサイトのヘッダーとREADMEにロゴを掲載した。保存先と生成方法は[開発ガイド](development.md#ロゴとアイコン)に記載した。依存パッケージは追加していない。
  - 2026年12月26日に公式資料で規格と商標の要件を確認した。原本のままではシンボルの高さが上限の900pxを超えるため、登録用だけ全体を0.92倍に縮小して中央に移動した（シンボルは696×861px）。
  - Microsoft Edgeのヘッドレスモードで16・32・64・128pxの表示を確認した。32px以上では円柱ときらめきを識別できる。16pxでは円柱の線と小さいきらめきが細かくつぶれるが、全体の形は分かる。
  - `lint`・`typecheck`・`test`（276件、`--pool=threads` で実行）・`build`・`git diff --check` を確認した。ビルドしたアプリを仮の設定と一時DBで起動し、公開ページのファビコンの指定と配信を確認した。公開ウェブサイトは `/shopify-test-data-jp/` の下で配信し、4ページのロゴの表示と、幅375・320pxで横方向のはみ出しがないことを確認した。
  - 未検証: Shopifyの登録画面と管理画面での表示（管理画面のナビゲーションではShopifyがSVGに変換する）、ブラウザのタブでのファビコンの見た目、GitHub上のREADMEの表示、GitHub Pagesへの公開後の表示。
- [x] App Store掲載情報・スクリーンショットの作成（[#98](https://github.com/yanoryuichi/shopify-test-data-jp/issues/98)）
  - 掲載文、選択する項目、画像の用途と代替テキストを[App Store掲載情報](app-store-listing.md)にまとめ、スクリーンショット6枚を `assets/screenshots/` に保存した。撮影方法と安全上の注意は[開発ガイド](development.md#スクリーンショットの撮影)に記載した。依存パッケージは追加していない。
  - 2026年12月27日に公式の掲載要件を確認し、文字数の上限が分かる欄は機械的に数えて上限内であることを確認した。
  - 2026年12月27日に、ユーザーの承認を得て `develop`（`2df13ec`）をFly.ioの検証環境にデプロイした（[実行結果](https://github.com/yanoryuichi/shopify-test-data-jp/actions/runs/52034240344)）。ヘルスチェック、#97のファビコンの配信、開発ストアの管理画面でFly.io版が表示されることを確認した。
  - 撮影のため、ユーザーの承認を得て、開発ストアに架空の顧客5件・商品3件・テスト注文1件をアプリで生成した。全件が成功した。#99の総合テストとは別の確認である。
  - 画像の寸法、表示の欠け、個人情報・ストア名の写り込みを目視で確認した。
  - 未検証: 登録画面での入力（サブタイトルの文字数の上限、料金・カテゴリの選択肢）、掲載用のフィーチャー画像・動画の要否、審査での可否。残る事項は[App Store掲載情報](app-store-listing.md#申請前に残る事項)を参照する。
- [x] 顧客の削除に伴う生成履歴の表示と監査ログの修正（[#126](https://github.com/yanoryuichi/shopify-test-data-jp/issues/126)）
  - 顧客を削除すると、直後に届く `customers/redact` により顧客と関連する注文の記録が消去され、実行が生成履歴から消える。これを仕様とし、確認ダイアログと完了時の文言、関連資料を実際の動作に合わせた。
  - 詳細ダイアログから削除した実行の記録が消去された場合に、エラーではなく完了と表示するようにした。最後の実行が消えて履歴が空になった場合も、一覧と詳細ダイアログのどちらから削除しても完了のメッセージを表示する。
  - 通知が削除処理の途中に届くと、成功した削除が監査ログに失敗と記録される不具合を修正した。通知が途中に届く場合、完了後に届く場合、一部の顧客だけが消去される場合をテストに追加した。
  - 監査ログの削除の結果は、以前に削除済みの対象を含めず、今回の削除の対象だけで判定するようにした。
  - `lint`・`typecheck`・`test`（281件、`--pool=threads` で実行）・`build`・`git diff --check` を確認した。
  - 2026年12月27日に、開発ストアで、顧客の削除に伴う記録の消去と監査ログを確認した。最後の実行を削除したときの表示は、開発ストアでは未確認（#99）。掲載画像 `06-history.png` の撮り直しの要否は[App Store掲載情報](app-store-listing.md#申請前に残る事項)に記録した。
- [x] テスト注文が残っている顧客の削除の防止（[#128](https://github.com/yanoryuichi/shopify-test-data-jp/issues/128)）
  - #99の総合テストで、テスト注文が残る顧客の削除をShopifyが受け付け、続く `customers/redact` で注文の記録も消えて、注文をアプリから削除できなくなることを確認した。
  - 顧客の削除の直前に、アプリの記録に残っている可能性のある注文がないかを確認し、あれば削除を送らないようにした。判定は[アーキテクチャ](architecture.md#削除)に記載した。
  - 削除できなかった顧客がある場合に、先に注文を削除する案内を画面に表示するようにした。
  - 注文の状態ごとの判定、他ストア・他の顧客の注文、注文の一部だけが削除できた一括削除とその後の再実行をテストに追加した。`lint`・`typecheck`・`test`（293件、`--pool=threads` で実行）・`build`・`git diff --check` を確認した。
  - 2026年12月27日に、開発ストアで、注文が残る顧客2人が削除されず、案内が表示されることを確認した。
  - 未検証: Shopifyが削除を受け付けた理由。
- [x] 顧客データの開示要求の受信の修正（[#130](https://github.com/yanoryuichi/shopify-test-data-jp/issues/130)）
  - #99の総合テストで、Shopifyの管理画面から送った開示要求が届いたが、本文の検証で400になり、記録されないことを確認した。
  - 要求IDに、数字以外を含む文字列も受け付けるようにした。要求IDの形式が原因という見立ては本文のサイズからの推定で、**再確認の結果、誤りだった**。
  - 検証に失敗した項目の位置・検証の種類・型だけをログに出し、値を出さないようにした。ストアの不一致は別のメッセージにした。
  - 要求IDの受け付けと拒否、再送、文字列の要求IDでのCLIの `list`・`show`・`complete`、ログに値が残らないことをテストに追加した。`lint`・`typecheck`・`test`（297件、`--pool=threads` で実行）・`build`・`git diff --check` を確認した。
  - 修正後の再確認（2026年12月27日、Fly.ioと開発ストア）でも400になり、ログから、本文に `data_request` の項目がないことが原因と分かった。Issueを開き直した。
  - `data_request` がない場合は、配信IDを要求IDの代わりに使うようにした。顧客も注文も特定できない要求は400で拒否する。受信時に、既知の項目の有無と型、資料にない項目の数をログに出すようにした。仕様は[アーキテクチャ](architecture.md#コンプライアンスwebhook)に記載した。
  - 代替IDでの記録・再送・CLIの `list`・`show`・`complete`、使えない配信ID、対象を特定できない要求、ログの内容をテストに追加した。`lint`・`typecheck`・`test`（301件、`--pool=threads` で実行）・`build`・`git diff --check` を確認した。
  - 2026年12月27日に、`cba2fa2` を反映した検証環境と開発ストアで、実際の開示要求が200で処理され、CLIの `list`・`show`・`complete` で完了できることを確認した。顧客と注文の項目は資料どおりに届き、`show` の内容は対象の顧客・注文と一致した。
  - 未検証: 実際の再送で二重に記録しないこと（自動テストだけで確認）。
- [x] アンインストール後にセッションが残る不具合の修正（[#133](https://github.com/yanoryuichi/shopify-test-data-jp/issues/133)）
  - #99の総合テストで、画面を開いたままアンインストールすると、アクセストークンが空のセッションが残ることを確認した。SDKが401の後に保存し直すためだった。
  - 拒否されたセッションを保存せずに削除し、アンインストール・`shop/redact`・28日後の消去でも削除するようにした。再インストールの判定からも除いた。仕様と対応していない場合は[アーキテクチャ](architecture.md#アンインストール時の処理)に記載した。
  - アンインストールの直前に取得・更新したトークンが後から保存される場合も残らないように、認証処理の開始時刻とアンインストールの時刻を比べるようにした。
  - 通知と401の両方の順序、通知とトークンの保存の両方の順序、保存の途中での通知の処理、その後の `shop/redact`、再インストール後のセッションの維持、401の後の再認証、既存の無効なセッションの削除を、SDKの実際の処理を通してテストに追加した。`lint`・`typecheck`・`test`（318件、`--pool=threads` で実行）・`build`・`git diff --check` を確認した。
  - 2026年12月27日に、`9e734c3` を反映した検証環境と開発ストアで、注文の生成中に画面を開いたままアンインストールし、セッションが残らないことと、再インストール後の認証・履歴が正常なことを確認した。
  - 未検証: 通知の後に401になる順序と、トークンの保存の競合（自動テストだけで確認）。`shop/redact` の実際の配信（#99）。
- [x] マーケット主導の配送への対応（[#134](https://github.com/yanoryuichi/shopify-test-data-jp/issues/134)、[PR #136](https://github.com/yanoryuichi/shopify-test-data-jp/pull/136)）
  - `shop.features.marketDrivenShipping` で新旧の方式を判定し、新方式のストアではマーケットの設定から日本向けの固定料金を読むようにした。判定できない場合は取得エラーとする。仕様と対象外は[設計](architecture.md)の「配送方法」を参照する。
  - マーケットの照会だけAdmin GraphQL `2026-10` を使い、ほかは `2026-07` のままとした。スコープに `read_markets` を追加した。
  - 2026年12月27日に、開発ストアへの読み取り専用の照会で、新方式のストアであること、`read_markets` がないとマーケットの照会が拒否されることを確認した。
  - `test`（319件、`--pool=threads` で実行）・`lint`・`typecheck`・`build` が通過した。照会はそれぞれのバージョンのスキーマで検証した。マイグレーションと依存関係は追加していない。
  - 同日、検証環境に反映し（Fly.io v18、アプリ設定 `testdata-jp-6`）、ユーザーが開発ストアで権限の承認と、マーケットの設定と選択肢の一致を確認した。読み取り専用の照会で、マーケットの応答と料金のID（`DeliveryFlatRateGroup`）が想定どおりであることを確認した。
  - 注文 #1113 を「標準配送」590円で生成し、注文の送料の名前と料金が一致すること、`test: true` であることを確認した。
  - PR #136 のレビューにより、適用するマーケットや継承元が1つに決まらない場合は、最初の1つを使わず取得エラーにするよう修正した。マージ後のコードを検証環境に反映し（Fly.io v19）、ユーザーが開発ストアで「標準配送」590円が選択肢に表示されることを確認した。
  - Shopifyへの互換性の申告は、公開用のアプリの作成後にそのClient IDで行う（[申請前チェックリスト](production.md#申請前チェックリスト)）。開発用のアプリでの申告は任意とする。
  - 未検証: 親マーケットからの継承、適用するマーケットが1つに決まらない場合の取得エラー、配送が無効なマーケット、従来の方式のストア（いずれも自動テストだけで確認）。`read_shipping` がない場合の新方式の動作と、照会コストの数値は確認していない。
- [x] リポジトリ閲覧者向けドキュメントの整備（[#142](https://github.com/yanoryuichi/shopify-test-data-jp/issues/142)、[PR #143](https://github.com/yanoryuichi/shopify-test-data-jp/pull/143)）
  - READMEの冒頭に概要図（`assets/tour/overview.svg`）を掲載し、主な機能の節に顧客生成・注文生成・履歴削除の簡略図を追加した。操作説明はデモGIFではなく静止図で行う。主要な機能の実画面を紹介する[画面ツアー](tour.md)も追加した。READMEは、概要、機能、技術、注意、資料の順に組み直した。
  - 実画面の画像は #100 の操作動画の撮影時の画像を再利用し、説明用の図はその画面・UI設計を参考に作成した。データは架空で、対象ストアの欄は撮影時に非表示にしている。依存パッケージは追加していない。
  - #100 からリポジトリ閲覧者向けの紹介資料の残作業を分離した。#99 の完了を待たずに #142 を進め、#99 の最終検証で関連する機能・UI・制限に変更があれば、README・画面ツアー・概要図・操作図を確認し、必要な素材だけ修正・再撮影する。#100 では審査資料と検証結果の整合を最終確認する。
- [ ] 公開前の総合テスト（[#99](https://github.com/yanoryuichi/shopify-test-data-jp/issues/99)）
  - 途中の結果を[総合テスト報告書](test-report.md)に記録した。基本機能、ジョブ、1回目のアンインストールと再インストール、開示要求などを開発ストアで確認し、見つかった不具合（#128・#130・#133・#134）を修正した。
  - 2027年1月2日に、#100の撮影後の後片付けと、2回目のアンインストール（19:43、日本時間）を終えた。
  - 残り: `shop/redact` の実配信と消去の確認、再インストール、履歴のない状態での表示、最後の実行の削除、後片付け。1月4日 19:43（日本時間）までは再インストールしない。
- [ ] 審査担当者向け資料・操作動画の作成と申請前チェック（[#100](https://github.com/yanoryuichi/shopify-test-data-jp/issues/100)）
  - 2026年12月27日に、検証環境（コミット `086fb28`）と開発ストアで操作動画を撮影し、英語字幕を付けた。3分、1600×900、音声なし。動画はリポジトリに含めない。撮影で作成した顧客3人と注文3件は、動画の中で削除した。
  - 掲載画像の `04` と `06` を撮り直した。審査担当者向けの[英語の手順書](review-guide.md)と、[審査申請前の確認事項](submission-checklist.md)を作成し、READMEに画面の紹介と図を追加した。
  - 新規申請の件数制限（公開済みのアプリごとに、有料プランのストアで10件以上のインストールが必要）を確認した。開発ストア専用のアプリを公開すると、次の新規アプリを申請できなくなる可能性が高い。
  - 2027年1月1日に、検証環境（コミット `4408e11`）で、手順書の任意の確認手順を手順書のとおりに実行しながら撮影し、動画の最後に追加した。注文日時・顧客の指定・追加の詳細・注文メモと、引き継ぎ項目の選択を示す。動画は約4分40秒になった。
  - 残り: インストールの場面の撮影（#99の再インストール時）、#99の最終結果との照合。Dev Dashboardでの入力と自動チェックは、公開用のアプリの作成後に行う。

### 未検証・保留事項

各機能の記録にある未検証事項のうち、Shopify App Storeでの公開までに扱うものを次にまとめる。個別の条件は各項目の記録を参照する。

| 事項 | 扱い |
|---|---|
| MVP後に追加した機能のFly.ioでの動作 | #99 |
| 未完了のジョブがある状態でのアンインストール、再インストール後の表示、Webhookの再送 | #99 |
| 非開発ストアと判定不能時の案内画面、開発ストアでの閲覧・検索・ポーリング（#112） | #99 |
| コンプライアンスWebhookの実際の配信、DockerイメージとFly.ioでの開示用CLIの実行 | #99 |
| 公開用環境の構築、常時稼働での期限切れデータの消去、バックアップ内のデータの消去と復元、消去の期限の余裕への対策 | 公開申請前。[チェックリスト](production.md#申請前チェックリスト)に沿って行い、#100 で最終確認する |
| 入力の消去後の画面、実ストアでの監査ログ（#94） | #99 |
| 顧客選択ダイアログ（#80）で指定した顧客での注文の複製と、自動選択の回帰 | #99 |
| Shopify Flow・外部アプリ・メール配信・分析レポートへの影響 | #99。外部連携の設定はストアごとに異なるため、影響がないことは保証しない |
| 名前を変えた設定での `npm run dev`・Fly.ioへのデプロイ・アプリ設定のリリース（#95） | 次回の実行時に確認する |
| Fly.ioのスナップショットからの復元、送信元のASNと国の判定 | 公開申請前。同上 |
| WSL1以外のOSでの起動、作者と異なるShopifyアカウント・組織での構築 | 保留。[環境構築ガイド](setup.md)に未検証と記載 |
| 大量の履歴・顧客がある場合の応答時間、JPY以外の通貨、特殊な型のメタフィールド | 保留。必要に応じて #99 の対象に含める |

## 将来候補（優先順位未確定）

- ストアオーナーによる通常ストアのオプトイン。開発ストアのみを許可する設定を初期値とし、生成・削除の共通ガードにストア単位の許可確認を追加する。提供前の検証条件は[要件定義](requirements.md#利用を許可するストア)を参照する。
- 商品の一括生成・バリエーション・コレクション生成（#44の1件ずつの商品生成を除く）
- 注文日・金額・リピーター率・季節性の分布設定、乱数シード
- 複数言語、PostgreSQL移行、Worker分離、課金

## 作業ブランチ

新規の作業ブランチは `<ラベル名>/<Issue番号>-<作業内容>` とする。Issue Typeに対応するLabel、作成元とPRのマージ先は [開発ガイド](development.md#git運用) を参照。初期構築のブランチ名は履歴として記録する。

| ブランチ | 内容 |
|---|---|
| `docs/project-guidelines` | 初期ドキュメント（履歴） |
| `chore/dev-setup` | テンプレートのチェック、WSL1向け起動スクリプト、開発方針の反映（履歴） |
| `docs/3-issue-workflow` | GitHub Issues運用の文書化（#3） |
| `docs/20-issue-types-fields` | Issue Types・Issue Fieldsの運用文書化（#20） |

今後の作業ブランチには各Phaseに記載したIssueの番号と対応するLabelを使い、依存関係やレビュー単位に応じて作業粒度を調整する。進捗は実際のテスト結果に基づいて更新する。
