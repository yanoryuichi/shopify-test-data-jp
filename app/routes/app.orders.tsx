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
import {
  AddProductsButton,
  ChosenLinesTable,
  NormalProductWarning,
  OrderLinesEditor,
} from "../components/order-products";
import {
  RunConditionRows,
  formatPrice,
  formatShippingLine,
  shippingAddressLabels,
} from "../components/run-conditions";
import {
  Actions,
  Card,
  ConditionRow,
  FormRow,
  FormRows,
  Metrics,
  ProgressPanel,
  RunHeading,
  RunItemsTable,
} from "../components/run-view";
import { customerRunIdSchema } from "../customer-generation";
import { getGeneratedProductIds } from "../db/generated-products.server";
import {
  checkConfirmedLines,
  confirmedLines,
  confirmedLinesSchema,
  needsShippingAddress,
  orderLinesMax,
  orderLinesReady,
  orderQuantityMax,
  variantLabel,
  type OrderLine,
} from "../order-products";
import { readOrderVariants } from "../services/shopify/order-products.server";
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
import { isTestCustomer } from "../db/test-customers.server";
import {
  enqueueOrderJob,
  getGenerationJob,
  type GenerationJob,
} from "../db/generation-jobs.server";
import {
  orderShippingAddresses,
  type OrderLineItem,
  type OrderMetafield,
  type OrderShippingLine,
} from "../db/schema";
import { describeRunJob, getRunItems } from "../services/run-details.server";
import { runProgress, runState } from "../run-status";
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
import { AppPage } from "../components/app-page";
import { pageIcon } from "../app-pages";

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

