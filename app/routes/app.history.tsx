export { headers, loader } from "../app-page.server";
export { action } from "../store-write-action.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

export default function History() {
  return (
    <s-page heading="生成履歴">
      <s-section heading="生成履歴はまだありません">
        <s-paragraph>
          顧客や注文の生成を実行すると、結果がここに表示されます。
        </s-paragraph>
      </s-section>
    </s-page>
  );
}
