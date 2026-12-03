import { data } from "react-router";
import type { LoaderFunctionArgs } from "react-router";

import { loader as authenticatePage } from "../app-page.server";
import { AppPageError } from "../components/app-page-error";

export { headers } from "../app-page.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

export async function loader(args: LoaderFunctionArgs) {
  await authenticatePage(args);
  return data(null, { status: 404 });
}

export default function NotFound() {
  return (
    <AppPageError
      title="ページが見つかりません"
      message="アドレスを確認するか、ホームから開き直してください。"
    />
  );
}
