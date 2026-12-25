import { randomUUID } from "node:crypto";
import { useEffect, useRef, useState } from "react";
import {
  Form,
  data,
  redirect,
  useLoaderData,
  useNavigation,
  useRevalidator,
  useSubmit,
} from "react-router";
import * as v from "valibot";

import { RunConditionRows, formatPrice } from "../components/run-conditions";
import {
  Actions,
  Card,
  ConditionRow,
  FormRow,
  FormRows,
  RunHeading,
} from "../components/run-view";
import { customerRunIdSchema } from "../customer-generation";
import {
  enqueueProductJob,
  getGenerationJob,
  type GenerationJob,
} from "../db/generation-jobs.server";
import {
  defaultProductPrice,
  parseProductPrice,
  parseProductTitle,
  productPriceMax,
  productTitleMaxLength,
} from "../product-generation";
import { describeRunJob, getRunItems } from "../services/run-details.server";
import { adminUrl, runState } from "../run-status";
import { summarizeProductRun } from "../services/product-generation.server";
import { getProductGenerationCurrency } from "../services/shopify/product-write.server";
import { authenticate } from "../shopify.server";
import {
  developmentStoreAction,
  developmentStoreLoader,
} from "../development-store-access.server";
import { AppPage } from "../components/app-page";
import { pageIcon } from "../app-pages";
import { useStoreActionData } from "../use-store-response";

export { headers } from "../app-page.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

type AdminContext = Awaited<ReturnType<typeof authenticate.admin>>;

/** The store currency, or null when the app cannot write products. */
async function readCurrency(admin: AdminContext["admin"]) {
  try {
    return (await getProductGenerationCurrency(admin)) ?? null;
  } catch (error) {
    // Reauthentication still has to happen; anything else hides the form.
    if (error instanceof Response && error.status === 401) throw error;
    return null;
  }
}

