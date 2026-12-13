import * as v from "valibot";

/** Line items a new order may hold, agreed for #77. */
export const orderLinesMax = 50;
export const orderQuantityMax = 999;

export const productFilters = ["test", "normal", "all"] as const;
export type ProductFilter = (typeof productFilters)[number];
export const productFilterLabels: Record<ProductFilter, string> = {
  all: "すべての商品",
  test: "テスト商品",
  normal: "通常商品",
};

/** A product variant as listed for choosing, with its current settings. */
export type OrderVariant = {
  id: string;
  productId: string;
  productTitle: string;
  // Empty for a product with only the default variant.
  variantTitle: string | null;
  sku: string | null;
  price: string;
  // Store currency of the price.
  currencyCode: string;
  tracked: boolean;
  // The variant's own setting, given to its line item when an order is made.
  requiresShipping: boolean;
  // Recorded as created by the app in this store.
  testProduct: boolean;
};

/** A chosen line. The quantity is kept as typed until it is valid. */
export type OrderLine = OrderVariant & { quantity: string };

export const variantIdSchema = v.pipe(
  v.string(),
  v.regex(/^gid:\/\/shopify\/ProductVariant\/\d+$/),
);

export const quantitySchema = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(1),
  v.maxValue(orderQuantityMax),
);

/** Lines as the user confirmed them; the server checks them again. */
export const confirmedLinesSchema = v.pipe(
  v.array(
    v.object({
      variantId: variantIdSchema,
      quantity: quantitySchema,
      unitPrice: v.pipe(v.string(), v.regex(/^\d{1,13}(\.\d{1,9})?$/)),
      // The currency the unit price was shown in.
      currencyCode: v.pipe(v.string(), v.regex(/^[A-Z]{3}$/)),
      testProduct: v.boolean(),
      // Whether the line needed shipping when the user confirmed it.
      requiresShipping: v.boolean(),
    }),
  ),
  v.minLength(1),
  v.maxLength(orderLinesMax),
  v.check(
    (lines) =>
      new Set(lines.map(({ variantId }) => variantId)).size === lines.length,
  ),
  // Prices in different currencies cannot be confirmed as one order.
  v.check(
    (lines) => new Set(lines.map(({ currencyCode }) => currencyCode)).size <= 1,
  ),
);
export type ConfirmedLine = v.InferOutput<typeof confirmedLinesSchema>[number];

/** The quantity typed in a line; null unless it is a whole number in range. */
export function parseQuantity(value: string) {
  const text = value.trim();
  if (!/^\d{1,4}$/.test(text)) return null;
  const quantity = Number(text);
  return quantity >= 1 && quantity <= orderQuantityMax ? quantity : null;
}

/**
 * Adds the chosen variants after the lines, each with a quantity of 1.
 * Variants already in the lines are skipped: a variant never appears on two
 * lines, and quantities are changed only in the lines. Null when the lines
 * would exceed the limit.
 */
export function addOrderLines(lines: OrderLine[], variants: OrderVariant[]) {
  const present = new Set(lines.map(({ id }) => id));
  const added = variants.filter(({ id }) => {
    if (present.has(id)) return false;
    present.add(id);
    return true;
  });
  if (lines.length + added.length > orderLinesMax) return null;
  return [...lines, ...added.map((variant) => ({ ...variant, quantity: "1" }))];
}

/** Kinds (variants) and the total number of items, for valid quantities. */
export function lineCounts(lines: { quantity: string | number }[]) {
  return {
    kinds: lines.length,
    items: lines.reduce(
      (sum, { quantity }) => sum + (parseQuantity(String(quantity)) ?? 0),
      0,
    ),
  };
}

/** True when the lines hold prices in more than one currency. */
export function mixedCurrencies(lines: Pick<OrderLine, "currencyCode">[]) {
  return new Set(lines.map(({ currencyCode }) => currencyCode)).size > 1;
}

export function orderLinesReady(lines: OrderLine[]) {
  return (
    lines.length > 0 &&
    lines.length <= orderLinesMax &&
    !mixedCurrencies(lines) &&
    lines.every(({ quantity }) => parseQuantity(quantity) !== null)
  );
}

/** Price times quantity, as a decimal string; exact for usual prices. */
export function lineSubtotal(price: string, quantity: number) {
  return multiplyDecimal(price, quantity);
}

export function linesTotal(
  lines: { price: string; quantity: number | string }[],
) {
  return lines
    .reduce(
      (sum, { price, quantity }) =>
        sum + Number(multiplyDecimal(price, Number(quantity))),
      0,
    )
    .toString();
}

