# 第三者の著作権・ライセンス表示

TestData JPの独自開発部分には [MIT License](LICENSE) を適用します。このリポジトリに含まれる次の第三者の素材には、それぞれの著作権表示とライセンスが適用されます。

## Shopify App Template - React Router

- 配布元: https://github.com/Shopify/shopify-app-template-react-router
- 対象: 初回コミット `5e2c919` で取り込んだテンプレートのファイルと、それを変更したファイルのうちテンプレート由来の部分（`app/`、設定ファイルなど）
- ライセンス: MIT License（以下は配布元の `LICENSE.md` の原文）

```text
Copyright 2025-present, Shopify Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

テンプレートに付属するRemixのロゴ（`public/favicon.ico`）は現在のファイルから削除しましたが、過去のコミットには含まれています。Remixの名称とロゴはShopify Inc.の商標です。上記のライセンスは商標の使用を許諾するものではなく、このアプリとShopify Inc.との提携や同社による推奨を示すものでもありません。

## Noto Sans JP Bold

- 配布元: https://github.com/notofonts/noto-cjk
- 対象: `assets/fonts/NotoSansJP-Bold.otf`（無改変）
- 著作権表示: © 2014-2021 Adobe (http://www.adobe.com/).
- 商標: Noto is a trademark of Google Inc.
- ライセンス: SIL Open Font License, Version 1.1（全文は [assets/fonts/NotoSansJP-LICENSE.txt](assets/fonts/NotoSansJP-LICENSE.txt)）

フォントにはMIT Licenseは適用されません。再配布する場合は、著作権表示とSIL Open Font Licenseの全文を添付してください。

## npmパッケージ

依存パッケージはこのリポジトリに含まれず、`npm ci` で各配布元から取得します。各パッケージには、それぞれのライセンスが適用されます。一覧は `package-lock.json`、ライセンスの全文は各パッケージを参照してください。

ビルドしたアプリがブラウザに配信するJavaScriptには、一部のパッケージのコードが含まれます。その著作権表示とライセンスは、ビルド時に `third-party-licenses.txt` にまとめて一緒に配信します。