export const loader = developmentStoreLoader(
  async ({ request }, { admin, session }) => {
    const requestedRunId = v.safeParse(
      customerRunIdSchema,
      new URL(request.url).searchParams.get("runId"),
    );
    const job = requestedRunId.success
      ? getGenerationJob(session.shop, requestedRunId.output)
      : undefined;
    const result =
      job?.kind === "products"
        ? summarizeProductRun(session.shop, job.runId)
        : null;
    const active = job?.status === "pending" || job?.status === "running";
    // Names are read only once the run stopped, not on every poll.
    const items = result?.total
      ? await getRunItems(
          active ? null : admin,
          session.shop,
          result.runId,
          "products",
        )
      : [];
    const conditions = describeRunJob(job);
    return data(
      {
        shop: session.shop,
        runId: randomUUID(),
        currencyCode: await readCurrency(admin),
        result: result?.total ? result : null,
        job:
          job && result
            ? {
                status: job.status,
                error: job.error,
                at: job.queuedAt.toISOString(),
              }
            : null,
        conditions: conditions?.kind === "products" ? conditions : null,
        items,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  },
);

const accessMessage =
  "商品の作成に必要なアクセス権限を確認できませんでした。アプリを開き直し、権限を承認してください。";

export const action = developmentStoreAction(
  async ({ request }, { admin, session }) => {
    const form = await request.formData().catch((): null => null);
    const runId = v.safeParse(customerRunIdSchema, form?.get("runId"));
    const intent = form?.get("intent");
    if (
      !runId.success ||
      (intent !== "generate" && intent !== "resume" && intent !== "reconcile")
    ) {
      return Response.json(
        { message: "実行内容を確認できませんでした。" },
        { status: 400 },
      );
    }

    const currencyCode = await readCurrency(admin);
    if (!currencyCode) {
      return Response.json({ message: accessMessage }, { status: 403 });
    }

    if (intent === "generate") {
      const title = parseProductTitle(String(form?.get("title") ?? ""));
      const price = parseProductPrice(
        String(form?.get("price") ?? ""),
        currencyCode,
      );
      if (!title || !price) {
        return Response.json(
          { message: "商品名と価格を確認してください。" },
          { status: 400 },
        );
      }
      // The price was confirmed in the currency shown on the page.
      if (form?.get("currencyCode") !== currencyCode) {
        return Response.json(
          {
            message:
              "ストアの通貨が変わりました。ページを開き直してから入力してください。",
          },
          { status: 409 },
        );
      }
      enqueueProductJob(session.shop, runId.output, {
        mode: "generate",
        title,
        price,
        currencyCode,
      });
    } else {
      enqueueProductJob(session.shop, runId.output, { mode: intent });
    }

    const job = getGenerationJob(session.shop, runId.output);
    if (job?.kind !== "products") {
      return Response.json(
        { message: "生成履歴が見つかりませんでした。" },
        { status: 404 },
      );
    }
    const url = new URL(request.url);
    url.searchParams.set("runId", runId.output);
    return redirect(url.pathname + url.search, 303);
  },
);

const jobMessages: Partial<
  Record<NonNullable<GenerationJob["error"]>, string>
> = {
  session:
    "Shopifyの認証を確認できませんでした。アプリを開き直してから再開してください。",
  store_access: "開発ストアであることを確認できず、処理を停止しました。",
  product_access: accessMessage,
  product_currency:
    "ストアの通貨が入力時から変わったため、商品を作成しませんでした。",
  processing: "処理を続行できませんでした。記録済みの進捗から再開できます。",
  throttled:
    "Shopify APIの利用制限に達しました。しばらく待ってから処理を再開してください。",
  uninstalled: "アプリのアンインストールにより処理を停止しました。",
};

type LoaderData = ReturnType<typeof useLoaderData<typeof loader>>;

function ProductForm({
  shop,
  runId,
  currencyCode,
  message,
}: {
  shop: string;
  runId: string;
  currencyCode: string | null;
  message?: string;
}) {
  const navigation = useNavigation();
  const submit = useSubmit();
  const modal = useRef<HTMLElementTagNameMap["s-modal"]>(null);
  const [title, setTitle] = useState("");
  const [price, setPrice] = useState(() =>
    currencyCode ? defaultProductPrice(currencyCode) : "",
  );
  const parsedTitle = parseProductTitle(title);
  const parsedPrice = currencyCode
    ? parseProductPrice(price, currencyCode)
    : undefined;
  const valid = !!parsedTitle && !!parsedPrice;
  const busy = navigation.state !== "idle";

  // The page shows the run instead once it is accepted.
  useEffect(() => {
    const current = modal.current;
    return () => current?.hideOverlay?.();
  }, []);

  if (!currencyCode)
    return (
      <Card heading="生成条件">
        <s-banner tone="critical">{accessMessage}</s-banner>
      </Card>
    );

  return (
    <>
      <Card heading="生成条件">
        <s-stack gap="large">
          {message && <s-banner tone="critical">{message}</s-banner>}
          <s-paragraph>
            注文テスト用の商品を1件作成し、商品名の文字だけを描いた画像をメイン画像に設定します。詳しい商品情報は、作成後にShopify管理画面の商品ページで編集してください。
          </s-paragraph>
          <FormRows>
            <FormRow label="商品名" width="600px">
              <s-text-field
                label="商品名"
                labelAccessibilityVisibility="exclusive"
                details={`${productTitleMaxLength}文字まで。色・サイズなども商品名に含めてください（例: メンズ半袖Tシャツ ブラック XL）。`}
                value={title}
                error={
                  title && !parsedTitle
                    ? `商品名は1〜${productTitleMaxLength}文字で入力してください。`
                    : undefined
                }
                onInput={(event) => setTitle(event.currentTarget.value)}
                disabled={busy}
              />
            </FormRow>
            <FormRow label={`価格（${currencyCode}）`} width="200px">
              <s-text-field
                label={`価格（${currencyCode}）`}
                labelAccessibilityVisibility="exclusive"
                suffix={currencyCode}
                details={`ストアの通貨で入力します。上限は${productPriceMax.toLocaleString("ja-JP")}です。`}
                value={price}
                error={
                  price && !parsedPrice ? "価格を確認してください。" : undefined
                }
                onInput={(event) => setPrice(event.currentTarget.value)}
                disabled={busy}
              />
            </FormRow>
          </FormRows>
          <Actions>
            <s-button
              variant="primary"
              commandFor="confirm-product"
              command="--show"
              disabled={busy || !valid}
            >
              内容を確認
            </s-button>
          </Actions>
        </s-stack>
      </Card>
      <s-modal ref={modal} id="confirm-product" heading="商品の生成内容を確認">
        <s-stack gap="base">
          {message && <s-banner tone="critical">{message}</s-banner>}
          <FormRows>
            <ConditionRow label="対象ストア">{shop}</ConditionRow>
            <ConditionRow label="商品名">{parsedTitle ?? ""}</ConditionRow>
            {parsedPrice && (
              <ConditionRow label="価格">
                {formatPrice(parsedPrice, currencyCode)}
              </ConditionRow>
            )}
          </FormRows>
          <s-unordered-list>
            <s-list-item>
              商品名の文字だけを描いた画像をメイン画像に設定します。
            </s-list-item>
            <s-list-item>在庫を追跡しません。</s-list-item>
            <s-list-item>
              有効な状態で作成し、販売チャネルには公開しません。
            </s-list-item>
          </s-unordered-list>
        </s-stack>
        <s-button
          slot="primary-action"
          variant="primary"
          loading={busy}
          disabled={busy || !valid}
          onClick={() =>
            void submit(
              {
                intent: "generate",
                runId,
                title: parsedTitle ?? "",
                price: parsedPrice ?? "",
                currencyCode,
              },
              { method: "post" },
            )
          }
        >
          生成を実行
        </s-button>
        <s-button
          slot="secondary-actions"
          commandFor="confirm-product"
          command="--hide"
        >
          キャンセル
        </s-button>
      </s-modal>
    </>
  );
}

type StepState = {
  label: string;
  tone: "success" | "info" | "warning" | "critical" | "neutral";
};

/** Product creation and image processing are separate steps. */
function productSteps(
  status: string,
  active: boolean,
): { product: StepState; image: StepState } {
  const notYet: StepState = { label: "未処理", tone: "neutral" };
  const created: StepState = { label: "作成済み", tone: "success" };
  switch (status) {
    case "creating":
      return {
        product: active
          ? { label: "作成中", tone: "info" }
          : { label: "結果不明", tone: "warning" },
        image: notYet,
      };
    case "create_failed":
      return {
        product: { label: "失敗", tone: "critical" },
        image: { label: "対象外", tone: "neutral" },
      };
    case "media_processing":
      return {
        product: created,
        image: active
          ? { label: "処理中", tone: "info" }
          : { label: "確認できず", tone: "warning" },
      };
    case "media_failed":
      return { product: created, image: { label: "失敗", tone: "critical" } };
    case "media_timeout":
      return {
        product: created,
        image: { label: "時間内に確認できず", tone: "warning" },
      };
    case "completed":
      return {
        product: created,
        image: { label: "登録済み", tone: "success" },
      };
    default:
      return { product: notYet, image: notYet };
  }
}

function ProductRun({
  shop,
  job,
  result,
  items,
  conditions,
  message,
}: Pick<LoaderData, "shop" | "job" | "items" | "conditions"> & {
  result: NonNullable<LoaderData["result"]>;
  message?: string;
}) {
  const navigation = useNavigation();
  const active = job?.status === "pending" || job?.status === "running";
  const busy = active || navigation.state !== "idle";
  const item = items[0];
  const steps = productSteps(item?.status ?? "pending", active);
  const unknown = result.unknown + result.mediaProcessing;
  const state = runState({
    status: job?.status ?? null,
    error: job?.error ?? null,
    unknown,
  });
  const url =
    !active && item && !item.deletionStatus
      ? adminUrl("products", item.id)
      : null;
  const name = conditions?.title ?? item?.label ?? "テスト商品";
  const canResume = !busy && !!job?.error;
  const canReconcile = !busy && !job?.error && unknown > 0;

  return (
    <>
      <s-section>
        <div aria-live="polite">
          <s-stack gap="base">
            <RunHeading icon={state.icon} tone={state.tone} time={job?.at}>
              {active
                ? job?.status === "pending"
                  ? "商品の生成を待っています"
                  : "商品を生成しています"
                : state.tone === "success"
                  ? "商品の生成が完了しました"
                  : `商品の生成結果: ${state.label}`}
            </RunHeading>
            {message && <s-banner tone="critical">{message}</s-banner>}
            {job?.error && (
              <s-banner tone="critical">
                {jobMessages[job.error] ?? jobMessages.processing}
              </s-banner>
            )}
            {active && (
              <s-progress accessibilityLabel="商品生成の進捗" tone="auto" />
            )}
            <s-box padding="base" border="base" borderRadius="base">
              <s-stack gap="small-200">
                <s-heading>{name}</s-heading>
                {conditions?.price && conditions.currencyCode && (
                  <s-text>
                    {formatPrice(conditions.price, conditions.currencyCode)}
                  </s-text>
                )}
                <s-stack direction="inline" gap="base">
                  <s-text>
                    商品作成{" "}
                    <s-badge tone={steps.product.tone}>
                      {steps.product.label}
                    </s-badge>
                  </s-text>
                  <s-text>
                    画像{" "}
                    <s-badge tone={steps.image.tone}>
                      {steps.image.label}
                    </s-badge>
                  </s-text>
                  {item?.deletionStatus && (
                    <s-text>
                      削除状態{" "}
                      <s-badge tone="neutral">
                        {item.deletionStatus === "deleted" ||
                        item.deletionStatus === "absent"
                          ? "削除済み"
                          : "削除できない・未確認"}
                      </s-badge>
                    </s-text>
                  )}
                </s-stack>
                {url && (
                  <s-link href={url} target="_top">
                    Shopify管理画面で商品を開く
                  </s-link>
                )}
              </s-stack>
            </s-box>
            {result.rejection && (
              <s-paragraph>
                Shopifyが商品の作成を拒否しました。エラーコード{" "}
                {result.rejection.code ?? "—"}・項目{" "}
                {result.rejection.field ?? "—"}
              </s-paragraph>
            )}
            {!active && result.mediaTimeout > 0 && (
              <s-paragraph>画像は後から表示される場合があります。</s-paragraph>
            )}
            {(result.mediaFailed > 0 || result.mediaTimeout > 0) && (
              <s-paragraph>
                画像だけを登録し直す機能はありません。必要な場合は生成履歴から商品を削除して、生成し直してください。
              </s-paragraph>
            )}
          </s-stack>
        </div>
      </s-section>
      <Card heading="生成条件">
        <RunConditionRows
          conditions={conditions}
          total={result.total}
          shop={shop}
        />
      </Card>
      <Actions>
        {canResume && (
          <Form method="post">
            <input type="hidden" name="intent" value="resume" />
            <input type="hidden" name="runId" value={result.runId} />
            <s-button type="submit" variant="primary">
              処理を再開
            </s-button>
          </Form>
        )}
        {canReconcile && (
          <Form method="post">
            <input type="hidden" name="intent" value="reconcile" />
            <input type="hidden" name="runId" value={result.runId} />
            <s-button type="submit" variant="primary">
              Shopifyで実行結果を照合
            </s-button>
          </Form>
        )}
        <s-button
          href="/app/products"
          variant={canResume || canReconcile ? "secondary" : "primary"}
          disabled={busy}
        >
          新しく商品を生成
        </s-button>
        <s-button href="/app/history">生成履歴</s-button>
      </Actions>
    </>
  );
}

export default function Products() {
  const { shop, runId, currencyCode, result, job, items, conditions } =
    useLoaderData<typeof loader>();
  const message = useStoreActionData<{ message: string }>()?.message;
  const navigation = useNavigation();
  const { state: revalidationState, revalidate } = useRevalidator();
  const active = job?.status === "pending" || job?.status === "running";

  useEffect(() => {
    if (!active || revalidationState !== "idle" || navigation.state !== "idle")
      return;
    const timer = window.setTimeout(() => void revalidate(), 1500);
    return () => window.clearTimeout(timer);
  }, [active, navigation.state, revalidate, revalidationState]);

  return (
    <AppPage title="商品生成" icon={pageIcon("/app/products")}>
      {result ? (
        <ProductRun
          shop={shop}
          job={job}
          result={result}
          items={items}
          conditions={conditions}
          message={message}
        />
      ) : (
        <ProductForm
          shop={shop}
          runId={runId}
          currencyCode={currencyCode}
          message={message}
        />
      )}
    </AppPage>
  );
}
