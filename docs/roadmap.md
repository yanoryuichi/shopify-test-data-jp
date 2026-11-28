# 開発ロードマップ

2026年11月の初期構築終了時点。完了は実際に確認された事項に限定する。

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

- [x] README、AGENTS.md、設計資料の初版をレビューし、`develop` に反映
- [x] `origin/develop` を追跡するローカルの `develop` と、作業ブランチ `chore/dev-setup` を作成
- [x] 変更前のgit statusとlint、typecheck、buildの結果を確認
- [x] WSL1用 `dev:wsl` スクリプトを作業ブランチに追加
- [ ] DrizzleとShopify公式セッションストレージの互換性調査
- [ ] DBドライバーの決定、PrismaからDrizzleへの移行
- [ ] 起動・認証・Webhook・サンプル商品生成の回帰確認
- [ ] Valibot、Faker.js、Vitestの導入とテスト基盤整備
- [ ] .gitignoreのSQLite関連ファイル追加、Docker起動設定の整合性確認
- [ ] npmパッケージ名・pnpm用設定・不要なテンプレート資料の整理（必要性確認後）

変更前のテンプレート（`d770081`）では、Node.js 26.9.0 / npm 11.19.1で `npm run lint`、`npm run typecheck`、`npm run build` がすべて成功した。ビルド時にReact Router v8への移行に関する警告が出力された。

## Phase 3: アプリ基盤とMVP

- [ ] サンプル機能と不要なデモ権限・イベント・メタオブジェクト設定の整理
- [ ] 日本語UI、生成条件入力、プレビュー、ストア安全性の判定
- [ ] 顧客データ生成とテスト（架空情報・一意性・通知防止）
- [ ] 既存商品の選択、生成済み顧客に関連付けたテスト注文生成
- [ ] APIの制限・副作用・削除条件の実機確認
- [ ] ジョブ管理、進捗、部分失敗、再起動時の回復処理
- [ ] 生成履歴とアプリ自身が生成したデータの削除
- [ ] ストア分離・安全性・異常系の確認

少量のデータで顧客・注文生成の成立性を先に検証する。長時間の生成を有効化する前にジョブ管理を実装する。初期MVPの件数上限・詳細UIは未確定。

## Phase 4: MVPデプロイ

- [ ] Fly.ioの最新料金とリージョン・サイズ確認
- [ ] Dockerfile、fly.toml、Fly Volume、シークレット管理
- [ ] DBマイグレーション・バックアップ・復元手順
- [ ] 単一MachineでWebとジョブ処理を起動し、自動停止設定を確認
- [ ] Shopify側のデプロイ用URL・Webhook設定を開発用設定と区別
- [ ] GitHub ActionsのCI（lint/typecheck/test/build）とデプロイ手順
- [ ] デプロイ先での動作確認

## Phase 5: 将来候補（優先順位未確定）

商品・コレクション生成、注文日・金額・リピーター率・季節性の分布設定、生成プリセット、乱数シード、複数言語、PostgreSQL移行、Worker分離、App Store公開・課金を検討する。一般公開に際しては、Shopifyの審査・保護対象顧客データ・プライバシーポリシー等の要件を確認する。

## 作業ブランチ

ブランチの作成元とPRのマージ先は [開発ガイド](development.md#git運用) を参照。

| ブランチ | 内容 |
|---|---|
| docs/project-guidelines | 初期ドキュメント |
| chore/dev-setup | テンプレートのチェック、WSL1向け起動スクリプト、開発方針の反映 |
| feature/drizzle | ORM移行 |
| feature/development-setup | 開発ライブラリ・起動設定・テスト |
| feature/app-base | デモ整理・日本語UI・安全性 |
| feature/customer-generator | 顧客生成 |
| feature/order-generator | 注文生成 |
| feature/generation-history | ジョブ管理・履歴・削除（必要に応じて分割） |
| feature/fly-deployment | デプロイ設定 |

ブランチ名・作業粒度は案。実装時に依存関係やレビュー単位に応じて調整する。進捗は実際のテスト結果に基づいて更新する。
