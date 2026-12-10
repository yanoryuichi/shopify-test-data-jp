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

import {
  AttributeEditor,
  AttributeList,
  ExcludedMetafields,
  MetafieldEditor,
  MetafieldList,
  NoteField,
  NoteText,
  attributesReady,
  confirmedMetafields,
  metafieldRows as toMetafieldRows,
  metafieldsReady,
  useAttributeRows,
  type AttributeRow,
  type MetafieldRow,
} from "../components/order-inputs";
import { RunTargets } from "../components/run-targets";
import { customerRunIdSchema } from "../customer-generation";
import { currentSourceSearch } from "../order-duplication";
import {
  confirmMetafields,
  defaultInheritance,
  initialDuplicateInputs,
  orderAttributesSchema,
  orderNoteMaxLength,
  orderNoteSchema,
  sourceMetafieldsMax,
  type Inheritance,
} from "../order-inputs";
import {
  formatJstInput,
  formatJstLabel,
  parseJstInput,
} from "../order-processed-at";
import { getGeneratedCustomerIds } from "../db/generated-customers.server";
import {
  enqueueOrderJob,
  getGenerationJob,
  type GenerationJob,
} from "../db/generation-jobs.server";
import {
  orderShippingAddresses,
  restoreAddressList,
  type OrderLineItem,
  type OrderMetafield,
  type OrderShippingLine,
} from "../db/schema";
import { getRunTargets } from "../services/generated-targets.server";
import {
  getRecentOrderErrors,
  summarizeOrderRun,
} from "../services/order-generation.server";
import {
  getSourceOrder,
  sourceOrderIdSchema,
  type SourceOrder,
} from "../services/shopify/source-order.server";
import {
  getShippingMethods,
  shippingMethodIdSchema,
  type ShippingMethod,
} from "../services/shopify/shipping-methods.server";
import { authenticate } from "../shopify.server";
import { developmentStoreAction } from "../store-write-action.server";
import type { action as searchAction } from "./app.orders_.customers";
import type { loader as shippingLoader } from "./app.orders_.shipping";
import type { action as sourceSearchAction } from "./app.orders_.source";

export { headers } from "../app-page.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

const orderCounts = ["1", "2", "3", "4", "5"] as const;
const countSchema = v.pipe(v.picklist(orderCounts), v.transform(Number));
const shippingAddressSchema = v.optional(
  v.picklist(["", ...orderShippingAddresses]),
  "",
);
const jsonInput = (value: FormDataEntryValue | null | undefined) => {
  try {
    return JSON.parse(typeof value === "string" && value ? value : "[]");
  } catch {
    return null;
  }
};
const tagsInputSchema = v.array(v.string());
const metafieldsInputSchema = v.pipe(
  v.array(
    v.object({
      namespace: v.string(),
      key: v.string(),
      type: v.string(),
      value: v.string(),
    }),
  ),
  v.maxLength(sourceMetafieldsMax),
);

