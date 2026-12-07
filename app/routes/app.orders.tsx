import { randomUUID } from "node:crypto";
import { useEffect, useRef, useState } from "react";
import {
  Form,
  data,
  redirect,
  useActionData,
  useFetcher,
  useLoaderData,
  useNavigation,
  useRevalidator,
  useSubmit,
  type LoaderFunctionArgs,
} from "react-router";
import * as v from "valibot";

import { RunTargets } from "../components/run-targets";
import { customerRunIdSchema } from "../customer-generation";
import { getGeneratedCustomerIds } from "../db/generated-customers.server";
import {
  enqueueOrderJob,
  getGenerationJob,
  type GenerationJob,
} from "../db/generation-jobs.server";
import { getRunTargets } from "../services/generated-targets.server";
import {
  getRecentOrderErrors,
  summarizeOrderRun,
} from "../services/order-generation.server";
import { authenticate } from "../shopify.server";
import { developmentStoreAction } from "../store-write-action.server";
import type { action as searchAction } from "./app.orders_.customers";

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
      const customerId = String(form?.get("customerId") ?? "") || undefined;
      if (
        customerId &&
        !getGeneratedCustomerIds(session.shop).includes(customerId)
      ) {
        return Response.json(
          {
            message:
              "指定したテスト顧客は利用できません。検索して選び直してください。",
          },
          { status: 400 },
        );
      }
      enqueueOrderJob(session.shop, id.output, {
        mode: intent,
        count: count.output,
        customerId,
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

const jobMessages: Partial<
  Record<NonNullable<GenerationJob["error"]>, string>
> = {
  session:
    "Shopifyの認証を確認できませんでした。アプリを開き直してから再開してください。",
  store_access: "開発ストアであることを確認できず、処理を停止しました。",
  customer_access: "顧客データへのアクセスを確認できませんでした。",
  order_access:
    "注文・商品・顧客へのアクセス権限と、保護対象顧客データの設定を確認してください。",
  missing_customer:
    "利用できる生成済み顧客がいません。顧客生成画面でテスト顧客を作成してください。",
  selected_customer:
    "指定したテスト顧客を利用できないため、処理を停止しました。別の顧客を指定する場合は、新しく注文を生成してください。",
  missing_variant:
    "利用できる商品バリエーションがありません。Shopify管理画面で商品を用意してください。",
  processing: "処理を続行できませんでした。記録済みの進捗から再開できます。",
  throttled:
    "Shopify APIの利用制限に達しました。しばらく待ってから再開してください。",
  uninstalled: "アプリのアンインストールにより処理を停止しました。",
};

function OrderForm({
  shop,
  runId,
  resultRunId,
  busy,
  submitting,
  message,
}: {
  shop: string;
  runId: string;
  resultRunId?: string;
  busy: boolean;
  submitting: boolean;
  message?: string;
}) {
  const [count, setCount] = useState("1");
  const [term, setTerm] = useState("");
  const [customer, setCustomer] = useState<{
    id: string;
    label: string;
  } | null>(null);
  const search = useFetcher<typeof searchAction>();
  const searching = search.state !== "idle";
  const submit = useSubmit();
  const modal = useRef<HTMLElementTagNameMap["s-modal"]>(null);
  const found = search.data?.customers ?? [];
  // Keep the chosen customer selectable after another search.
  const options =
    customer && !found.some(({ id }) => id === customer.id)
      ? [customer, ...found]
      : found;

  // The dialog stays open on errors and closes once the run appears.
  useEffect(() => {
    if (resultRunId) modal.current?.hideOverlay?.();
  }, [resultRunId]);

  return (
    <>
      <s-section heading="生成条件">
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
          <s-text-field
            label="テスト顧客の検索"
            details="このアプリで生成した顧客を、氏名またはメールアドレスの一部で検索します。空欄の場合は新しい順に表示します。"
            value={term}
            disabled={busy}
            onInput={(event) => setTerm(event.currentTarget.value)}
          />
          <s-button
            type="button"
            loading={searching}
            disabled={busy || searching}
            onClick={() =>
              void search.submit(
                { term },
                { method: "post", action: "/app/orders/customers" },
              )
            }
          >
            顧客を検索
          </s-button>
          <div aria-live="polite">
            {!searching && search.data?.message && (
              <s-banner tone="critical">{search.data.message}</s-banner>
            )}
            {!searching && search.data && !search.data.message && (
              <s-paragraph>
                {found.length === 0
                  ? "該当するテスト顧客がいません。"
                  : search.data.truncated
                    ? `該当する顧客のうち${found.length}人を表示しています。検索語で絞り込んでください。`
                    : `${found.length}人が該当しました。`}
              </s-paragraph>
            )}
          </div>
          <s-select
            label="注文するテスト顧客"
            value={customer?.id ?? "auto"}
            disabled={busy}
            onChange={(event) => {
              const id = event.currentTarget.value;
              setCustomer(options.find((option) => option.id === id) ?? null);
            }}
          >
            <s-option value="auto">指定しない（自動で選択）</s-option>
            {options.map(({ id, label }) => (
              <s-option key={id} value={id}>
                {label}
              </s-option>
            ))}
          </s-select>
          <s-button
            commandFor="confirm-orders"
            command="--show"
            disabled={busy}
          >
            内容を確認
          </s-button>
        </s-stack>
      </s-section>
      <s-modal ref={modal} id="confirm-orders" heading="注文の生成内容を確認">
        <s-stack gap="base">
          {message && <s-banner tone="critical">{message}</s-banner>}
          <s-paragraph>対象ストア {shop}</s-paragraph>
          <s-paragraph>生成件数 {count}件</s-paragraph>
          <s-paragraph>
            テスト顧客{" "}
            {customer?.label ?? "指定なし（生成済み顧客から自動で1人を選択）"}
          </s-paragraph>
          <s-paragraph>
            既存の商品バリエーションを使い、1注文につき商品1点のテスト注文を作成します。
          </s-paragraph>
        </s-stack>
        <s-button
          slot="primary-action"
          variant="primary"
          loading={submitting}
          disabled={busy}
          onClick={() =>
            void submit(
              {
                intent: "generate",
                runId,
                count,
                customerId: customer?.id ?? "",
              },
              { method: "post" },
            )
          }
        >
          注文を生成
        </s-button>
        <s-button
          slot="secondary-actions"
          commandFor="confirm-orders"
          command="--hide"
        >
          閉じる
        </s-button>
      </s-modal>
    </>
  );
}

export default function Orders() {
  const { shop, runId, job, result, recentErrors, targets } =
    useLoaderData<typeof loader>();
  const message = useActionData<{ message: string }>()?.message;
  const navigation = useNavigation();
  const { state: revalidationState, revalidate } = useRevalidator();
  const active = job?.status === "pending" || job?.status === "running";
  const busy = active || navigation.state !== "idle";

  useEffect(() => {
    if (!active || revalidationState !== "idle" || navigation.state !== "idle")
      return;
    const timer = window.setTimeout(() => void revalidate(), 1500);
    return () => window.clearTimeout(timer);
  }, [active, navigation.state, revalidate, revalidationState]);

  return (
    <s-page heading="注文生成">
      <OrderForm
        shop={shop}
        runId={runId}
        resultRunId={result?.runId}
        busy={busy}
        submitting={navigation.state !== "idle"}
        message={message}
      />
      <div aria-live="polite">
        {job?.status === "pending" && <s-paragraph>実行待ちです。</s-paragraph>}
        {job?.status === "running" && <s-paragraph>処理中です。</s-paragraph>}
        {message && <s-banner tone="critical">{message}</s-banner>}
        {job?.error && (
          <s-banner tone="critical">
            {jobMessages[job.error] ?? jobMessages.processing}
          </s-banner>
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
          </s-section>
        )}
      </div>
    </s-page>
  );
}
