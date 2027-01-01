# 審査申請前の確認事項

Shopify App Storeへ申請するかどうかを判断するための一覧（#100）。申請はしておらず、時期は未定である。詳細は各資料を正本とし、ここには状況と参照先だけを記載する。

公式資料は2026年12月28日に確認した。申請前に再確認する。

## 申請の可否を先に確認すること

- [ ] 開発ストア専用のアプリを掲載できるか、Shopifyに確認する。公式資料では確定できていない（[#91](https://github.com/yanoryuichi/shopify-test-data-jp/issues/91)）
- [ ] 新規申請の件数制限を理解したうえで、このアプリを申請するか決める
  - 審査中にできる新規アプリは、組織ごとに1つまでである。審査の一時停止期間（cooldown）中のアプリは数えない。
  - 公開済みのアプリがある組織が次の新規アプリを申請するには、公開済みのアプリごとに、有料のShopifyプランを利用中のアクティブなストアでのインストールが10件以上必要になる。アプリの有料契約の件数ではない。**開発ストアと無料体験中のストアは数えない。** 公開済みのアプリがない組織には、この条件は適用されない。
  - 公開済みのアプリの更新と、審査中のアプリの指摘対応後の再提出は、どちらの制限も受けない。
  - このアプリは開発ストア専用のため、公開するとこの条件を満たせず、同じ組織から別の新規アプリを申請できなくなる可能性が高い。例外の有無は公式資料で確認できておらず、Shopifyへの確認が必要である。
  - 出典: [New app submission limits](https://shopify.dev/docs/apps/launch/app-store-review/submit-app-for-review#new-app-submission-limits)

## 提出素材

| 素材 | 状況 | 参照先 |
|---|---|---|
| 掲載文 | 案あり | [App Store掲載情報](app-store-listing.md) |
| スクリーンショット（6枚） | 用意済み | [App Store掲載情報](app-store-listing.md#スクリーンショット) |
| アプリアイコン（1200×1200px） | 用意済み | `assets/brand/app-store-icon.png` |
| 審査担当者向けの手順書（英語） | 用意済み | [review-guide.md](review-guide.md) |
| 操作動画（英語字幕） | 主要機能は撮影済み。**インストールの場面は未撮影** | 動画はリポジトリに含めない。置き場所は申請時に決める |
| テスト用の認証情報 | 不要と想定。アプリ独自のログインはなく、開発ストアの管理画面から開く | [review-guide.md](review-guide.md#before-you-start) |
| プライバシーポリシー・利用規約・サポート | ページはあるが、内容と連絡先は仮 | [公開ウェブサイト](website.md#申請前に残る事項) |
| 保護対象顧客データの申請 | 回答案あり。公開用環境の確認が前提。審査中は申請できないため、先に行う | [保護対象顧客データの取り扱い](protected-customer-data.md#データ保護の設問) |

操作動画には、導入（onboarding）と掲載する機能を手順に沿って示すことが求められている（[要件4.5.3](https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements)）。掲載文にある機能のうち、注文日時・注文メモ・顧客の指定と、注文メモ・タグの引き継ぎは、今の動画では操作していない。メタフィールドの引き継ぎも同様である。掲載する機能は動画で示すことを基本とし、次を申請前に確認する。

- [ ] 動画で操作していない機能を追加で撮影する。手順書には[任意の確認手順](review-guide.md#optional-checks)を用意したが、動画の代わりになるとは公式資料で確認できていない
- [ ] 追加した任意の確認手順を、開発ストアで手順書のとおりに実行して確かめる

## 公開用環境と運用

- [ ] [公開用環境の申請前チェックリスト](production.md#申請前チェックリスト)を終える
- [ ] [公開ウェブサイトの残る事項](website.md#申請前に残る事項)を終える
- [ ] [App Store掲載情報の残る事項](app-store-listing.md#申請前に残る事項)を終える

## 動作の確認

- [ ] [#99](https://github.com/yanoryuichi/shopify-test-data-jp/issues/99) の総合テストを終え、結果と資料・素材に矛盾がないことを確認する
- [ ] 公開用のアプリで、インストール、再インストール、管理画面からの起動を確認する
- [ ] 公式の[AI self-review](https://shopify.dev/docs/apps/launch/app-store-review/pass-app-review#run-an-ai-self-review-against-your-codebase)を実行し、指摘を確認する。未実施

課金は行わないため、課金のテストは対象外とする。

## Dev Dashboardでの操作

公開用のアプリの作成後に、ユーザーが行う。いずれも未実施で、画面の実際の項目は確認していない。

- [ ] アプリのURLに「Shopify」「Example」やその略・誤記を含めない。API連絡先のメールアドレスにも「Shopify」を含めない
- [ ] コンプライアンスWebhookとアイコンの設定を確認する
- [ ] 緊急時の開発者連絡先（メールアドレスと電話番号）を登録する
- [ ] 掲載情報の主な言語を選び、内容を登録する
- [ ] 申請用の連絡先メールアドレスで、`noreply@shopify.com` からのメールを受信できるようにする
- [ ] 本人確認など、画面に表示される追加の手続きを確認する
- [ ] 自動チェックを実行し、すべて通過させる

## 公式資料

- [Submit your app for review](https://shopify.dev/docs/apps/launch/app-store-review/submit-app-for-review)
- [Pass app review](https://shopify.dev/docs/apps/launch/app-store-review/pass-app-review)
- [App Store requirements](https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements)