export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, session } = await authenticate.admin(request);
  const id = v.safeParse(
    customerRunIdSchema,
    new URL(request.url).searchParams.get("runId"),
  );
  const job = id.success ? getGenerationJob(session.shop, id.output) : null;
  const orderJob = job?.kind === "orders" ? job : null;
  const active =
    orderJob?.status === "pending" || orderJob?.status === "running";
  // Names are read only once the run stopped, not on every poll.
  const items = orderJob
    ? await getRunItems(
        active ? null : admin,
        session.shop,
        orderJob.runId,
        "orders",
      )
    : [];
  const conditions = describeRunJob(orderJob);
  return data(
    {
      items,
      shop: session.shop,
      runId: randomUUID(),
      job: orderJob
        ? {
            status: orderJob.status,
            at: orderJob.queuedAt.toISOString(),
            error: orderJob.error,
            conditions: conditions?.kind === "orders" ? conditions : null,
          }
        : null,
      result: orderJob ? summarizeOrderRun(session.shop, orderJob.runId) : null,
      recentErrors: orderJob
        ? getRecentOrderErrors(session.shop, orderJob.runId)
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
      // Generated customers or registered existing ones; never others.
      if (
        customerId &&
        !getGeneratedCustomerIds(session.shop).includes(customerId) &&
        !isTestCustomer(session.shop, customerId)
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
      // A copied order may get a shipping address, never a shipping method.
      if (source && methodInput) {
        return Response.json(
          {
            message: "注文番号から複製する場合は、配送方法を指定できません。",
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
      let currencyCode: string | undefined;
      let tags: string[] | undefined;
      let metafields: OrderMetafield[] | undefined;
      if (!source) {
        // New orders use the variants the user chose; none is picked here.
        const lines = v.safeParse(
          confirmedLinesSchema,
          jsonInput(form?.get("lineItems")),
        );
        if (!lines.success) {
          return Response.json(
            {
              message: `商品バリエーションを1〜${orderLinesMax}行選び、数量を1〜${orderQuantityMax}の整数で指定してください。通貨の異なる商品は同じ注文に含められません。`,
            },
            { status: 400 },
          );
        }
        // Read again here: the variants must exist in this store at the
        // confirmed price and be the same kind of product.
        let current: Awaited<ReturnType<typeof readOrderVariants>>;
        try {
          current = await readOrderVariants(
            admin,
            lines.output.map(({ variantId }) => variantId),
            getGeneratedProductIds(session.shop),
          );
        } catch (error) {
          if (error instanceof Response && error.status !== 403) throw error;
          return Response.json(
            {
              message:
                "商品を確認できませんでした。時間をおいて再度お試しください。",
            },
            { status: 503 },
          );
        }
        const checked = checkConfirmedLines(lines.output, current.variants);
        if (checked.problem) {
          return Response.json(
            {
              message:
                checked.problem === "unavailable"
                  ? "選んだ商品バリエーションの一部が見つかりません。削除された可能性があります。商品を選び直してください。"
                  : checked.problem === "price"
                    ? "選んだ商品の価格が変更されました。商品を削除して追加し直し、確認し直してください。"
                    : checked.problem === "kind"
                      ? "選んだ商品のテスト商品・通常商品の区分が変わりました。商品を削除して追加し直し、確認し直してください。"
                      : checked.problem === "shipping"
                        ? "選んだ商品の配送の要否の設定が変更されました。商品を削除して追加し直し、確認し直してください。"
                        : "ストアの通貨が確認時から変わりました。商品を削除して追加し直し、確認し直してください。",
            },
            { status: 409 },
          );
        }
        lineItems = checked.lineItems;
        // The currency the prices were confirmed in, checked above.
        currencyCode = lines.output[0].currencyCode;
      }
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
        lineItems = order.items.map(
          ({ variantId, quantity, requiresShipping }) => ({
            variantId,
            quantity,
            requiresShipping,
          }),
        );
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
      // Checked with the line items read again here.
      if (
        lineItems &&
        needsShippingAddress(lineItems) &&
        !shippingAddress.output
      ) {
        return Response.json(
          {
            message:
              "配送が必要な商品が含まれるため、配送先を指定してください。",
          },
          { status: 400 },
        );
      }
      enqueueOrderJob(session.shop, id.output, {
        mode: intent,
        count: count.output,
        customerId,
        lineItems,
        lineItemSource: source ? "duplicate" : "selected",
        currencyCode,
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
  line_item_unavailable:
    "指定した商品バリエーションの一部が削除されたか、利用できなくなったため、処理を停止しました。別の商品には置き換えません。商品を選び直す場合は、新しく注文を生成してください。",
  line_item_changed:
    "指定した商品の価格、テスト商品・通常商品の区分、配送の要否の設定、またはストアの通貨が確認時から変わったため、処理を停止しました。確認時と同じ条件に戻すと再開できます。条件を変える場合は、新しく注文を生成してください。",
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

type LoaderData = ReturnType<typeof useLoaderData<typeof loader>>;

function SourceOrderSummary({ order }: { order: SourceOrder }) {
  const { giftCards, missingVariants } = order.excluded;
  return (
    <s-stack gap="small-200">
      <s-text type="strong">
        複製元 {order.name}
        {order.test ? "（テスト注文）" : "（通常注文）"}
      </s-text>
      {order.items.length > 0 && (
        <>
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">商品</s-table-header>
              <s-table-header listSlot="labeled" format="numeric">
                数量
              </s-table-header>
              <s-table-header listSlot="labeled" format="currency">
                現在の単価
              </s-table-header>
            </s-table-header-row>
            <s-table-body>
              {order.items.map((item, index) => (
                <s-table-row key={index}>
                  <s-table-cell>{item.label}</s-table-cell>
                  <s-table-cell>{item.quantity}</s-table-cell>
                  <s-table-cell>
                    {formatPrice(item.unitPrice, order.currencyCode)}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
          <s-paragraph>
            商品小計{" "}
            <s-text type="strong">
              {formatPrice(order.subtotal, order.currencyCode)}
            </s-text>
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
  message,
}: {
  shop: string;
  runId: string;
  message?: string;
}) {
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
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
  const [lines, setLines] = useState<OrderLine[]>([]);
  const [productDialogOpened, setProductDialogOpened] = useState(0);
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
  // The lines of the order: those chosen, or those copied from the source.
  const orderLines = mode === "default" ? lines : (sourceOrder?.items ?? []);
  const shippingRequired = needsShippingAddress(orderLines);
  const ready =
    (mode === "default"
      ? shippingReady && orderLinesReady(lines)
      : !!sourceOrder?.items.length) &&
    (!shippingRequired || !!shippingAddress) &&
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
    registered: boolean;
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
  const showDetails = mode === "default" || !!sourceOrder?.items.length;

  // The page shows the run instead once it is accepted.
  useEffect(() => {
    const current = modal.current;
    return () => current?.hideOverlay?.();
  }, []);

  const searchSource = () => {
    setSearchedNumber(orderNumber.trim());
    void sourceSearch.submit(
      { orderNumber },
      { method: "post", action: "/app/orders/source" },
    );
  };

  const shippingCard = (
    <Card heading="配送">
      <s-stack gap="base">
        <FormRows>
          <FormRow label="配送先" width="400px">
            <s-stack gap="small-200">
              <s-select
                label="配送先"
                labelAccessibilityVisibility="exclusive"
                details="生成する住所には「テスト用・配送不可」と記載し、番地は含めません。生成した住所はテスト顧客の住所録にも追加されます。既定の住所は実行の最後に元に戻します。元の既定の住所がない顧客では、生成した住所が既定の住所として残ります。氏名が未設定の顧客には、生成した住所の氏名が顧客の氏名として設定されます。"
                // Shown while no address is chosen for lines that need one.
                error={
                  shippingRequired && !shippingAddress
                    ? "配送が必要な商品が含まれるため、配送先を指定してください。"
                    : undefined
                }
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
              {orderLines.length > 0 && !shippingRequired && (
                <s-text color="subdued">
                  配送が必要な商品が含まれないため、配送先の指定は不要です。
                </s-text>
              )}
            </s-stack>
          </FormRow>
          {mode === "default" && (
            <FormRow label="配送方法" width="400px">
              <s-select
                label="配送方法"
                labelAccessibilityVisibility="exclusive"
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
            </FormRow>
          )}
        </FormRows>
        {mode === "default" ? (
          <>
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
            <Actions>
              <s-button
                type="button"
                icon="refresh"
                loading={shippingLoading}
                disabled={busy || shippingLoading}
                onClick={() => void loadShipping("/app/orders/shipping")}
              >
                配送設定を再読み込み
              </s-button>
            </Actions>
          </>
        ) : (
          <s-text color="subdued">
            複製元の配送先・送料は引き継ぎません。各明細の配送の要否は複製元の注文のとおりです。
          </s-text>
        )}
      </s-stack>
    </Card>
  );

  return (
    <>
      {message && (
        <s-section>
          <s-banner tone="critical">{message}</s-banner>
        </s-section>
      )}
      <Card heading="作成方法">
        <s-choice-list
          label="作成方法"
          labelAccessibilityVisibility="exclusive"
          values={[mode]}
          disabled={busy}
          onChange={(event) => {
            setMode(
              event.currentTarget.values.includes("duplicate")
                ? "duplicate"
                : "default",
            );
            // Each mode starts from its own initial inputs.
            setAttributeRows([]);
            setNote("");
            setInitializedSource(null);
          }}
        >
          <s-choice value="default">
            新規作成
            <s-text slot="details">
              商品バリエーションと数量を選んで、テスト注文を作成します。
            </s-text>
          </s-choice>
          <s-choice value="duplicate">
            既存注文の複製
            <s-text slot="details">
              注文番号で検索した注文の商品バリエーションと数量を引き継ぎます。
            </s-text>
          </s-choice>
        </s-choice-list>
      </Card>
      {mode === "duplicate" && (
        <Card heading="複製元">
          <s-stack gap="base">
            <FormRows>
              <FormRow label="注文番号" width="360px">
                <s-grid gridTemplateColumns="minmax(0, 200px) auto" gap="base">
                  <s-text-field
                    label="複製元の注文番号"
                    labelAccessibilityVisibility="exclusive"
                    placeholder="#1001"
                    value={orderNumber}
                    disabled={busy}
                    onInput={(event) =>
                      setOrderNumber(event.currentTarget.value)
                    }
                  />
                  <s-button
                    type="button"
                    icon="search"
                    loading={sourceSearching}
                    disabled={busy || sourceSearching}
                    onClick={searchSource}
                  >
                    注文を検索
                  </s-button>
                </s-grid>
              </FormRow>
            </FormRows>
            <s-text color="subdued">
              このストアの通常注文・テスト注文を検索します。作成から60日以内の注文が対象です。商品バリエーションと数量を引き継ぎ、追加の詳細・注文メモ・タグ・メタフィールドは選んで引き継げます。顧客情報・配送先・割引・送料・決済や配送の状態は複製しません。配送が必要な明細を含む場合は、配送先を指定してください。
            </s-text>
            <div aria-live="polite">
              {sourceResult?.message && (
                <s-banner tone="critical">{sourceResult.message}</s-banner>
              )}
              {sourceOrder && <SourceOrderSummary order={sourceOrder} />}
            </div>
          </s-stack>
        </Card>
      )}
      <Card heading="基本設定">
        <FormRows>
          <FormRow label="件数" width="120px">
            <s-select
              label="生成件数"
              labelAccessibilityVisibility="exclusive"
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
          </FormRow>
          <FormRow label="注文日時" width="320px">
            <s-select
              label="注文日時"
              labelAccessibilityVisibility="exclusive"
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
          </FormRow>
          {timing === "custom" && (
            <FormRow label="日付・時刻" width="520px">
              <s-stack gap="small-200">
                <s-grid
                  gridTemplateColumns="@container (inline-size > 400px) 2fr 1fr 1fr, 1fr"
                  gap="base"
                  alignItems="start"
                >
                  <s-date-field
                    label="注文日"
                    value={processedDate}
                    allow={`--${formatJstInput(now).slice(0, 10)}`}
                    disabled={busy}
                    onChange={(event) =>
                      setProcessedDate(event.currentTarget.value)
                    }
                  />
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
                <s-text color="subdued">
                  日本時間で指定します。未来の日時は指定できません。生成する全件に同じ日時を設定します。
                </s-text>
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
              </s-stack>
            </FormRow>
          )}
          <FormRow label="顧客" width="400px">
            <s-select
              label="注文するテスト顧客"
              labelAccessibilityVisibility="exclusive"
              value={customer?.id ?? "auto"}
              disabled={busy}
              onChange={(event) => {
                const id = event.currentTarget.value;
                setCustomer(options.find((option) => option.id === id) ?? null);
              }}
            >
              <s-option value="auto">
                指定しない（注文ごとに自動で選択）
              </s-option>
              {options.map(({ id, label }) => (
                <s-option key={id} value={id}>
                  {label}
                </s-option>
              ))}
            </s-select>
          </FormRow>
          <FormRow label="テスト顧客の検索" width="500px">
            <s-stack gap="small-200">
              <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="base">
                <s-text-field
                  label="テスト顧客の検索"
                  labelAccessibilityVisibility="exclusive"
                  value={term}
                  disabled={busy}
                  onInput={(event) => setTerm(event.currentTarget.value)}
                />
                <s-button
                  type="button"
                  icon="search"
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
              </s-grid>
              <s-text color="subdued">
                このアプリで生成した顧客と、「テスト顧客の登録」で登録した既存顧客を、氏名またはメールアドレスの一部で検索します。空欄の場合は登録した既存顧客、生成した顧客の順に新しいものから表示します。検索結果は「顧客」の選択肢に追加されます。登録した既存顧客は、指定した場合だけ使われます。
              </s-text>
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
            </s-stack>
          </FormRow>
        </FormRows>
      </Card>
      {mode === "default" && (
        <>
          <Card
            heading="商品構成"
            action={
              <AddProductsButton
                disabled={busy || lines.length >= orderLinesMax}
                onOpen={() => setProductDialogOpened((count) => count + 1)}
              />
            }
          >
            <OrderLinesEditor
              lines={lines}
              onChange={setLines}
              disabled={busy}
              openSignal={productDialogOpened}
            />
          </Card>
          {shippingCard}
        </>
      )}
      {sourceOrder && sourceOrder.items.length > 0 && (
        <Card heading="引き継ぎ項目">
          <s-stack gap="small-200">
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
            <ExcludedMetafields
              excluded={sourceOrder.excludedMetafields}
              tooMany={sourceOrder.tooManyMetafields}
            />
          </s-stack>
        </Card>
      )}
      {sourceOrder &&
        sourceOrder.items.length > 0 &&
        inherit.metafields &&
        sourceOrder.metafields.length > 0 && (
          <Card heading="メタフィールド">
            <s-stack gap="base">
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
            </s-stack>
          </Card>
        )}
      {sourceOrder && sourceOrder.items.length > 0 && shippingCard}
      {showDetails && (
        <>
          <Card heading="追加の詳細">
            <s-stack gap="base">
              <s-banner tone="info">
                追加の詳細・注文メモには、実在する個人情報（氏名・住所・電話番号・メールアドレスなど）を入力・引き継ぎしないでください。
              </s-banner>
              <AttributeEditor
                rows={attributeRows}
                onChange={setAttributeRows}
                makeRows={makeRows}
                disabled={busy}
              />
            </s-stack>
          </Card>
          <Card heading="注文メモ">
            <s-box maxInlineSize="800px">
              <NoteField value={note} onChange={setNote} disabled={busy} />
            </s-box>
          </Card>
        </>
      )}
      <Actions>
        <s-button
          variant="primary"
          commandFor="confirm-orders"
          command="--show"
          disabled={busy || !ready}
        >
          内容を確認
        </s-button>
      </Actions>
      <s-modal ref={modal} id="confirm-orders" heading="注文の生成内容を確認">
        <s-stack gap="base">
          {message && <s-banner tone="critical">{message}</s-banner>}
          <FormRows>
            <ConditionRow label="対象ストア">{shop}</ConditionRow>
            <ConditionRow label="作成方法">
              {mode === "duplicate" ? "既存注文の複製" : "新規作成"}
            </ConditionRow>
            <ConditionRow label="生成件数">{`${count}件`}</ConditionRow>
            <ConditionRow label="注文日時">
              {processedAt
                ? `${formatJstLabel(processedAt)}（全件同じ日時）`
                : "指定なし（注文生成時の日時）"}
            </ConditionRow>
            <ConditionRow label="テスト顧客">
              {customer?.label ?? "自動で選択（注文ごとに別の顧客）"}
            </ConditionRow>
            <ConditionRow label="配送先">
              {shippingAddress
                ? shippingAddressLabels[shippingAddress]
                : "指定なし"}
            </ConditionRow>
            {mode === "default" && (
              <ConditionRow label="配送方法">
                {shippingMethod
                  ? `${formatShippingLine(shippingMethod)}（全件同じ）`
                  : "指定なし（送料なし）"}
              </ConditionRow>
            )}
          </FormRows>
          <s-banner tone="warning">
            テスト注文でも、Shopify
            Flow・Webhook・外部アプリの設定によっては、通知・在庫の変更・出荷処理などが実行される場合があります。実際の出荷や意図しない通知を避けるため、連携先の設定を確認してください。
          </s-banner>
          {customer?.registered && (
            <s-banner tone="warning">
              テスト用に登録した既存顧客に、全件の注文を作成します。注文生成に伴い、顧客の住所録への住所の追加や既定の住所の変更、氏名が未設定の顧客への配送先の氏名の設定など、顧客の関連データが変更される場合があります。外部アプリやShopify
              Flowの設定によっては、顧客に通知が届く可能性があります。
            </s-banner>
          )}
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
                各注文に、複製元の商品バリエーションと数量を現在の商品価格で設定したテスト注文を作成します。元注文の顧客情報・配送先・割引・送料・決済や配送の状態は複製せず、各明細の配送の要否は引き継ぎます。
              </s-paragraph>
            </>
          ) : (
            <>
              <s-paragraph>商品構成（全件同じ）</s-paragraph>
              <ChosenLinesTable
                lines={lines.map((line) => ({
                  label: variantLabel(line),
                  sku: line.sku,
                  quantity: Number(line.quantity),
                  unitPrice: line.price,
                  testProduct: line.testProduct,
                }))}
                currencyCode={lines[0]?.currencyCode ?? "JPY"}
              />
              {lines.some(({ testProduct }) => !testProduct) && (
                <NormalProductWarning />
              )}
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
          loading={busy}
          disabled={busy || !ready}
          onClick={() =>
            void submit(
              {
                intent: "generate",
                runId,
                count,
                customerId: customer?.id ?? "",
                sourceOrderId: sourceOrder?.id ?? "",
                lineItems:
                  mode === "default"
                    ? JSON.stringify(confirmedLines(lines))
                    : "",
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
                shippingAddress,
                shippingMethodId:
                  mode === "default" && shippingMethod ? shippingMethodId : "",
              },
              { method: "post" },
            )
          }
        >
          生成を実行
        </s-button>
        <s-button
          slot="secondary-actions"
          commandFor="confirm-orders"
          command="--hide"
        >
          キャンセル
        </s-button>
      </s-modal>
    </>
  );
}

function OrderRun({
  shop,
  job,
  result,
  items,
  recentErrors,
  message,
}: Pick<LoaderData, "shop" | "items" | "recentErrors"> & {
  job: NonNullable<LoaderData["job"]>;
  result: NonNullable<LoaderData["result"]>;
  message?: string;
}) {
  const navigation = useNavigation();
  const active = job.status === "pending" || job.status === "running";
  const busy = active || navigation.state !== "idle";
  const conditions = job.conditions;
  const state = runState({
    status: job.status,
    error: job.error,
    unknown: result.unknown,
  });
  const progress = runProgress(
    "orders",
    items.map(({ status }) => status),
  );
  const breakdown = [
    { label: "作成失敗", value: result.failed },
    { label: active ? "作成中・結果不明" : "結果不明", value: result.unknown },
    { label: "未処理", value: result.pending },
  ].filter(({ value }) => value > 0);
  // Shopify's reason for each rejected order, shown next to it.
  const reasons: Record<number, string> = {};
  for (const { position, code, field } of result.rejections)
    reasons[position] = [code, field].filter(Boolean).join(" ");
  for (const [position, messages] of Object.entries(recentErrors))
    reasons[Number(position)] = [reasons[Number(position)], ...messages]
      .filter(Boolean)
      .join(" / ");
  const recovery =
    !busy &&
    ((job.error && !conditions?.customAttributesErased) ||
      (!job.error && result.unknown > 0))
      ? job.error
        ? "resume"
        : "reconcile"
      : null;

  return (
    <>
      <s-section>
        <div aria-live="polite">
          <s-stack gap="base">
            <RunHeading icon={state.icon} tone={state.tone} time={job.at}>
              {active
                ? job.status === "pending"
                  ? "注文の生成を待っています"
                  : "注文を生成しています"
                : state.tone === "success"
                  ? "注文の生成が完了しました"
                  : `注文の生成結果: ${state.label}`}
            </RunHeading>
            {message && <s-banner tone="critical">{message}</s-banner>}
            {job.error && (
              <s-banner tone="critical">
                {jobMessages[job.error] ?? jobMessages.processing}
              </s-banner>
            )}
            {!active &&
              conditions?.addressRestorePending &&
              job.error !== "address_restore" && (
                <s-banner tone="warning">
                  テスト顧客の既定の住所を元に戻せていません。処理を再開すると、元に戻す処理を再試行します。
                </s-banner>
              )}
            {!active && conditions?.addressNotRestorable && (
              <s-banner tone="warning">
                元の既定の住所がない顧客がいたため、生成した住所がその顧客の既定の住所として残っています。この住所は元に戻せません。必要に応じてShopify管理画面で顧客の住所を確認してください。
              </s-banner>
            )}
            {conditions?.customAttributesErased && (
              <s-banner tone="warning">
                アプリのアンインストールにより、この実行の追加の詳細・注文メモ・引き継いだタグ・メタフィールドを消去しました。未作成の注文は再開できません。
              </s-banner>
            )}
            {active ? (
              <ProgressPanel
                label="注文生成の進捗"
                processed={progress.processed}
                total={progress.total}
                details={
                  <s-text color="subdued">
                    成功 {progress.succeeded}件・処理中 {progress.inProgress}
                    件・未処理 {progress.pending}件
                  </s-text>
                }
              />
            ) : (
              <Metrics
                metrics={[
                  { label: "生成依頼", value: result.total },
                  { label: "成功", value: result.completed, tone: "success" },
                  {
                    label: "失敗・要確認",
                    value: result.total - result.completed,
                    tone: "critical",
                  },
                ]}
              />
            )}
            {breakdown.length > 0 && (
              <s-stack direction="inline" gap="base">
                {breakdown.map(({ label, value }) => (
                  <s-text key={label}>
                    {label} <s-text type="strong">{value}件</s-text>
                  </s-text>
                ))}
              </s-stack>
            )}
            {result.failed > 0 && (
              <s-banner tone="critical">
                Shopifyが注文の作成を拒否しました。理由は「生成された注文」の各行で確認できます。
              </s-banner>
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
      <Card heading={`生成された注文（${result.total}件）`}>
        <RunItemsTable
          kind="orders"
          items={items}
          active={active}
          reasons={reasons}
        />
      </Card>
      <Actions>
        {recovery && (
          <Form method="post">
            <input type="hidden" name="intent" value={recovery} />
            <input type="hidden" name="runId" value={result.runId} />
            <s-button type="submit" variant="primary">
              {recovery === "resume" ? "処理を再開" : "Shopifyで実行結果を照合"}
            </s-button>
          </Form>
        )}
        <s-button
          href="/app/orders"
          variant={recovery ? "secondary" : "primary"}
          disabled={busy}
        >
          新しく注文を生成
        </s-button>
        <s-button href="/app/history">生成履歴</s-button>
      </Actions>
    </>
  );
}

export default function Orders() {
  const { shop, runId, job, result, recentErrors, items } =
    useLoaderData<typeof loader>();
  const message = useActionData<{ message: string }>()?.message;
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
    <AppPage title="注文生成" icon={pageIcon("/app/orders")}>
      {job && result ? (
        <OrderRun
          shop={shop}
          job={job}
          result={result}
          items={items}
          recentErrors={recentErrors}
          message={message}
        />
      ) : (
        <OrderForm shop={shop} runId={runId} message={message} />
      )}
    </AppPage>
  );
}
