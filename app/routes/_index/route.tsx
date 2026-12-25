import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";

import styles from "./styles.module.css";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);

  if (url.searchParams.get("shop")) {
    throw redirect(`/app?${url.searchParams.toString()}`);
  }

  return null;
};

export default function App() {
  return (
    <div className={styles.index}>
      <div className={styles.content}>
        <h1 className={styles.heading}>TestData JP</h1>
        <p className={styles.text}>
          日本のShopifyストア向けのテストデータ生成アプリです。
        </p>
        <p className={styles.text}>
          ご利用の際は、Shopify管理画面のアプリ一覧からTestData
          JPを開いてください。
        </p>
      </div>
    </div>
  );
}
