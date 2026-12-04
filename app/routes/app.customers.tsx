import { randomUUID } from "node:crypto";
import { useState } from "react";
import {
  useFetcher,
  useLoaderData,
  type LoaderFunctionArgs,
} from "react-router";
import * as v from "valibot";

import {
  customerCountSchema,
  customerRunIdSchema,
  maxCustomerCount,
} from "../customer-generation";
import {
  generateCustomers,
  retryCustomerAddresses,
  summarizeCustomerRun,
} from "../services/customer-generation.server";
import { checkCustomerGenerationAccess } from "../services/shopify/customer-write.server";
import { authenticate } from "../shopify.server";
import { developmentStoreAction } from "../store-write-action.server";

export { headers } from "../app-page.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  return { shop: session.shop, runId: randomUUID() };
}

export const action = developmentStoreAction(
  async ({ request }, { admin, session }) => {
    const form = await request.formData().catch((): null => null);
    const runId = v.safeParse(customerRunIdSchema, form?.get("runId"));
    const intent = form?.get("intent");
    if (
      !runId.success ||
      (intent !== "generate" && intent !== "retry-addresses")
    ) {
      return Response.json(
        { message: "実行内容を確認できませんでした。" },
        { status: 400 },
      );
    }

    const count = v.safeParse(customerCountSchema, form?.get("count"));
    if (intent === "generate" && !count.success) {
      return Response.json(
        { message: `件数は1〜${maxCustomerCount}件で指定してください。` },
        { status: 400 },
      );
    }

    const access = await checkCustomerGenerationAccess(admin);
    if (access === "denied") {
      return Response.json(
        {
          message:
            "顧客データへのアクセスが拒否されました。Shopify Dev Dashboardで保護対象顧客データの設定と、アプリの顧客書き込み権限を確認してください。",
        },
        { status: 403 },
      );
    }
    if (access === "unknown") {
      return Response.json(
        { message: "顧客データへのアクセスを確認できませんでした。" },
        { status: 503 },
      );
    }

    if (intent === "generate" && count.success) {
      await generateCustomers(admin, session.shop, runId.output, count.output);
    } else {
      await retryCustomerAddresses(admin, session.shop, runId.output);
    }

    const result = summarizeCustomerRun(session.shop, runId.output);
    if (!result.total) {
      return Response.json(
        { message: "生成履歴が見つかりませんでした。" },
        { status: 404 },
      );
    }
    return Response.json({ result, nextRunId: randomUUID() });
  },
);

type ActionResult =
  | { message: string }
  | { result: ReturnType<typeof summarizeCustomerRun>; nextRunId: string };

export default function Customers() {
  const { shop, runId } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<ActionResult>();
  const [count, setCount] = useState(String(maxCustomerCount));
  const [confirmedCount, setConfirmedCount] = useState<string | null>(null);
  const busy = fetcher.state !== "idle";
  const output =
    fetcher.data && "result" in fetcher.data ? fetcher.data : undefined;
  const result = output?.result;
  const message =
    fetcher.data && "message" in fetcher.data
      ? fetcher.data.message
      : undefined;

  return (
    <s-page heading="顧客生成">
      <s-section heading="生成条件">
        {confirmedCount === null ? (
          <s-stack gap="base">
            <s-select
              label="生成件数"
              value={count}
              onChange={(event) => setCount(event.currentTarget.value)}
              disabled={busy}
            >
              {Array.from(
                { length: maxCustomerCount },
                (_, index) => index + 1,
              ).map((value) => (
                <s-option key={value} value={String(value)}>
                  {value}件
                </s-option>
              ))}
            </s-select>
            <s-button disabled={busy} onClick={() => setConfirmedCount(count)}>
              内容を確認
            </s-button>
          </s-stack>
        ) : (
          <fetcher.Form method="post" onSubmit={() => setConfirmedCount(null)}>
            <input type="hidden" name="intent" value="generate" />
            <input
              type="hidden"
              name="runId"
              value={output?.nextRunId ?? runId}
            />
            <input type="hidden" name="count" value={confirmedCount} />
            <s-stack gap="base">
              <s-paragraph>対象ストア {shop}</s-paragraph>
              <s-paragraph>
                日本語の氏名、テスト住所、example.comのメールアドレスを持つ顧客を
                {confirmedCount}件作成します。
              </s-paragraph>
              <s-button variant="primary" type="submit" disabled={busy}>
                顧客を生成
              </s-button>
              <s-button onClick={() => setConfirmedCount(null)} disabled={busy}>
                件数を変更
              </s-button>
            </s-stack>
          </fetcher.Form>
        )}
      </s-section>
      <div aria-live="polite">
        {busy && <s-paragraph>処理中です。</s-paragraph>}
        {message && <s-banner tone="critical">{message}</s-banner>}
        {!busy && result && (
          <s-section heading={`実行結果（${result.total}件）`}>
            <s-unordered-list>
              <s-list-item>住所まで登録済み {result.completed}件</s-list-item>
              <s-list-item>
                顧客のみ作成済み {result.addressFailed}件
              </s-list-item>
              <s-list-item>顧客作成失敗 {result.createFailed}件</s-list-item>
              <s-list-item>
                顧客作成の結果不明 {result.createUnknown}件
              </s-list-item>
              <s-list-item>
                顧客作成済み・住所登録の結果不明 {result.addressUnknown}件
              </s-list-item>
              <s-list-item>未処理 {result.pending}件</s-list-item>
            </s-unordered-list>
            {result.addressFailed > 0 && (
              <fetcher.Form method="post">
                <input type="hidden" name="intent" value="retry-addresses" />
                <input type="hidden" name="runId" value={result.runId} />
                <s-button type="submit">住所登録を再試行</s-button>
              </fetcher.Form>
            )}
          </s-section>
        )}
      </div>
    </s-page>
  );
}
