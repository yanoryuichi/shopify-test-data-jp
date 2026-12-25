import { boundary } from "@shopify/shopify-app-react-router/server";
import {
  isRouteErrorResponse,
  useRevalidator,
  useRouteError,
} from "react-router";

import { homePath } from "../app-pages";
import { parseStoreAccessError, unknownStoreMessage } from "../store-access";
import { StoreDeniedError } from "../use-store-response";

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

/** Shown instead of every page to stores that are not development stores. */
function DevelopmentStoreOnly() {
  return (
    <s-page heading="開発ストア専用のアプリです">
      <s-banner tone="info">
        <s-paragraph>
          TestData
          JPは、Shopifyの開発ストアでのみ利用できます。このストアは開発ストアではないため、データの表示・生成・削除はできません。
        </s-paragraph>
        <s-paragraph>
          利用するには、開発ストアにアプリをインストールしてください。
        </s-paragraph>
      </s-banner>
    </s-page>
  );
}

function StoreCheckFailed() {
  const { state, revalidate } = useRevalidator();
  const busy = state !== "idle";
  return (
    <s-page heading="ストアを確認できませんでした">
      <s-banner tone="warning">
        <s-paragraph>{unknownStoreMessage}</s-paragraph>
        <s-button
          slot="secondary-actions"
          variant="secondary"
          disabled={busy}
          loading={busy}
          onClick={() => void revalidate()}
        >
          再試行
        </s-button>
      </s-banner>
    </s-page>
  );
}

export function AppPageErrorBoundary() {
  const error = useRouteError();

  // An answer received by an open page told that the store is refused.
  if (error instanceof StoreDeniedError) return <DevelopmentStoreOnly />;

  if (isRouteErrorResponse(error)) {
    const access = parseStoreAccessError(error.data);
    if (access === "denied") return <DevelopmentStoreOnly />;
    if (access === "unknown") return <StoreCheckFailed />;
  }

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
