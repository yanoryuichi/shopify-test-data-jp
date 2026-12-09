import { randomUUID } from "node:crypto";
import { useEffect, useRef, useState } from "react";
import {
  Form,
  data,
  redirect,
  useActionData,
  useLoaderData,
  useNavigation,
  useRevalidator,
  useSubmit,
  type LoaderFunctionArgs,
} from "react-router";
import * as v from "valibot";

import { RunTargets } from "../components/run-targets";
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
import { getRunTargets } from "../services/generated-targets.server";
import { summarizeProductRun } from "../services/product-generation.server";
import { getProductGenerationCurrency } from "../services/shopify/product-write.server";
import { authenticate } from "../shopify.server";
import { developmentStoreAction } from "../store-write-action.server";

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

export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, session } = await authenticate.admin(request);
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
  const [targets = []] = result?.total
    ? await getRunTargets(
        admin,
        session.shop,
        [{ runId: result.runId, kind: "products" }],
        { readLabels: !active },
      )
    : [];
  return data(
    {
      shop: session.shop,
      runId: randomUUID(),
      currencyCode: await readCurrency(admin),
      result: result?.total ? result : null,
      job: job && result ? { status: job.status, error: job.error } : null,
      targets,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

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

function formatPrice(amount: string, currencyCode: string) {
  try {
    return new Intl.NumberFormat("ja-JP", {
      style: "currency",
      currency: currencyCode,
    }).format(Number(amount));
  } catch {
    return `${amount} ${currencyCode}`;
  }
}

export default function Products() {
  const { shop, runId, currencyCode, result, job, targets } =
    useLoaderData<typeof loader>();
  const actionData = useActionData<{ message: string }>();
  const navigation = useNavigation();
  const { state: revalidationState, revalidate } = useRevalidator();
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
  const submitting = navigation.state !== "idle";
  const active = job?.status === "pending" || job?.status === "running";
  const busy = active || submitting;
  const message = actionData?.message;
  const resultRunId = result?.runId;
  const productNumber = result?.productId?.split("/").at(-1);

  // The dialog stays open on errors and closes once the run appears.
  useEffect(() => {
    if (resultRunId) modal.current?.hideOverlay?.();
  }, [resultRunId]);

  useEffect(() => {
    if (!active || revalidationState !== "idle" || navigation.state !== "idle")
      return;
    const timer = window.setTimeout(() => void revalidate(), 1500);
    return () => window.clearTimeout(timer);
  }, [active, navigation.state, revalidate, revalidationState]);

  return (
    <s-page heading="商品生成">
      <s-section heading="生成条件">
        {currencyCode ? (
          <s-stack gap="base">
            <s-paragraph>
              注文テスト用の商品を1件作成し、商品名の文字だけを描いた画像をメイン画像に設定します。詳しい商品情報は、作成後にShopify管理画面の商品ページで編集してください。
            </s-paragraph>
            <s-text-field
              label="商品名"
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
            <s-text-field
              label={`価格（${currencyCode}）`}
              details={`ストアの通貨で入力します。上限は${productPriceMax.toLocaleString("ja-JP")}です。`}
              value={price}
              error={
                price && !parsedPrice ? "価格を確認してください。" : undefined
              }
              onInput={(event) => setPrice(event.currentTarget.value)}
              disabled={busy}
            />
            <s-button
              commandFor="confirm-product"
              command="--show"
              disabled={busy || !valid}
            >
              内容を確認
            </s-button>
          </s-stack>
        ) : (
          <s-banner tone="critical">{accessMessage}</s-banner>
        )}
      </s-section>
      <s-modal ref={modal} id="confirm-product" heading="商品の生成内容を確認">
        <s-stack gap="base">
          {message && <s-banner tone="critical">{message}</s-banner>}
          <s-paragraph>対象ストア {shop}</s-paragraph>
          <s-paragraph>商品名 {parsedTitle}</s-paragraph>
          {parsedPrice && currencyCode && (
            <s-paragraph>
              価格 {formatPrice(parsedPrice, currencyCode)}
            </s-paragraph>
          )}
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
          loading={submitting}
          disabled={busy || !valid}
          onClick={() =>
            void submit(
              {
                intent: "generate",
                runId,
                title: parsedTitle ?? "",
                price: parsedPrice ?? "",
                currencyCode: currencyCode ?? "",
              },
              { method: "post" },
            )
          }
        >
          商品を生成
        </s-button>
        <s-button
          slot="secondary-actions"
          commandFor="confirm-product"
          command="--hide"
        >
          閉じる
        </s-button>
      </s-modal>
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
          <s-section heading={active ? "進捗" : "実行結果"}>
            <s-paragraph>
              {result.completed > 0 && "商品と画像を作成しました。"}
              {result.mediaProcessing > 0 &&
                (active
                  ? "商品を作成し、画像の処理を確認しています。"
                  : "商品を作成しましたが、画像の処理を確認できていません。")}
              {result.mediaFailed > 0 &&
                "商品を作成しましたが、Shopifyで画像の処理に失敗しました。"}
              {result.mediaTimeout > 0 &&
                "商品を作成しましたが、時間内に画像の処理を確認できませんでした。画像は後から表示される場合があります。"}
              {result.failed > 0 && "Shopifyが商品の作成を拒否しました。"}
              {result.unknown > 0 &&
                (active
                  ? "商品を作成しています。"
                  : "商品作成の結果を確認できませんでした。")}
              {result.pending > 0 && "商品はまだ作成していません。"}
            </s-paragraph>
            {result.rejection && (
              <s-paragraph>
                エラーコード {result.rejection.code ?? "—"}・項目{" "}
                {result.rejection.field ?? "—"}
              </s-paragraph>
            )}
            {targets.length > 0 && (
              <>
                <s-paragraph>作成した商品</s-paragraph>
                <RunTargets targets={targets} />
              </>
            )}
            {!active && productNumber && (
              <s-link
                href={`shopify://admin/products/${productNumber}`}
                target="_top"
              >
                Shopify管理画面で商品を開く
              </s-link>
            )}
            {(result.mediaFailed > 0 || result.mediaTimeout > 0) && (
              <s-paragraph>
                画像だけを登録し直す機能はありません。必要な場合は生成履歴から商品を削除して、生成し直してください。
              </s-paragraph>
            )}
            {!busy && job?.error && (
              <Form method="post">
                <input type="hidden" name="intent" value="resume" />
                <input type="hidden" name="runId" value={result.runId} />
                <s-button type="submit">処理を再開</s-button>
              </Form>
            )}
            {!busy &&
              !job?.error &&
              (result.unknown > 0 || result.mediaProcessing > 0) && (
                <Form method="post">
                  <input type="hidden" name="intent" value="reconcile" />
                  <input type="hidden" name="runId" value={result.runId} />
                  <s-button type="submit">Shopifyで実行結果を照合</s-button>
                </Form>
              )}
          </s-section>
        )}
      </div>
    </s-page>
  );
}
