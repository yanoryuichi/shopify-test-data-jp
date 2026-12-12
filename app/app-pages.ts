export const homePath = "/app";

export const appPages = [
  {
    href: "/app/customers",
    title: "顧客生成",
    icon: "person",
    description: "日本語の氏名・テスト住所",
  },
  {
    href: "/app/test-customers",
    title: "テスト顧客の登録",
    icon: "person-add",
    description: "既存顧客を注文生成先として登録",
  },
  {
    href: "/app/products",
    title: "商品生成",
    icon: "product",
    description: "テスト商品と文字画像",
  },
  {
    href: "/app/orders",
    title: "注文生成",
    icon: "cart",
    description: "新規作成・既存注文の複製",
  },
  {
    href: "/app/history",
    title: "生成履歴",
    icon: "clock",
    description: "実行結果の確認・生成データの削除",
  },
] as const;

/** The icon of a page of the navigation, also shown by its title. */
export const pageIcon = (href: (typeof appPages)[number]["href"]) =>
  appPages.find((page) => page.href === href)!.icon;