// In minor units, to avoid float errors such as 0.1 * 3.
function multiplyDecimal(price: string, quantity: number) {
  const [whole, fraction = ""] = price.split(".");
  const scale = 10 ** fraction.length;
  const units = Number(whole) * scale + Number(fraction || 0);
  return ((units * quantity) / scale).toString();
}

export function formatPrice(amount: string, currency: string) {
  try {
    return new Intl.NumberFormat("ja-JP", {
      style: "currency",
      currency,
    }).format(Number(amount));
  } catch {
    return `${amount} ${currency}`;
  }
}

/** The label of a line: product, then variant when it has one. */
export function variantLabel({
  productTitle,
  variantTitle,
}: Pick<OrderVariant, "productTitle" | "variantTitle">) {
  return variantTitle ? `${productTitle} - ${variantTitle}` : productTitle;
}

export function confirmedLines(lines: OrderLine[]): ConfirmedLine[] {
  return lines.map((line) => ({
    variantId: line.id,
    quantity: parseQuantity(line.quantity) ?? 0,
    unitPrice: line.price,
    currencyCode: line.currencyCode,
    testProduct: line.testProduct,
    requiresShipping: line.requiresShipping,
  }));
}

/**
 * True when a line needs shipping, so that the order needs a shipping
 * address. Lines recorded before #82 have no setting and need none.
 */
export function needsShippingAddress(
  lines: readonly { requiresShipping?: boolean }[],
) {
  return lines.some(({ requiresShipping }) => requiresShipping === true);
}

/**
 * Compares confirmed lines with the variants read again on the server.
 * Nothing is replaced: a missing variant, a gift card, another price or
 * another kind of product is a problem to show.
 */
export function checkConfirmedLines(
  // Runs recorded before #82 have no shipping setting to compare.
  lines: (Omit<ConfirmedLine, "requiresShipping"> & {
    requiresShipping?: boolean;
  })[],
  current: Map<string, OrderVariant & { giftCard?: boolean }>,
) {
  for (const line of lines) {
    const variant = current.get(line.variantId);
    if (!variant || variant.giftCard)
      return { problem: "unavailable" as const };
  }
  for (const line of lines) {
    const variant = current.get(line.variantId)!;
    if (Number(variant.price) !== Number(line.unitPrice))
      return { problem: "price" as const };
    if (variant.testProduct !== line.testProduct)
      return { problem: "kind" as const };
    // The same amount in another currency is another price.
    if (variant.currencyCode !== line.currencyCode)
      return { problem: "currency" as const };
    if (
      line.requiresShipping !== undefined &&
      variant.requiresShipping !== line.requiresShipping
    )
      return { problem: "shipping" as const };
  }
  return {
    problem: null,
    lineItems: lines.map((line) => {
      const variant = current.get(line.variantId)!;
      return {
        variantId: line.variantId,
        quantity: line.quantity,
        label: variantLabel(variant),
        sku: variant.sku,
        unitPrice: variant.price,
        testProduct: variant.testProduct,
        requiresShipping: variant.requiresShipping,
      };
    }),
  };
}

/** Search results with the term and filter they were found for. */
export type ProductResults = {
  term: string;
  filter: ProductFilter;
  variants: OrderVariant[];
  nextCursor: string | null;
  message: string | null;
};

/**
 * The results after an answer. A next page is added only to results of the
 * same term and filter; any other answer replaces them, so variants of
 * different searches are never mixed.
 */
export function receiveProductResults(
  current: ProductResults | null,
  request: { more: boolean; term: string; filter: ProductFilter },
  answer: {
    variants: OrderVariant[];
    nextCursor: string | null;
    message: string | null;
  },
): ProductResults {
  const sameSearch =
    !!current &&
    current.term === request.term &&
    current.filter === request.filter;
  const append = request.more && sameSearch && !answer.message;
  return {
    term: request.term,
    filter: request.filter,
    variants: append
      ? [
          ...current!.variants,
          ...answer.variants.filter(
            ({ id }) => !current!.variants.some((seen) => seen.id === id),
          ),
        ]
      : answer.variants,
    nextCursor: answer.nextCursor,
    message: answer.message,
  };
}

/**
 * The cursor for the next page, only while the shown results match the
 * search now entered and no search is running. A cursor of one search is
 * never sent with another term or filter.
 */
export function nextPageCursor(
  results: ProductResults | null,
  term: string,
  filter: ProductFilter,
  searching: boolean,
) {
  if (!results?.nextCursor || results.message || searching) return null;
  if (results.term !== term.trim() || results.filter !== filter) return null;
  return results.nextCursor;
}
