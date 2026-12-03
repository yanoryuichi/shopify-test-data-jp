import { boundary } from "@shopify/shopify-app-react-router/server";
import { isRouteErrorResponse, useRouteError } from "react-router";

import { homePath } from "../app-pages";

export function AppPageError({
  title,
  message,
}: {
  title: string;
  message: string;
}) {
  return (
    <s-page heading={title}>
      <s-banner tone="critical">
        <s-paragraph>{message}</s-paragraph>
        <s-button slot="secondary-actions" href={homePath} variant="secondary">
          ホームに戻る
        </s-button>
      </s-banner>
    </s-page>
  );
}

export function AppPageErrorBoundary() {
  const error = useRouteError();

  // Shopify authentication can throw responses that include App Bridge markup.
  if (isRouteErrorResponse(error)) {
    return boundary.error(error);
  }

  return (
    <AppPageError
      title="ページを表示できませんでした"
      message="ページを再読み込みしてください。表示できない場合は、ホームに戻ってください。"
    />
  );
}
