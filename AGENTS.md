# TestData JP — AIエージェント向け開発指示

## Shopify app development

This app is scaffolded from a Shopify app template. See the README for framework-specific details.

Use the [Shopify AI Toolkit](https://shopify.dev/docs/apps/build/ai-toolkit) for all Shopify API and platform work. If missing, install it in the agent host per that page (or `npx skills add Shopify/shopify-ai-toolkit --list` for skill-compatible hosts) — do not add tooling to this repo.

## プロジェクトの目的

日本向けのテストデータを生成し、個人情報保護と開発効率の両立を支援する。特定の事故や他社の手法を批判する表現は使用しない。

## 作業前に参照する資料

- 機能・仕様: [docs/requirements.md](docs/requirements.md)
- 技術選定・設計: [docs/architecture.md](docs/architecture.md)
- 画面構成・UI: [docs/ui-design.md](docs/ui-design.md)
- 保護対象顧客データ・保持期間・監査ログ: [docs/protected-customer-data.md](docs/protected-customer-data.md)
- 公開用環境の構築・運用: [docs/production.md](docs/production.md)
- 公開ウェブサイト（プライバシーポリシー等）: [docs/website.md](docs/website.md)
- App Store掲載情報・スクリーンショット: [docs/app-store-listing.md](docs/app-store-listing.md)
- 審査申請前の確認事項: [docs/submission-checklist.md](docs/submission-checklist.md)、審査担当者向けの手順書: [docs/review-guide.md](docs/review-guide.md)
- 第三者向けの環境構築: [docs/setup.md](docs/setup.md)
- 閲覧者向けの画面紹介: [docs/tour.md](docs/tour.md)（画像は `assets/tour/`）
- 開発・Git運用: [docs/development.md](docs/development.md)
- 実装順序・進捗: [docs/roadmap.md](docs/roadmap.md)

明示的なユーザー指示を優先し、資料間の矛盾や未確定事項があれば勝手に確定しない。実装に必要な仮定は説明し、資料を更新する。

## 技術・実装ルール

- TypeScript、React Router Framework Mode、Polaris Web Componentsを使用する。独立したREST API、Express/Fastify、Next.jsは当面導入しない。
- Loader/Actionを薄く保ち、ビジネスロジック、Shopify APIアクセス、データ生成、DBアクセスを分離する。
- Shopify公式SDKで認証し、ストアの識別は認証済みセッションから行う。クライアント入力だけで対象ストアを決定しない。
- DBはDrizzle ORMとSQLite（better-sqlite3）、入力検証はValibot、データ生成はFaker.js、テストはVitestを使用する。スキーマの変更時はDrizzle Kitでマイグレーションを生成する。
- 日本語UIを基本とし、識別子は英語を使用する。既存スタイルに従い、不必要な依存関係・抽象化を増やさない。
- Shopify APIのバージョン、権限、入力型、制限は公式資料で確認する。サンプルコードや推測だけで実装しない。

## 安全性

- 本番の顧客情報を生成元に使用しない。架空の情報を生成し、実在する連絡先への通知を避ける。
- 開発ストアでのみ生成・削除を行うことを初期方針とし、サーバー側で対象を確認する。判定ができない場合は実行しない。
- 生成データのIDと所属ストアを記録し、アプリが作成した対象だけを削除する。既存データを巻き込まない。
- トークン、秘密鍵、個人情報、DBファイルをコミット・ログ出力しない。Webhookの認証を省略しない。
- PCの設定変更、ツールのインストール・更新・削除、管理者権限の操作、再起動は実行直前に対象・影響・範囲を説明し、明示的承認を得る。上記Toolkitの導入指示もこの承認ルールに従う。
- GitHubへのpush、外部環境へのデプロイ、ストアのデータ変更などは依頼された範囲でのみ行う。

## 作業の進め方

作業ブランチは `develop` から作成する。ブランチの命名とPRのマージ先は [開発ガイド](docs/development.md#git運用) に従う。

変更前に現状と差分を確認し、小さな単位で実装・テストする。既存変更を無断で破棄しない。テスト結果、未検証事項、追加した依存関係、変更したファイルを報告する。コミットやpushは明示的な指示に従う。作業完了に伴い関連資料とロードマップを更新する。

## GitHub Issuesによるタスク管理

- 本節と開発ガイドでは、作業の担い手を次のように呼ぶ。
  - ユーザー: 人間の開発者
  - コーディングエージェント: ローカルで起動するCodex CLI、Claude CodeなどのCLIツール
  - AIチャットサービス: ChatGPT、Claudeなどのデスクトップアプリやブラウザ版
- 個別の開発タスクはGitHub Issuesで管理する。コーディングエージェントはGitHub CLI（`gh`）を使い、対応するIssueの本文と関連コメントを確認してから実装・テストに着手する。
- Issueと既存の設計資料に矛盾がある場合は、独自に判断せずユーザーに確認する。
- 正式なタスク分類はIssue Typeとする。AIチャットサービスのGitHub連携（ChatGPTのGitHubプラグインなど）との互換性とPRの分類のため、対応するLabelも使う。組み合わせは Feature / `feature`、Fix / `fix`、Docs / `docs`、Chore / `chore`、Refactor / `refactor`、Research / `research` とする。作業ブランチは `<ラベル名>/<Issue番号>-<作業内容>` とする。調査のみの場合は、ブランチを作らず、Issueへのコメントで調査結果を報告し、ユーザーの確認を得て完了できる。
- AIチャットサービスはIssue作成時にLabelを設定する。コーディングエージェントはTypeとLabelを確認し、片方が未設定なら承認範囲内で補完する。両方が設定済みで不一致ならユーザーに確認する。GitHub連携がTypeに対応した後もこの同期方針を維持する。
- 着手順序はNumber型のOrderを正本とする。原則10刻みとし、途中追加は中間値を使う。着手可否は依存関係とStatusを確認する。PriorityとEffortは任意とし、Start dateとTarget dateは当面使用しない。
- 進捗はIssue Statusesで管理し、Repository Boardsで可視化する。着手可能になったら `Todo`、着手したら `In progress`、レビュー・マージ待ちは `In review`、完了は `Done` とする。未着手・仕様検討・保留は `Backlog` とし、保留理由をIssueにコメントする。`Not planned` と `Duplicate` を含む用途と操作方法は開発ガイドを参照する。
- コーディングエージェントは、`Backlog` のIssueの確認を求められたら着手可否を調べ、可能なら `Todo` への変更を提案する。`Backlog` / `Todo` のIssueの開始を依頼されたら、`In progress` にすると通知してから変更する。詳細は [開発ガイド](docs/development.md#issue-statusesの運用) を参照する。
- AIチャットサービスは仕様検討・Issue作成を担当する。コーディングエージェントは承認済みの管理項目の補完、実装・テスト、承認を得たコミット・pushを担当する。GitHub連携がType・Fields・Statusの直接指定に対応するまでは、コーディングエージェントの `gh api` またはGitHubのウェブ画面で操作する。
- コーディングエージェントは、Issueの全タスクと検証が完了したらコミット・pushの承認を求める。push完了後に「Issue #XX は完了しました。PR作成可能です。」と伝え、残項目があれば代わりにそれを伝える。通知はIssueの完了（`Done`）ではなく、コミット・push・PR作成・クローズを自動実行しない。
- PRはユーザー、コーディングエージェント、AIチャットサービスのいずれが作成してもよい。PRの作成者は承認を得て `develop` 向けのPRを作成し、対応するLabel、`Closes #番号`、変更内容、テスト結果を記載する。レビューは原則AIチャットサービスが行う。PR作成前のAIチャットサービスによる差分レビューやローカルのdiffの貼り付けは原則不要。指摘はPRに記録する。
- コーディングエージェントは `gh` でPRのレビュー本文、インラインレビューコメント、通常コメントを確認し、同じブランチで修正・テストし、承認を得て追加コミット・pushする。AIチャットサービスは同じPRの最新headを再レビューする。ユーザーは必要に応じてPRをレビューし、最終的なSquash mergeを判断する。PR作成時とマージ後はIssueのStatusの自動遷移を確認する。詳細は [開発ガイド](docs/development.md#pr中心の開発フロー) を参照する。
- Issueの作成・編集・コメント投稿・Status変更・クローズ、コミット、push、PR作成、マージはユーザーの指示に従って行う。
