import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  addOrderLines,
  formatPrice,
  lineCounts,
  lineSubtotal,
  linesTotal,
  mixedCurrencies,
  nextPageCursor,
  orderLinesMax,
  orderQuantityMax,
  parseQuantity,
  productFilterLabels,
  receiveProductResults,
  type OrderLine,
  type OrderVariant,
  type ProductFilter,
  type ProductResults,
} from "../order-products";
import type { action as productSearchAction } from "../routes/app.orders_.products";
import { useStoreFetcher } from "../use-store-response";

const productKindLabel = (testProduct: boolean) =>
  testProduct ? "テスト商品" : "通常商品";
const trackedLabel = (tracked: boolean) =>
  tracked ? "在庫追跡あり" : "在庫追跡なし";
// The order of the switch in the dialog; test products come first.
const filterOrder: ProductFilter[] = ["test", "normal", "all"];
const filterChipLabels: Record<ProductFilter, string> = {
  ...productFilterLabels,
  all: "すべて",
};
const searchDelayMs = 400;
export const addProductsModalId = "add-products";

const variantName = ({
  productTitle,
  variantTitle,
}: Pick<OrderVariant, "productTitle" | "variantTitle">) =>
  variantTitle ? `${productTitle} ${variantTitle}` : productTitle;

export function ProductKindBadge({ testProduct }: { testProduct: boolean }) {
  return (
    <s-badge tone={testProduct ? "success" : "warning"}>
      {productKindLabel(testProduct)}
    </s-badge>
  );
}

/** Shown wherever normal products are about to be used for orders. */
export function NormalProductWarning() {
  return (
    <s-banner tone="warning">
      通常商品（このアプリで生成していない商品）が含まれています。注文の作成時に在庫は引き当てません（在庫を変更しない設定で作成します）が、外部連携アプリ・Shopify
      Flowなどの自動化処理により、在庫や関連データに影響する可能性があります。できるだけテスト商品を使用してください。
    </s-banner>
  );
}

function VariantName({
  productTitle,
  variantTitle,
  children,
}: Pick<OrderVariant, "productTitle" | "variantTitle"> & {
  children?: ReactNode;
}) {
  return (
    <s-stack gap="none">
      <s-text>{productTitle}</s-text>
      {variantTitle && <s-text color="subdued">{variantTitle}</s-text>}
      {children}
    </s-stack>
  );
}

/**
 * Opens the dialog for adding products. It sits in the heading row of the
 * section, next to the lines it adds to.
 */
export function AddProductsButton({
  disabled,
  onOpen,
}: {
  disabled: boolean;
  onOpen: () => void;
}) {
  return (
    <s-button
      icon="plus"
      commandFor={addProductsModalId}
      command="--show"
      disabled={disabled}
      onClick={onOpen}
    >
      商品を追加
    </s-button>
  );
}

/**
 * The order's line items with quantities, and the dialog that adds to them.
 * Lines are kept by the caller; checks in the dialog apply only when added.
 */
