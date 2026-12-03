import { appPages } from "../app-pages";

export { headers, loader } from "../app-page.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

export default function Index() {
  return (
    <s-page heading="TestData JP">
      <s-section>
        <s-paragraph>
          日本向けのテストデータで、開発ストアでの動作確認を支援します。
        </s-paragraph>
      </s-section>
      <s-section heading="機能">
        <s-unordered-list>
          {appPages.map(({ href, title }) => (
            <s-list-item key={href}>
              <s-link href={href}>{title}</s-link>
            </s-list-item>
          ))}
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}
