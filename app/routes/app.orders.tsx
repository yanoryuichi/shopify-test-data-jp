import { randomUUID } from "node:crypto";
import { useEffect, useState } from "react";
import {
  Form,
  Link,
  data,
  redirect,
  useActionData,
  useLoaderData,
  useNavigation,
  useRevalidator,
  useSearchParams,
  type LoaderFunctionArgs,
} from "react-router";
import * as v from "valibot";

import { RunTargets } from "../components/run-targets";
import { customerRunIdSchema } from "../customer-generation";
import {
  enqueueOrderJob,
  getGenerationJob,
} from "../db/generation-jobs.server";
import { getRunTargets } from "../services/generated-targets.server";
import {
  getRecentOrderErrors,
  summarizeOrderRun,
} from "../services/order-generation.server";
import { authenticate } from "../shopify.server";
import { developmentStoreAction } from "../store-write-action.server";

export { headers } from "../app-page.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

const orderCounts = ["1", "2", "3", "4", "5"] as const;
const countSchema = v.pipe(v.picklist(orderCounts), v.transform(Number));

export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, session } = await authenticate.admin(request);
  const id = v.safeParse(
    customerRunIdSchema,
    new URL(request.url).searchParams.get("runId"),
  );
  const job = id.success ? getGenerationJob(session.shop, id.output) : null;
  const [targets = []] =
    job?.kind === "orders"
      ? await getRunTargets(
          admin,
          session.shop,
          [{ runId: job.runId, kind: "orders" }],
          { readLabels: job.status !== "pending" && job.status !== "running" },
        )
      : [];
  return data(
    {
      targets,
      shop: session.shop,
      runId: randomUUID(),
      job:
        job?.kind === "orders"
          ? { status: job.status, error: job.error }
          : null,
      result:
        job?.kind === "orders"
          ? summarizeOrderRun(session.shop, job.runId)
          : null,
      recentErrors:
        job?.kind === "orders"
          ? getRecentOrderErrors(session.shop, job.runId)
          : {},
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export const action = developmentStoreAction(
  async ({ request }, { session }) => {
    const form = await request.formData().catch(() => null);
    const id = v.safeParse(customerRunIdSchema, form?.get("runId"));
    const intent = form?.get("intent");
    if (
      !id.success ||
      (intent !== "generate" && intent !== "resume" && intent !== "reconcile")
    ) {
      return Response.json(
        { message: "実行内容を確認できませんでした。" },
        { status: 400 },
      );
    }
    if (intent === "generate") {
      const count = v.safeParse(countSchema, form?.get("count"));
      if (!count.success) {
        return Response.json(
          { message: "件数は1〜5件で指定してください。" },
          { status: 400 },
        );
      }
      enqueueOrderJob(session.shop, id.output, {
        mode: intent,
        count: count.output,
      });
    } else {
      enqueueOrderJob(session.shop, id.output, { mode: intent });
    }
    if (getGenerationJob(session.shop, id.output)?.kind !== "orders") {
      return Response.json(
        { message: "注文生成の実行記録が見つかりませんでした。" },
        { status: 404 },
      );
    }
    const url = new URL(request.url);
    url.searchParams.set("runId", id.output);
    return redirect(url.pathname + url.search, 303);
  },
);

const jobMessages = {
  session:
    "Shopifyの認証を確認できませんでした。アプリを開き直してから再開してください。",
  store_access: "開発ストアであることを確認できず、処理を停止しました。",
  customer_access: "顧客データへのアクセスを確認できませんでした。",
  order_access:
    "注文・商品・顧客へのアクセス権限と、保護対象顧客データの設定を確認してください。",
  missing_customer:
    "利用できる生成済み顧客がいません。顧客生成画面でテスト顧客を作成してください。",
  missing_variant:
    "利用できる商品バリエーションがありません。Shopify管理画面で商品を用意してください。",
  processing: "処理を続行できませんでした。記録済みの進捗から再開できます。",
  throttled:
    "Shopify APIの利用制限に達しました。しばらく待ってから再開してください。",
};

function OrderForm({
  shop,
  runId,
  busy,
}: {
  shop: string;
  runId: string;
  busy: boolean;
}) {
  const [count, setCount] = useState("1");
  const [confirmedCount, setConfirmedCount] = useState<string | null>(null);

  return (
    <s-section heading="生成条件">
      {confirmedCount === null ? (
        <s-stack gap="base">
          <s-select
            label="生成件数"
            value={count}
            disabled={busy}
            onChange={(event) => setCount(event.currentTarget.value)}
          >
            {orderCounts.map((value) => (
              <s-option key={value} value={value}>
                {value}件
              </s-option>
            ))}
          </s-select>
          <s-button
            type="button"
            disabled={busy}
            onClick={() => setConfirmedCount(count)}
          >
            内容を確認
          </s-button>
        </s-stack>
      ) : (
        <Form method="post">
          <input type="hidden" name="intent" value="generate" />
          <input type="hidden" name="runId" value={runId} />
          <input type="hidden" name="count" value={confirmedCount} />
          <s-stack gap="base">
            <s-paragraph>対象ストア {shop}</s-paragraph>
            <s-paragraph>
              生成済み顧客と既存の商品バリエーションを使い、1注文につき商品1点のテスト注文を
              {confirmedCount}件作成します。
            </s-paragraph>
            <s-button variant="primary" type="submit" disabled={busy}>
              注文を生成
            </s-button>
            <s-button
              type="button"
              disabled={busy}
              onClick={() => setConfirmedCount(null)}
            >
              件数を変更
            </s-button>
          </s-stack>
        </Form>
      )}
    </s-section>
  );
}

export default function Orders() {
  const { shop, runId, job, result, recentErrors, targets } =
    useLoaderData<typeof loader>();
  const message = useActionData<{ message: string }>()?.message;
  const navigation = useNavigation();
  const [searchParams] = useSearchParams();
  const { state: revalidationState, revalidate } = useRevalidator();
  const active = job?.status === "pending" || job?.status === "running";
  const busy = active || navigation.state !== "idle";
  const newOrderParams = new URLSearchParams(searchParams);
  newOrderParams.delete("runId");

  useEffect(() => {
    if (!active || revalidationState !== "idle" || navigation.state !== "idle")
      return;
    const timer = window.setTimeout(() => void revalidate(), 1500);
    return () => window.clearTimeout(timer);
  }, [active, navigation.state, revalidate, revalidationState]);

  return (
    <s-page heading="注文生成">
      {!result && <OrderForm shop={shop} runId={runId} busy={busy} />}
      <div aria-live="polite">
        {job?.status === "pending" && <s-paragraph>実行待ちです。</s-paragraph>}
        {job?.status === "running" && <s-paragraph>処理中です。</s-paragraph>}
        {message && <s-banner tone="critical">{message}</s-banner>}
        {job?.error && (
          <s-banner tone="critical">{jobMessages[job.error]}</s-banner>
        )}
        {result && (
          <s-section
            heading={`${active ? "進捗" : "実行結果"}（${result.total}件）`}
          >
            <s-unordered-list>
              <s-list-item>作成済み {result.completed}件</s-list-item>
              <s-list-item>作成失敗 {result.failed}件</s-list-item>
              <s-list-item>
                {active ? "作成中・結果不明" : "結果不明"} {result.unknown}件
              </s-list-item>
              <s-list-item>未処理 {result.pending}件</s-list-item>
            </s-unordered-list>
            {targets.length > 0 && (
              <>
                <s-paragraph>作成した注文</s-paragraph>
                <RunTargets targets={targets} />
              </>
            )}
            {result.failed > 0 && (
              <s-banner tone="critical">
                Shopifyが注文の作成を拒否しました。
                {result.rejections.length > 0 && (
                  <s-unordered-list>
                    {result.rejections.map(({ position, code, field }) => (
                      <s-list-item key={position}>
                        {position}件目 {code} {field}
                      </s-list-item>
                    ))}
                  </s-unordered-list>
                )}
                {Object.entries(recentErrors).map(([position, messages]) => (
                  <s-paragraph key={position}>
                    {position}件目 {messages.join(" / ")}
                  </s-paragraph>
                ))}
              </s-banner>
            )}
            {!busy && (job?.error || result.unknown > 0) && (
              <Form method="post">
                <input
                  type="hidden"
                  name="intent"
                  value={job?.error ? "resume" : "reconcile"}
                />
                <input type="hidden" name="runId" value={result.runId} />
                <s-button type="submit">
                  {job?.error ? "処理を再開" : "Shopifyで実行結果を照合"}
                </s-button>
              </Form>
            )}
            {!active && (
              <s-paragraph>
                <Link to={{ search: newOrderParams.toString() }}>
                  別の注文を作成
                </Link>
              </s-paragraph>
            )}
          </s-section>
        )}
      </div>
    </s-page>
  );
}