export function OrderLinesEditor({
  lines,
  onChange,
  disabled,
  openSignal,
}: {
  lines: OrderLine[];
  onChange: (lines: OrderLine[]) => void;
  disabled: boolean;
  /** Changes each time the dialog is opened. */
  openSignal: number;
}) {
  const currencyCode = lines[0]?.currencyCode ?? "JPY";
  const ready = lines.every(({ quantity }) => parseQuantity(quantity));
  const counts = lineCounts(lines);
  return (
    <s-stack gap="base">
      <s-text color="subdued">
        注文に含める商品と、それぞれの数量を指定してください。生成する全件に同じ商品構成を使います。
      </s-text>
      {lines.length === 0 ? (
        <s-box padding="base" background="subdued" borderRadius="base">
          <s-paragraph>
            まだ商品がありません。「商品を追加」から、注文に含める商品を選んでください。在庫への影響を避けるため、テスト商品の利用をおすすめします。
          </s-paragraph>
        </s-box>
      ) : (
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">商品</s-table-header>
            <s-table-header listSlot="labeled">SKU</s-table-header>
            <s-table-header listSlot="labeled" format="currency">
              単価
            </s-table-header>
            <s-table-header listSlot="labeled">数量</s-table-header>
            <s-table-header listSlot="labeled" format="currency">
              小計
            </s-table-header>
            <s-table-header>操作</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {lines.map((line) => {
              const quantity = parseQuantity(line.quantity);
              const name = variantName(line);
              return (
                <s-table-row key={line.id}>
                  <s-table-cell>
                    <VariantName {...line}>
                      <s-stack
                        direction="inline"
                        gap="small-200"
                        alignItems="center"
                      >
                        <ProductKindBadge testProduct={line.testProduct} />
                        <s-text color="subdued">
                          {trackedLabel(line.tracked)}
                        </s-text>
                      </s-stack>
                    </VariantName>
                  </s-table-cell>
                  <s-table-cell>{line.sku ?? "—"}</s-table-cell>
                  <s-table-cell>
                    {formatPrice(line.price, currencyCode)}
                  </s-table-cell>
                  <s-table-cell>
                    <s-box maxInlineSize="120px">
                      <s-number-field
                        label={`${name}の数量`}
                        labelAccessibilityVisibility="exclusive"
                        value={line.quantity}
                        min={1}
                        max={orderQuantityMax}
                        step={1}
                        inputMode="numeric"
                        disabled={disabled}
                        error={
                          quantity === null
                            ? `1〜${orderQuantityMax}の整数`
                            : undefined
                        }
                        onInput={(event) => {
                          const value = event.currentTarget.value;
                          onChange(
                            lines.map((current) =>
                              current.id === line.id
                                ? { ...current, quantity: value }
                                : current,
                            ),
                          );
                        }}
                      />
                    </s-box>
                  </s-table-cell>
                  <s-table-cell>
                    {quantity === null
                      ? "—"
                      : formatPrice(
                          lineSubtotal(line.price, quantity),
                          currencyCode,
                        )}
                  </s-table-cell>
                  <s-table-cell>
                    <s-button
                      icon="delete"
                      tone="critical"
                      variant="tertiary"
                      disabled={disabled}
                      accessibilityLabel={`${name}を削除`}
                      onClick={() =>
                        onChange(lines.filter(({ id }) => id !== line.id))
                      }
                    >
                      削除
                    </s-button>
                  </s-table-cell>
                </s-table-row>
              );
            })}
          </s-table-body>
        </s-table>
      )}
      {lines.length > 0 && (
        <s-stack gap="small-200">
          <s-grid gridTemplateColumns="1fr auto" gap="base">
            <s-text>
              {counts.kinds}種類・合計{counts.items}点
            </s-text>
            <s-text>
              商品合計{" "}
              <s-text type="strong">
                {ready ? formatPrice(linesTotal(lines), currencyCode) : "—"}
              </s-text>
            </s-text>
          </s-grid>
          <s-text color="subdued">
            現在の商品価格による1注文あたりの合計です。送料・税・割引を含む注文総額とは異なります。
          </s-text>
        </s-stack>
      )}
      {mixedCurrencies(lines) && (
        <s-banner tone="critical">
          通貨の異なる商品が含まれています。ストアの通貨が変更された可能性があります。商品を削除して追加し直してください。
        </s-banner>
      )}
      {lines.some(({ testProduct }) => !testProduct) && (
        <NormalProductWarning />
      )}
      <AddProductsModal
        lines={lines}
        onAdd={onChange}
        openSignal={openSignal}
      />
    </s-stack>
  );
}

/**
 * Finds variants of the store and adds the checked ones at once. Variants
 * already in the lines are shown as added and cannot be checked. Closing
 * without adding drops the checks of that opening.
 */