const shippingAddressLabels = {
  customer: "テスト顧客の住所",
  generated: "注文ごとに架空の住所を生成（テスト用・配送不可）",
} as const;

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
          ? {
              status: job.status,
              error: job.error,
              processedAt: job.processedAt?.toISOString() ?? null,
              customAttributes: job.customAttributes ?? [],
              note: job.note,
              tags: job.tags ?? [],
              // Names only: the values were shown when the user confirmed.
              metafields: (job.metafields ?? []).map(
                ({ namespace, key }) => `${namespace}.${key}`,
              ),
              customAttributesErased: job.customAttributesErased,
              shippingAddress: job.shippingAddress,
              shippingLine: job.shippingLine,
              // Orders may have replaced it and it was not set back yet.
              addressRestorePending: restoreAddressList(
                job.restoreAddress,
              ).some(
                ({ addressId, restored }) => !!addressId && restored === false,
              ),
            }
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
  async ({ request }, { admin, session }) => {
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
      const processedInput = String(form?.get("processedAt") ?? "");
      const processedAt = processedInput
        ? parseJstInput(processedInput)
        : undefined;
      if (processedAt === null) {
        return Response.json(
          { message: "注文日時を正しく指定してください。" },
          { status: 400 },
        );
      }
      if (processedAt && processedAt.getTime() > Date.now()) {
        return Response.json(
          { message: "未来の注文日時は指定できません。" },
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
      // The final values the user confirmed, not those of a source order.
      const attributes = v.safeParse(
        orderAttributesSchema,
        jsonInput(form?.get("customAttributes")),
      );
      const note = v.safeParse(orderNoteSchema, form?.get("note") ?? "");
      if (!attributes.success || !note.success) {
        return Response.json(
          { message: "追加の詳細・注文メモを正しく入力してください。" },
          { status: 400 },
        );
      }
      const source = form?.get("sourceOrderId");
      const inheritTags = form?.get("inheritTags") === "true";
      const confirmedTags = v.safeParse(
        tagsInputSchema,
        jsonInput(form?.get("tags")),
      );
      if (!confirmedTags.success || (inheritTags && !source)) {
        return Response.json(
          { message: "引き継ぐタグを確認できませんでした。" },
          { status: 400 },
        );
      }
      const inheritMetafields = form?.get("inheritMetafields") === "true";
      const confirmedMetafields = v.safeParse(
        metafieldsInputSchema,
        jsonInput(form?.get("metafields")),
      );
      if (!confirmedMetafields.success || (inheritMetafields && !source)) {
        return Response.json(
          { message: "引き継ぐメタフィールドを確認できませんでした。" },
          { status: 400 },
        );
      }
      const shippingAddress = v.safeParse(
        shippingAddressSchema,
        form?.get("shippingAddress") ?? undefined,
      );
      const methodInput = String(form?.get("shippingMethodId") ?? "");
      const methodId = v.safeParse(shippingMethodIdSchema, methodInput);
      if (!shippingAddress.success || (methodInput && !methodId.success)) {
        return Response.json(
          { message: "配送先・配送方法を正しく指定してください。" },
          { status: 400 },
        );
      }
      if (source && (shippingAddress.output || methodInput)) {
        return Response.json(
          {
            message:
              "注文番号から複製する場合は、配送先・配送方法を指定できません。",
          },
          { status: 400 },
        );
      }
      let shippingLine: OrderShippingLine | undefined;
      if (methodId.success) {
        // The rate is read again here, never taken from the client.
        let methods: ShippingMethod[];
        try {
          methods = await getShippingMethods(admin);
        } catch (error) {
          if (error instanceof Response && error.status !== 403) throw error;
          return Response.json(
            {
              message:
                "配送設定を取得できませんでした。時間をおいて再度お試しください。",
            },
            { status: 503 },
          );
        }
        const method = methods.find(({ id }) => id === methodId.output);
        if (!method) {
          return Response.json(
            {
              message:
                "指定した配送方法はストアの配送設定にありません。選び直してください。",
            },
            { status: 400 },
          );
        }
        const { title, amount, currencyCode } = method;
        shippingLine = { title, amount, currencyCode };
      }
      let lineItems: OrderLineItem[] | undefined;
      let tags: string[] | undefined;
      let metafields: OrderMetafield[] | undefined;
      if (source) {
        // The line items are read again here, never taken from the client.
        const sourceId = v.safeParse(sourceOrderIdSchema, source);
        let order: SourceOrder | null = null;
        try {
          if (sourceId.success)
            order = await getSourceOrder(admin, sourceId.output);
        } catch (error) {
          if (error instanceof Response && error.status !== 403) throw error;
          return Response.json(
            {
              message:
                "複製元の注文を取得できませんでした。時間をおいて再度お試しください。",
            },
            { status: 503 },
          );
        }
        if (!order?.items.length) {
          return Response.json(
            {
              message:
                "複製元の注文に複製できる明細がありません。注文番号を検索し直してください。",
            },
            { status: 400 },
          );
        }
        lineItems = order.items.map(({ variantId, quantity }) => ({
          variantId,
          quantity,
        }));
        if (inheritTags) {
          // Tags are read again here; they must be those the user confirmed.
          if (
            JSON.stringify(order.tags) !== JSON.stringify(confirmedTags.output)
          ) {
            return Response.json(
              {
                message:
                  "複製元の注文のタグが変更されました。注文番号を検索し直してください。",
              },
              { status: 409 },
            );
          }
          if (order.tags.length) tags = order.tags;
        }
        if (inheritMetafields) {
          // Read again here. Only values of editable types may differ, and
          // metafields may be left out; nothing may be added.
          const checked = confirmMetafields(
            order.metafields,
            confirmedMetafields.output,
          );
          if (checked.problem === "changed") {
            return Response.json(
              {
                message:
                  "複製元の注文のメタフィールドが変更されました。注文番号を検索し直してください。",
              },
              { status: 409 },
            );
          }
          if (checked.problem) {
            return Response.json(
              { message: "メタフィールドの値を正しく入力してください。" },
              { status: 400 },
            );
          }
          if (checked.metafields.length) metafields = checked.metafields;
        }
      }
      enqueueOrderJob(session.shop, id.output, {
        mode: intent,
        count: count.output,
        customerId,
        lineItems,
        processedAt,
        customAttributes: attributes.output.length
          ? attributes.output
          : undefined,
        note: note.output.trim() ? note.output : undefined,
        tags,
        metafields,
        shippingAddress: shippingAddress.output || undefined,
        shippingLine,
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
  customer_address:
    "テスト顧客に住所が登録されていないため、処理を停止しました。配送先を変える場合は、新しく注文を生成してください。",
  address_restore:
    "テスト顧客の既定の住所を元に戻せませんでした。処理を再開すると、元に戻す処理を再試行します。",
  missing_variant:
    "利用できる商品バリエーションがありません。商品生成でテスト商品を作成するか、Shopify管理画面で商品を用意してください。",
  processing: "処理を続行できませんでした。記録済みの進捗から再開できます。",
  throttled:
    "Shopify APIの利用制限に達しました。しばらく待ってから再開してください。",
  uninstalled: "アプリのアンインストールにより処理を停止しました。",
};

const hours = Array.from({ length: 24 }, (_, value) =>
  String(value).padStart(2, "0"),
);
const minutes = Array.from({ length: 60 }, (_, value) =>
  String(value).padStart(2, "0"),
);

const formatPrice = (amount: string, currency: string) =>
  new Intl.NumberFormat("ja-JP", { style: "currency", currency }).format(
    Number(amount),
  );

const formatShippingLine = ({
  title,
  amount,
  currencyCode,
}: OrderShippingLine) =>
  `${title}（${formatPrice(amount, currencyCode)}、ストア設定の料金）`;

function SourceOrderSummary({ order }: { order: SourceOrder }) {
  const { giftCards, missingVariants } = order.excluded;
  return (
    <s-stack gap="small-200">
      <s-paragraph>
        複製元 {order.name}
        {order.test ? "（テスト注文）" : "（通常注文）"}
      </s-paragraph>
      {order.items.length > 0 && (
        <>
          <s-unordered-list>
            {order.items.map((item, index) => (
              <s-list-item key={index}>
                {item.label} × {item.quantity}（単価{" "}
                {formatPrice(item.unitPrice, order.currencyCode)}）
              </s-list-item>
            ))}
          </s-unordered-list>
          <s-paragraph>
            商品小計 {formatPrice(order.subtotal, order.currencyCode)}
            （現在の商品価格。税・送料・割引を含みません）
          </s-paragraph>
        </>
      )}
      {(giftCards > 0 || missingVariants > 0) && (
        <s-banner tone="warning">
          次の明細は複製しません。
          {giftCards > 0 && ` ギフトカード ${giftCards}件。`}
          {missingVariants > 0 &&
            ` 商品バリエーションが存在しない明細（削除された商品、カスタム明細など） ${missingVariants}件。`}
        </s-banner>
      )}
      {order.tooMany && (
        <s-banner tone="critical">
          明細が100件を超える注文は複製できません。
        </s-banner>
      )}
      {!order.tooMany && order.items.length === 0 && (
        <s-banner tone="critical">
          この注文には複製できる明細がありません。
        </s-banner>
      )}
    </s-stack>
  );
}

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
  const [timing, setTiming] = useState<"now" | "custom">("now");
  const [processedDate, setProcessedDate] = useState("");
  const [processedHour, setProcessedHour] = useState("12");
  const [processedMinute, setProcessedMinute] = useState("00");
  const processedInput =
    timing === "custom" && processedDate
      ? `${processedDate}T${processedHour}:${processedMinute}`
      : "";
  const processedAt = processedInput ? parseJstInput(processedInput) : null;
  const now = new Date();
  const futureProcessedAt = !!processedAt && processedAt > now;
  const processedReady =
    timing === "now" || (!!processedAt && !futureProcessedAt);
  const [mode, setMode] = useState<"default" | "duplicate">("default");
  const [orderNumber, setOrderNumber] = useState("");
  const sourceSearch = useFetcher<typeof sourceSearchAction>();
  const sourceSearching = sourceSearch.state !== "idle";
  const [searchedNumber, setSearchedNumber] = useState<string | null>(null);
  // Only a search for the number now in the field counts; a failed one clears it.
  const sourceResult = currentSourceSearch(
    sourceSearch.data,
    searchedNumber,
    orderNumber,
    sourceSearching,
  );
  const sourceOrder =
    mode === "duplicate" ? (sourceResult?.order ?? null) : null;
  const makeRows = useAttributeRows();
  const [attributeRows, setAttributeRows] = useState<AttributeRow[]>([]);
  const [note, setNote] = useState("");
  const [metafieldRows, setMetafieldRows] = useState<MetafieldRow[]>([]);
  const [inherit, setInherit] = useState<Inheritance>(defaultInheritance);
  // The choices and inputs start over whenever another source order is
  // found, or duplicating starts again. Edits for the same source are kept.
  const [initializedSource, setInitializedSource] = useState<string | null>(
    null,
  );
  if (sourceOrder && sourceOrder.id !== initializedSource) {
    const initial = initialDuplicateInputs(sourceOrder);
    setInitializedSource(sourceOrder.id);
    setInherit(initial.inherit);
    setAttributeRows(makeRows(initial.attributes));
    setNote(initial.note);
    setMetafieldRows(toMetafieldRows(sourceOrder.metafields));
  }
  const inheritedTags = sourceOrder && inherit.tags ? sourceOrder.tags : [];
  const metafieldChoices =
    sourceOrder && inherit.metafields
      ? confirmedMetafields(sourceOrder.metafields, metafieldRows)
      : { copied: [], excluded: [] };
  const inheritedMetafields = metafieldChoices.copied;
  const confirmedAttributes = attributeRows.map(({ key, value }) => ({
    key: key.trim(),
    value,
  }));
  const inputsReady =
    attributesReady(attributeRows) &&
    note.length <= orderNoteMaxLength &&
    (!sourceOrder ||
      !inherit.metafields ||
      metafieldsReady(sourceOrder.metafields, metafieldRows));
  const [shippingAddress, setShippingAddress] = useState<
    "" | keyof typeof shippingAddressLabels
  >("");
  const [shippingMethodId, setShippingMethodId] = useState("");
  const shipping = useFetcher<typeof shippingLoader>();
  const shippingLoading = shipping.state !== "idle";
  const shippingMethods = shipping.data?.methods ?? [];
  const shippingMethod =
    shippingMethods.find(({ id }) => id === shippingMethodId) ?? null;
  const shippingReady = !shippingMethodId || !!shippingMethod;
  const ready =
    (mode === "default" ? shippingReady : !!sourceOrder?.items.length) &&
    processedReady &&
    inputsReady;
  const loadShipping = shipping.load;
  useEffect(() => {
    void loadShipping("/app/orders/shipping");
  }, [loadShipping]);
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
          <s-select
            label="注文日時"
            value={timing}
            disabled={busy}
            onChange={(event) =>
              setTiming(
                event.currentTarget.value === "custom" ? "custom" : "now",
              )
            }
          >
            <s-option value="now">指定しない（注文生成時の日時）</s-option>
            <s-option value="custom">過去の日時を指定（日本時間）</s-option>
          </s-select>
          {timing === "custom" && (
            <>
              <s-date-field
                label="注文日"
                details="日本時間で指定します。未来の日時は指定できません。生成する全件に同じ日時を設定します。"
                value={processedDate}
                allow={`--${formatJstInput(now).slice(0, 10)}`}
                disabled={busy}
                onChange={(event) =>
                  setProcessedDate(event.currentTarget.value)
                }
              />
              <s-grid gridTemplateColumns="1fr 1fr" gap="base">
                <s-select
                  label="時"
                  value={processedHour}
                  disabled={busy}
                  onChange={(event) =>
                    setProcessedHour(event.currentTarget.value)
                  }
                >
                  {hours.map((value) => (
                    <s-option key={value} value={value}>
                      {value}時
                    </s-option>
                  ))}
                </s-select>
                <s-select
                  label="分"
                  value={processedMinute}
                  disabled={busy}
                  onChange={(event) =>
                    setProcessedMinute(event.currentTarget.value)
                  }
                >
                  {minutes.map((value) => (
                    <s-option key={value} value={value}>
                      {value}分
                    </s-option>
                  ))}
                </s-select>
              </s-grid>
              <div aria-live="polite">
                {futureProcessedAt && (
                  <s-banner tone="critical">
                    未来の日時は指定できません。
                  </s-banner>
                )}
                {processedInput && !processedAt && (
                  <s-banner tone="critical">
                    注文日時を正しく指定してください。
                  </s-banner>
                )}
              </div>
            </>
          )}
          <s-select
            label="商品構成"
            value={mode}
            disabled={busy}
            onChange={(event) => {
              setMode(
                event.currentTarget.value === "duplicate"
                  ? "duplicate"
                  : "default",
              );
              // Each mode starts from its own initial inputs.
              setAttributeRows([]);
              setNote("");
              setInitializedSource(null);
            }}
          >
            <s-option value="default">既存の商品1点（自動で選択）</s-option>
            <s-option value="duplicate">注文番号から複製</s-option>
          </s-select>
          {mode === "duplicate" && (
            <>
              <s-text-field
                label="複製元の注文番号"
                details="このストアの通常注文・テスト注文を検索します。作成から60日以内の注文が対象です。商品バリエーションと数量を引き継ぎ、追加の詳細・注文メモ・タグ・メタフィールドは選んで引き継げます。顧客情報・配送先・割引・送料・決済や配送の状態は複製しません。"
                placeholder="#1001"
                value={orderNumber}
                disabled={busy}
                onInput={(event) => setOrderNumber(event.currentTarget.value)}
              />
              <s-button
                type="button"
                loading={sourceSearching}
                disabled={busy || sourceSearching}
                onClick={() => {
                  setSearchedNumber(orderNumber.trim());
                  void sourceSearch.submit(
                    { orderNumber },
                    { method: "post", action: "/app/orders/source" },
                  );
                }}
              >
                注文を検索
              </s-button>
              <div aria-live="polite">
                {sourceResult?.message && (
                  <s-banner tone="critical">{sourceResult.message}</s-banner>
                )}
                {sourceOrder && <SourceOrderSummary order={sourceOrder} />}
              </div>
            </>
          )}
          {mode === "default" && (
            <>
              <s-select
                label="配送先"
                details="生成する住所には「テスト用・配送不可」と記載し、番地は含めません。生成した住所はテスト顧客の住所録にも追加されます。既定の住所は実行の最後に元に戻します。"
                value={shippingAddress}
                disabled={busy}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setShippingAddress(
                    value === "customer" || value === "generated" ? value : "",
                  );
                }}
              >
                <s-option value="">指定しない</s-option>
                <s-option value="customer">
                  {shippingAddressLabels.customer}
                </s-option>
                <s-option value="generated">
                  {shippingAddressLabels.generated}
                </s-option>
              </s-select>
              <s-select
                label="配送方法"
                details="ストアの配送設定にある、日本向けの固定料金の配送方法から選びます。条件付きの料金や市場別の設定により、実際のチェックアウトの送料とは異なる場合があります。"
                value={shippingMethod ? shippingMethodId : ""}
                disabled={busy || shippingLoading}
                onChange={(event) =>
                  setShippingMethodId(event.currentTarget.value)
                }
              >
                <s-option value="">指定しない（送料なし）</s-option>
                {shippingMethods.map((method) => (
                  <s-option key={method.id} value={method.id}>
                    {formatShippingLine(method)}
                  </s-option>
                ))}
              </s-select>
              <div aria-live="polite">
                {shipping.data?.message && (
                  <s-banner tone="critical">{shipping.data.message}</s-banner>
                )}
                {shipping.data &&
                  !shipping.data.message &&
                  shippingMethods.length === 0 && (
                    <s-paragraph>
                      選べる配送方法がありません。Shopify管理画面の配送設定で、日本向けの固定料金を設定してください。
                    </s-paragraph>
                  )}
              </div>
              <s-button
                type="button"
                loading={shippingLoading}
                disabled={busy || shippingLoading}
                onClick={() => void loadShipping("/app/orders/shipping")}
              >
                配送設定を再読み込み
              </s-button>
            </>
          )}
          {sourceOrder && sourceOrder.items.length > 0 && (
            <s-stack gap="small-200">
              <s-heading>複製元から引き継ぐ項目</s-heading>
              <s-checkbox
                label="商品バリエーション・数量（必須）"
                checked
                disabled
              />
              <s-checkbox
                label="追加の詳細"
                details={`複製元 ${sourceOrder.attributes.length}件。オフにすると空の一覧から入力できます。`}
                checked={inherit.attributes}
                disabled={busy}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setInherit((current) => ({
                    ...current,
                    attributes: checked,
                  }));
                  setAttributeRows(
                    checked ? makeRows(sourceOrder.attributes) : [],
                  );
                }}
              />
              <s-checkbox
                label="注文メモ"
                details={
                  sourceOrder.note
                    ? "オフにすると空欄から入力できます。"
                    : "複製元に注文メモはありません。"
                }
                checked={inherit.note}
                disabled={busy}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setInherit((current) => ({ ...current, note: checked }));
                  setNote(checked ? sourceOrder.note : "");
                }}
              />
              <s-checkbox
                label="タグ"
                details={
                  sourceOrder.tags.length
                    ? `引き継げるタグ: ${sourceOrder.tags.join(", ")}`
                    : "引き継げるタグはありません。"
                }
                checked={inherit.tags}
                disabled={busy}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setInherit((current) => ({ ...current, tags: checked }));
                }}
              />
              {inherit.tags && sourceOrder.tags.length > 0 && (
                <s-banner tone="warning">
                  タグを引き継ぐと、そのタグを条件とするShopify
                  Flowのワークフローや外部アプリの処理が実行される可能性があります。
                </s-banner>
              )}
              {sourceOrder.excludedTags.length > 0 && (
                <s-paragraph>
                  引き継がないタグ: {sourceOrder.excludedTags.join(", ")}
                  （このアプリが作成した注文の照合・削除に使う管理用タグのため。生成する注文には新しい管理用タグを付けます）
                </s-paragraph>
              )}
              <s-checkbox
                label="メタフィールド"
                details={
                  sourceOrder.tooManyMetafields
                    ? "複製元のメタフィールドが多すぎるため引き継げません。"
                    : sourceOrder.metafields.length
                      ? `引き継げるメタフィールド ${sourceOrder.metafields.length}件。オンにすると値を編集したり、個別に引き継がないことを選べます。`
                      : "引き継げるメタフィールドはありません。"
                }
                checked={inherit.metafields}
                disabled={busy || sourceOrder.tooManyMetafields}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setInherit((current) => ({
                    ...current,
                    metafields: checked,
                  }));
                  setMetafieldRows(toMetafieldRows(sourceOrder.metafields));
                }}
              />
              {inherit.metafields && sourceOrder.metafields.length > 0 && (
                <>
                  <s-banner tone="warning">
                    メタフィールドを引き継ぐと、その値を条件とするShopify
                    Flowのワークフローや外部アプリの処理が実行される可能性があります。実在する個人情報を含むメタフィールドは引き継がず、入力欄にも実在する個人情報（氏名・住所・電話番号・メールアドレスなど）を入力しないでください。
                  </s-banner>
                  <MetafieldEditor
                    metafields={sourceOrder.metafields}
                    rows={metafieldRows}
                    onChange={setMetafieldRows}
                    disabled={busy}
                  />
                </>
              )}
              <ExcludedMetafields
                excluded={sourceOrder.excludedMetafields}
                tooMany={sourceOrder.tooManyMetafields}
              />
            </s-stack>
          )}
          {(mode === "default" || !!sourceOrder?.items.length) && (
            <>
              <s-banner tone="info">
                追加の詳細・注文メモには、実在する個人情報（氏名・住所・電話番号・メールアドレスなど）を入力・引き継ぎしないでください。
              </s-banner>
              <AttributeEditor
                rows={attributeRows}
                onChange={setAttributeRows}
                makeRows={makeRows}
                disabled={busy}
              />
              <NoteField value={note} onChange={setNote} disabled={busy} />
            </>
          )}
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
            <s-option value="auto">指定しない（注文ごとに自動で選択）</s-option>
            {options.map(({ id, label }) => (
              <s-option key={id} value={id}>
                {label}
              </s-option>
            ))}
          </s-select>
          <s-button
            commandFor="confirm-orders"
            command="--show"
            disabled={busy || !ready}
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
            注文日時{" "}
            {processedAt
              ? `${formatJstLabel(processedAt)}（全件同じ日時）`
              : "指定なし（注文生成時の日時）"}
          </s-paragraph>
          <s-paragraph>
            テスト顧客 {customer?.label ?? "自動で選択（注文ごとに別の顧客）"}
          </s-paragraph>
          {mode === "duplicate" && sourceOrder ? (
            <>
              <SourceOrderSummary order={sourceOrder} />
              <s-paragraph>
                引き継ぐタグ{" "}
                {inheritedTags.length
                  ? inheritedTags.join(", ")
                  : inherit.tags
                    ? "なし"
                    : "引き継がない"}
              </s-paragraph>
              {inheritedTags.length > 0 && (
                <s-banner tone="warning">
                  タグを条件とするShopify
                  Flowのワークフローや外部アプリの処理が実行される可能性があります。
                </s-banner>
              )}
              {sourceOrder.excludedTags.length > 0 && (
                <s-paragraph>
                  引き継がないタグ {sourceOrder.excludedTags.join(", ")}
                  （このアプリの管理用タグ）
                </s-paragraph>
              )}
              {inheritedMetafields.length > 0 ? (
                <>
                  <s-paragraph>
                    引き継ぐメタフィールド（全件同じ、
                    {inheritedMetafields.length}件）
                  </s-paragraph>
                  <MetafieldList metafields={inheritedMetafields} />
                  <s-banner tone="warning">
                    メタフィールドの値を条件とするShopify
                    Flowのワークフローや外部アプリの処理が実行される可能性があります。実在する個人情報が含まれていないことを確認してください。
                  </s-banner>
                </>
              ) : (
                <s-paragraph>
                  引き継ぐメタフィールド{" "}
                  {inherit.metafields ? "なし" : "引き継がない"}
                </s-paragraph>
              )}
              {metafieldChoices.excluded.length > 0 && (
                <s-paragraph>
                  引き継がないことを選んだメタフィールド{" "}
                  {metafieldChoices.excluded
                    .map(({ namespace, key }) => `${namespace}.${key}`)
                    .join(", ")}
                </s-paragraph>
              )}
              <ExcludedMetafields
                excluded={sourceOrder.excludedMetafields}
                tooMany={sourceOrder.tooManyMetafields}
              />
              <s-paragraph>
                各注文に、複製元の商品バリエーションと数量を現在の商品価格で設定したテスト注文を作成します。元注文の顧客情報・配送先・割引・送料・決済や配送の状態は複製しません。
              </s-paragraph>
            </>
          ) : (
            <>
              <s-paragraph>
                配送先{" "}
                {shippingAddress
                  ? shippingAddressLabels[shippingAddress]
                  : "指定なし"}
              </s-paragraph>
              <s-paragraph>
                配送方法{" "}
                {shippingMethod
                  ? `${formatShippingLine(shippingMethod)}（全件同じ）`
                  : "指定なし（送料なし）"}
              </s-paragraph>
              <s-paragraph>
                既存の商品バリエーションを使い、1注文につき商品1点のテスト注文を作成します。
              </s-paragraph>
            </>
          )}
          {confirmedAttributes.length > 0 ? (
            <>
              <s-paragraph>追加の詳細（全件同じ）</s-paragraph>
              <AttributeList attributes={confirmedAttributes} />
            </>
          ) : (
            <s-paragraph>追加の詳細 なし</s-paragraph>
          )}
          <s-paragraph>
            {note.trim() ? "注文メモ（全件同じ）" : "注文メモ なし"}
          </s-paragraph>
          {note.trim() && <NoteText note={note} />}
        </s-stack>
        <s-button
          slot="primary-action"
          variant="primary"
          loading={submitting}
          disabled={busy || !ready}
          onClick={() =>
            void submit(
              {
                intent: "generate",
                runId,
                count,
                customerId: customer?.id ?? "",
                sourceOrderId: sourceOrder?.id ?? "",
                processedAt: processedAt ? processedInput : "",
                customAttributes: JSON.stringify(confirmedAttributes),
                note,
                inheritTags: sourceOrder && inherit.tags ? "true" : "",
                tags: JSON.stringify(inheritedTags),
                inheritMetafields:
                  sourceOrder && inherit.metafields ? "true" : "",
                metafields: JSON.stringify(
                  inheritedMetafields.map(
                    ({ namespace, key, type, value }) => ({
                      namespace,
                      key,
                      type,
                      value,
                    }),
                  ),
                ),
                shippingAddress: mode === "default" ? shippingAddress : "",
                shippingMethodId:
                  mode === "default" && shippingMethod ? shippingMethodId : "",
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
            {job?.processedAt && (
              <s-paragraph>
                注文日時 {formatJstLabel(new Date(job.processedAt))}
              </s-paragraph>
            )}
            {job?.shippingAddress && (
              <s-paragraph>
                配送先 {shippingAddressLabels[job.shippingAddress]}
              </s-paragraph>
            )}
            {job?.shippingLine && (
              <s-paragraph>
                配送方法 {formatShippingLine(job.shippingLine)}
              </s-paragraph>
            )}
            {job && job.customAttributes.length > 0 && (
              <>
                <s-paragraph>追加の詳細</s-paragraph>
                <AttributeList attributes={job.customAttributes} />
              </>
            )}
            {job?.note && (
              <>
                <s-paragraph>注文メモ</s-paragraph>
                <NoteText note={job.note} />
              </>
            )}
            {job && job.tags.length > 0 && (
              <s-paragraph>引き継いだタグ {job.tags.join(", ")}</s-paragraph>
            )}
            {job && job.metafields.length > 0 && (
              <s-paragraph>
                引き継いだメタフィールド {job.metafields.join(", ")}
              </s-paragraph>
            )}
            {!active &&
              job?.addressRestorePending &&
              job.error !== "address_restore" && (
                <s-banner tone="warning">
                  テスト顧客の既定の住所を元に戻せていません。処理を再開すると、元に戻す処理を再試行します。
                </s-banner>
              )}
            {job?.customAttributesErased && (
              <s-banner tone="warning">
                アプリのアンインストールにより、この実行の追加の詳細・注文メモ・引き継いだタグ・メタフィールドを消去しました。未作成の注文は再開できません。
              </s-banner>
            )}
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
            {!busy &&
              ((job?.error && !job.customAttributesErased) ||
                (!job?.error && result.unknown > 0)) && (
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
