export { headers, loader } from "../app-page.server";
export { action } from "../store-write-action.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

export default function Orders() {
  return (
    <s-page heading="注文生成">
      <s-section heading="準備中">
        <s-paragraph>
          生成済みの顧客とストアにある商品バリエーションを使って、テスト注文を作る機能を準備しています。
        </s-paragraph>
      </s-section>
    </s-page>
  );
}
