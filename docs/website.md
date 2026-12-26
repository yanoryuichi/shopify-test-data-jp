# 公開ウェブサイト

アプリの紹介、プライバシーポリシー、利用規約、サポート情報の公開用ページの構成と、GitHub Pagesでの公開手順をまとめる（#96）。

- 2026年12月26日に<https://yanoryuichi.github.io/shopify-test-data-jp/>で公開した。設定の変更と公開は、ユーザーの承認を得て行う。確認結果は[ロードマップ](roadmap.md)に記録する。
- 文書は審査申請の準備用で、適用開始日は未定。法令や審査への適合を保証するものではない。
- 公式資料は2026年12月26日に確認した。

## 構成

`website/` に置く静的なHTMLとCSSだけで構成し、ビルド、JavaScript、アクセス解析、フォームは使わない。アプリとFly.ioの環境には影響しない。

| ファイル | 公開URL |
|---|---|
| `website/index.html` | <https://yanoryuichi.github.io/shopify-test-data-jp/> |
| `website/privacy.html` | <https://yanoryuichi.github.io/shopify-test-data-jp/privacy.html> |
| `website/terms.html` | <https://yanoryuichi.github.io/shopify-test-data-jp/terms.html> |
| `website/support.html` | <https://yanoryuichi.github.io/shopify-test-data-jp/support.html> |
| `website/style.css` | 共通スタイル |
| `website/logo.svg`・`website/favicon.png` | ヘッダーのロゴとファビコン。[ロゴの原本](development.md#ロゴとアイコン)から生成するため、直接編集しない |

- サイトは `/shopify-test-data-jp/` の下で配信されるため、サイト内のリンクは `privacy.html` のような相対パスにする。`/` で始めない。
- `website/` に置いたファイルは、`.` で始まるものを除いてすべて公開される。公開しないものを置かない。
- データの取り扱いを変更したら、[保持期間](protected-customer-data.md#保持期間)などの資料とプライバシーポリシーを同時に更新する。

## 公開手順

[公開用ワークフロー](../.github/workflows/deploy-pages.yml)は手動起動だけで、`main` の `website/` を公開する。PRの作成・マージや `main` への反映だけでは公開されない。

### 初回の設定（実施済み）

1. `develop` を `main` に反映する（リリース）。手動起動には既定のブランチ（`develop`）にワークフローが必要で、公開には `main` の内容が使われる。
2. **Settings → Pages** の **Source** で **GitHub Actions** を選ぶ。ブランチからの公開は、ブランチへの反映だけで公開されるため選ばない。
3. リポジトリの **Settings → Environments → github-pages** で、**Deployment branches and tags** を **Selected branches and tags** にして、`main` だけを許可する。手順2でPagesを有効にすると、既定のブランチの `develop` が自動で許可される（先に `main` だけを許可していても追加された）ため、必ず手順2の後に確認して `develop` を外す。公開のたびに承認を求める場合は、**Required reviewers** も設定する（現在は設定していない）。

[公開元の設定](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)・[環境の保護](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)

### 公開と更新

1. `main` の `website/` が承認済みの内容であることを確認する。
2. 承認を得て、**Actions → Deploy website to GitHub Pages → Run workflow** で `main` を選んで実行する。ほかのブランチを選んだ場合、ジョブは実行されない。
3. ログインしていないブラウザで、4つの公開URLがHTTPSで表示され、ページ間のリンクとスタイルが機能することを確認する。`http://` からHTTPSへ転送されることも確認し、転送されない場合は **Settings → Pages** の **Enforce HTTPS** を有効にする。
4. 結果を対象のIssueとロードマップに記録する。

内容を戻す場合は、`main` の `website/` を修正してから同じ手順で公開する。公開をやめる場合は、**Settings → Pages** の **Unpublish site** を使う。

## 申請前に残る事項

- [ ] 受信できるサポート用メールアドレスを用意し、4ページのうち仮アドレスを載せている3ページ（プライバシーポリシー、利用規約、サポート）を差し替え、受信を確認する
- [ ] 問い合わせで受け取った情報の保持期間と、メールサービスの事業者をプライバシーポリシーに記載する
- [ ] 運営者の氏名・住所の表示や開示方法について、適用される法令を確認する
- [ ] 公開用環境の確認結果（暗号化、アクセス制限、バックアップ、[30日の期限への対策](production.md#消去の期限とバックアップ)）に合わせて、「予定」の記載を更新する
- [ ] 利用規約の免責・責任の制限を含む正式な内容を確認し、適用開始日を定めて「公開準備中」「仮のアドレス」の表示を外す
- [ ] 利用規約とデータ保護の条件を利用者に提示する方法と、必要な同意を取得・維持する方法を確認する。URLの公開や登録だけでは、合意が成立したと扱わない。インストール画面に利用規約を表示しても、同意の取得・維持はアプリの開発者の責任とされている（[利用規約のURL](https://shopify.dev/docs/apps/launch/shopify-app-store/best-practices)・[データ保護の合意の要件](https://shopify.dev/docs/apps/launch/protected-customer-data#requirements)）
- [ ] 最新のShopifyの要件を確認し、プライバシーポリシー・利用規約のURLとサポート用メールアドレスを登録する（#98・#100）。利用規約のURLは、登録するとインストール画面に表示される。[公式資料](https://shopify.dev/docs/apps/launch/shopify-app-store/best-practices)
