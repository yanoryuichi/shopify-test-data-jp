import { appPages } from "../app-pages";
import { LargeIcon } from "../components/run-view";
import { AppPage } from "../components/app-page";

export { headers, loader } from "../app-page.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

export default function Index() {
  return (
    <AppPage title="ホーム">
      <s-stack gap="base">
        <s-text color="subdued">
          開発ストア向けの日本語テストデータを生成・管理
        </s-text>
        <s-query-container>
          {/* Two columns on wide screens, one on narrow ones. */}
          <s-grid
            gridTemplateColumns="@container (inline-size > 560px) 1fr 1fr, 1fr"
            gap="base"
          >
            {appPages.map(({ href, title, icon, description }) => (
              <s-clickable
                key={href}
                href={href}
                padding="large-100"
                background="base"
                border="base"
                borderRadius="large"
                accessibilityLabel={`${title}: ${description}`}
              >
                <s-grid
                  gridTemplateColumns="1fr auto"
                  gap="base"
                  alignItems="center"
                >
                  <s-stack gap="base">
                    <LargeIcon type={icon} size={48} />
                    <s-stack gap="small-200">
                      <s-heading fontSize="large-200">{title}</s-heading>
                      <s-text color="subdued">{description}</s-text>
                    </s-stack>
                  </s-stack>
                  <s-icon type="chevron-right" color="subdued" />
                </s-grid>
              </s-clickable>
            ))}
          </s-grid>
        </s-query-container>
      </s-stack>
    </AppPage>
  );
}