function AddProductsModal({
  lines,
  onAdd,
  openSignal,
}: {
  lines: OrderLine[];
  onAdd: (lines: OrderLine[]) => void;
  openSignal: number;
}) {
  const modal = useRef<HTMLElementTagNameMap["s-modal"]>(null);
  const [term, setTerm] = useState("");
  const [filter, setFilter] = useState<ProductFilter>("test");
  // Checked variants, kept while the term, filter or page changes.
  const [checked, setChecked] = useState<Map<string, OrderVariant>>(
    () => new Map(),
  );
  const search = useStoreFetcher<typeof productSearchAction>();
  const searching = search.state !== "idle";
  const [results, setResults] = useState<ProductResults | null>(null);
  // The latest request, with the search it was for. A fetcher drops the
  // answer of a submission that a newer one replaced, so an older answer
  // never overwrites a newer one.
  const request = useRef<{
    more: boolean;
    term: string;
    filter: ProductFilter;
  } | null>(null);

  const submit = search.submit;
  // A next page is asked for with the cursor of the same search only.
  type Run = (term: string, filter: ProductFilter, after?: string) => void;
  const run = useRef<Run>(() => {});
  run.current = (nextTerm, nextFilter, after) => {
    request.current = { more: !!after, term: nextTerm, filter: nextFilter };
    void submit(
      { term: nextTerm, filter: nextFilter, after: after ?? "" },
      { method: "post", action: "/app/orders/products" },
    );
  };

  // The guidance page for a refused store must not leave the dialog open.
  useEffect(() => {
    const current = modal.current;
    return () => current?.hideOverlay?.();
  }, []);

  // Each opening starts without checks. The first one lists test products.
  const opened = useRef(0);
  useEffect(() => {
    if (!openSignal || openSignal === opened.current) return;
    const first = opened.current === 0;
    opened.current = openSignal;
    setChecked(new Map());
    if (first) run.current("", "test");
  }, [openSignal]);

  // Typing searches after a pause; only the last term is searched. The
  // filter is searched when it is switched, not here.
  const typed = useRef(false);
  const filterRef = useRef(filter);
  filterRef.current = filter;
  useEffect(() => {
    if (!typed.current) return;
    const timer = window.setTimeout(
      () => run.current(term.trim(), filterRef.current),
      searchDelayMs,
    );
    return () => window.clearTimeout(timer);
  }, [term]);

  const data = search.data;
  useEffect(() => {
    if (!data || search.state !== "idle" || !request.current) return;
    const answered = request.current;
    request.current = null;
    setResults((current) => receiveProductResults(current, answered, data));
  }, [data, search.state]);
  // Disabled while typing has not been searched yet, or while searching.
  const moreCursor = nextPageCursor(results, term, filter, searching);

  const present = new Set(lines.map(({ id }) => id));
  const room = orderLinesMax - lines.length - checked.size;
  const toggle = (variant: OrderVariant, on: boolean) =>
    setChecked((current) => {
      const next = new Map(current);
      if (on) next.set(variant.id, variant);
      else next.delete(variant.id);
      return next;
    });
  const add = () => {
    const next = addOrderLines(lines, [...checked.values()]);
    if (!next) return;
    onAdd(next);
    setChecked(new Map());
    modal.current?.hideOverlay?.();
  };

  return (
    <s-modal
      ref={modal}
      id={addProductsModalId}
      heading="商品を追加"
      size="large"
    >
      <s-stack gap="base">
        <s-search-field
          label="商品を検索"
          labelAccessibilityVisibility="exclusive"
          placeholder="商品名・SKUで検索"
          value={term}
          onInput={(event) => {
            typed.current = true;
            setTerm(event.currentTarget.value);
          }}
        />
        <s-stack gap="small-200">
          <s-text type="strong">商品区分</s-text>
          <s-stack direction="inline" gap="small-200">
            {filterOrder.map((value) => (
              <s-clickable-chip
                key={value}
                color={value === filter ? "strong" : "base"}
                accessibilityLabel={`商品区分: ${filterChipLabels[value]}${value === filter ? "（選択中）" : ""}`}
                onClick={() => {
                  if (value === filter) return;
                  setFilter(value);
                  run.current(term.trim(), value);
                }}
              >
                {value === filter && <s-icon slot="graphic" type="check" />}
                {filterChipLabels[value]}
              </s-clickable-chip>
            ))}
          </s-stack>
        </s-stack>
        <s-text color="subdued">
          在庫への影響を避けるため、テスト商品の利用をおすすめします。テスト商品は、このアプリがこのストアで生成した商品です。ギフトカードは表示しません。
        </s-text>
        <s-heading>検索結果</s-heading>
        <div aria-live="polite">
          {searching && !results && <s-spinner accessibilityLabel="検索中" />}
          {results?.message && (
            <s-banner tone="critical">{results.message}</s-banner>
          )}
          {results && !results.message && results.variants.length === 0 && (
            <s-paragraph>
              {results.filter === "test"
                ? "該当するテスト商品がありません。商品生成でテスト商品を作成するか、商品区分を切り替えてください。"
                : "該当する商品がありません。"}
            </s-paragraph>
          )}
          {room <= 0 && (
            <s-paragraph>
              明細は{orderLinesMax}行まで追加できます。これ以上は選べません。
            </s-paragraph>
          )}
        </div>
        {results && results.variants.length > 0 && (
          <s-table loading={searching}>
            <s-table-header-row>
              <s-table-header>選択</s-table-header>
              <s-table-header listSlot="primary">商品</s-table-header>
              <s-table-header listSlot="labeled">SKU</s-table-header>
              <s-table-header listSlot="labeled" format="currency">
                単価
              </s-table-header>
              <s-table-header listSlot="labeled">在庫追跡</s-table-header>
              <s-table-header listSlot="secondary">商品区分</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {results.variants.map((variant) => {
                const added = present.has(variant.id);
                const on = added || checked.has(variant.id);
                const name = variantName(variant);
                return (
                  <s-table-row key={variant.id}>
                    <s-table-cell>
                      <s-checkbox
                        label={added ? `${name}（追加済み）` : `${name}を選択`}
                        labelAccessibilityVisibility="exclusive"
                        checked={on}
                        disabled={added || (!on && room <= 0)}
                        onChange={(event) =>
                          toggle(variant, event.currentTarget.checked)
                        }
                      />
                    </s-table-cell>
                    <s-table-cell>
                      <VariantName {...variant}>
                        {added && (
                          <s-text color="subdued">追加済み（選択不可）</s-text>
                        )}
                      </VariantName>
                    </s-table-cell>
                    <s-table-cell>{variant.sku ?? "—"}</s-table-cell>
                    <s-table-cell>
                      {formatPrice(variant.price, variant.currencyCode)}
                    </s-table-cell>
                    <s-table-cell>
                      {variant.tracked ? "あり" : "なし"}
                    </s-table-cell>
                    <s-table-cell>
                      <ProductKindBadge testProduct={variant.testProduct} />
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        )}
        {results?.nextCursor && !results.message && (
          <s-stack direction="inline" justifyContent="center">
            <s-button
              loading={searching}
              disabled={!moreCursor}
              onClick={() => {
                // The search of the shown results, never the field's text.
                if (moreCursor)
                  run.current(results.term, results.filter, moreCursor);
              }}
            >
              さらに表示
            </s-button>
          </s-stack>
        )}
        <s-text>{checked.size}種類を選択中</s-text>
      </s-stack>
      <s-button
        slot="primary-action"
        variant="primary"
        disabled={checked.size === 0}
        onClick={add}
      >
        追加する
      </s-button>
      <s-button
        slot="secondary-actions"
        commandFor={addProductsModalId}
        command="--hide"
      >
        キャンセル
      </s-button>
    </s-modal>
  );
}

/**
 * Confirmed line items, read-only: on the confirmation dialog and for a run.
 * The unit price is the one at confirmation.
 */
export function ChosenLinesTable({
  lines,
  currencyCode,
}: {
  lines: {
    label: string;
    sku: string | null;
    quantity: number;
    unitPrice: string;
    testProduct: boolean;
  }[];
  currencyCode: string;
}) {
  const counts = lineCounts(lines);
  return (
    <s-stack gap="small-200">
      <s-table>
        <s-table-header-row>
          <s-table-header listSlot="primary">
            商品・バリエーション
          </s-table-header>
          <s-table-header listSlot="labeled" format="numeric">
            数量
          </s-table-header>
          <s-table-header listSlot="labeled" format="currency">
            単価
          </s-table-header>
          <s-table-header listSlot="labeled" format="currency">
            小計
          </s-table-header>
          <s-table-header listSlot="secondary">商品区分</s-table-header>
        </s-table-header-row>
        <s-table-body>
          {lines.map((line, index) => (
            <s-table-row key={index}>
              <s-table-cell>
                <s-stack gap="none">
                  <s-text>{line.label}</s-text>
                  {line.sku && <s-text color="subdued">SKU {line.sku}</s-text>}
                </s-stack>
              </s-table-cell>
              <s-table-cell>{line.quantity}</s-table-cell>
              <s-table-cell>
                {formatPrice(line.unitPrice, currencyCode)}
              </s-table-cell>
              <s-table-cell>
                {formatPrice(
                  lineSubtotal(line.unitPrice, line.quantity),
                  currencyCode,
                )}
              </s-table-cell>
              <s-table-cell>
                <ProductKindBadge testProduct={line.testProduct} />
              </s-table-cell>
            </s-table-row>
          ))}
        </s-table-body>
      </s-table>
      <s-paragraph>
        {counts.kinds}種類・合計{counts.items}点 / 商品合計（1注文あたり）{" "}
        <s-text type="strong">
          {formatPrice(
            linesTotal(
              lines.map(({ unitPrice, quantity }) => ({
                price: unitPrice,
                quantity,
              })),
            ),
            currencyCode,
          )}
        </s-text>
        （送料・税・割引を含む注文総額とは異なります）
      </s-paragraph>
    </s-stack>
  );
}
