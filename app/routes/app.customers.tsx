export { headers, loader } from "../app-page.server";
export { action } from "../store-write-action.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

export default function Customers() {
  return (
    <s-page heading="顧客生成">
      <s-section heading="準備中">
        <s-paragraph>
          日本向けの架空の顧客データを生成する機能を準備しています。
        </s-paragraph>
      </s-section>
    </s-page>
  );
}
