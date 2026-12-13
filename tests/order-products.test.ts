import * as v from "valibot";
import { expect, test } from "vitest";

import {
  addOrderLines,
  checkConfirmedLines,
  confirmedLinesSchema,
  nextPageCursor,
  receiveProductResults,
  lineCounts,
  linesTotal,
  lineSubtotal,
  orderLinesMax,
  orderLinesReady,
  needsShippingAddress,
  parseQuantity,
  type OrderVariant,
} from "../app/order-products";
import { searchTerm } from "../app/services/shopify/order-products.server";

const variant = (n: number, overrides: Partial<OrderVariant> = {}) => ({
  id: `gid://shopify/ProductVariant/${n}`,
  productId: `gid://shopify/Product/${n}`,
  productTitle: `商品${n}`,
  variantTitle: null,
  sku: null,
  price: "1000.00",
  currencyCode: "JPY",
  tracked: false,
  requiresShipping: true,
  testProduct: true,
  ...overrides,
});

test("adds checked variants once each, with a quantity of 1, within the limit", () => {
  const first = addOrderLines([], [variant(1), variant(2)])!;
  expect(first.map(({ id, quantity }) => [id, quantity])).toEqual([
    [variant(1).id, "1"],
    [variant(2).id, "1"],
  ]);
  // A variant already on a line is skipped and keeps its quantity.
  const edited = first.map((line) => ({ ...line, quantity: "5" }));
  const next = addOrderLines(edited, [variant(1), variant(3), variant(3)])!;
  expect(next.map(({ id, quantity }) => [id, quantity])).toEqual([
    [variant(1).id, "5"],
    [variant(2).id, "5"],
    [variant(3).id, "1"],
  ]);

  const many = Array.from({ length: orderLinesMax - 1 }, (_, n) => ({
    ...variant(n + 10),
    quantity: "1",
  }));
  expect(addOrderLines(many, [variant(1)])).toHaveLength(orderLinesMax);
  expect(addOrderLines(many, [variant(1), variant(2)])).toBeNull();
  // Already present ones do not count toward the limit.
  expect(addOrderLines(many, [variant(10), variant(1)])).toHaveLength(
    orderLinesMax,
  );
});

test("counts kinds and items of valid quantities", () => {
  expect(
    lineCounts([{ quantity: "2" }, { quantity: 3 }, { quantity: "0" }]),
  ).toEqual({ kinds: 3, items: 5 });
});

test("accepts whole quantities from 1 to 999 only", () => {
  for (const value of ["1", " 12 ", "999"])
    expect(parseQuantity(value), value).not.toBeNull();
  for (const value of ["", "0", "1000", "1.5", "-1", "1e2", "２"])
    expect(parseQuantity(value), value).toBeNull();
  expect(orderLinesReady([])).toBe(false);
  expect(orderLinesReady([{ ...variant(1), quantity: "2" }])).toBe(true);
  expect(orderLinesReady([{ ...variant(1), quantity: "0" }])).toBe(false);
  expect(
    orderLinesReady([
      { ...variant(1), quantity: "1" },
      { ...variant(2, { currencyCode: "USD" }), quantity: "1" },
    ]),
  ).toBe(false);
});

test("totals prices without float errors", () => {
  expect(lineSubtotal("0.10", 3)).toBe("0.3");
  expect(lineSubtotal("1000", 2)).toBe("2000");
  expect(
    linesTotal([
      { price: "1000.00", quantity: 2 },
      { price: "2500", quantity: "3" },
    ]),
  ).toBe("9500");
});

test("validates confirmed lines on the server", () => {
  const line = (n: number, quantity: unknown = 1) => ({
    variantId: `gid://shopify/ProductVariant/${n}`,
    quantity,
    unitPrice: "1000.00",
    currencyCode: "JPY",
    testProduct: true,
    requiresShipping: true,
  });
  expect(
    v.safeParse(confirmedLinesSchema, [line(1, 2), line(2, 3)]).success,
  ).toBe(true);
  for (const lines of [
    [],
    [line(1), line(1)],
    [line(1, 0)],
    [line(1, 1000)],
    [line(1, 1.5)],
    [line(1, "1")],
    [{ ...line(1), variantId: "gid://shopify/Product/1" }],
    Array.from({ length: orderLinesMax + 1 }, (_, n) => line(n + 1)),
    [line(1), { ...line(2), currencyCode: "USD" }],
    [{ ...line(1), currencyCode: "" }],
    // The shipping setting shown in the dialog is always sent.
    [{ ...line(1), requiresShipping: undefined }],
  ])
    expect(v.safeParse(confirmedLinesSchema, lines).success).toBe(false);
});

test("never replaces a changed or missing variant", () => {
  const lines = [
    {
      variantId: variant(1).id,
      quantity: 2,
      unitPrice: "1000.00",
      currencyCode: "JPY",
      testProduct: true,
      requiresShipping: true,
    },
  ];
  const current = (overrides: Partial<OrderVariant> & { giftCard?: boolean }) =>
    new Map([[variant(1).id, { ...variant(1), ...overrides }]]);
  expect(checkConfirmedLines(lines, new Map()).problem).toBe("unavailable");
  expect(checkConfirmedLines(lines, current({ giftCard: true })).problem).toBe(
    "unavailable",
  );
  expect(
    checkConfirmedLines(lines, current({ price: "1100.00" })).problem,
  ).toBe("price");
  expect(
    checkConfirmedLines(lines, current({ testProduct: false })).problem,
  ).toBe("kind");
  // 1,000 JPY confirmed is not 1,000 USD after the store currency changed.
  expect(
    checkConfirmedLines(lines, current({ currencyCode: "USD" })).problem,
  ).toBe("currency");
  expect(
    checkConfirmedLines(lines, current({ requiresShipping: false })).problem,
  ).toBe("shipping");
  // Runs recorded before #82 have no shipping setting to compare.
  expect(
    checkConfirmedLines(
      lines.map((line) => ({ ...line, requiresShipping: undefined })),
      current({ requiresShipping: false }),
    ).problem,
  ).toBeNull();
  // The same amount written differently is the same price.
  expect(checkConfirmedLines(lines, current({ price: "1000.0" }))).toEqual({
    problem: null,
    lineItems: [
      {
        variantId: variant(1).id,
        quantity: 2,
        label: "商品1",
        sku: null,
        unitPrice: "1000.0",
        testProduct: true,
        requiresShipping: true,
      },
    ],
  });
});

test("needs a shipping address only when a line needs shipping", () => {
  expect(needsShippingAddress([])).toBe(false);
  expect(needsShippingAddress([{ requiresShipping: false }])).toBe(false);
  // Lines recorded before #82 have no setting.
  expect(needsShippingAddress([{}])).toBe(false);
  expect(
    needsShippingAddress([
      { requiresShipping: false },
      { requiresShipping: true },
    ]),
  ).toBe(true);
});

test("quotes search terms so they are never search operators", () => {
  expect(searchTerm("Tシャツ")).toBe('("Tシャツ" OR sku:"Tシャツ")');
  expect(searchTerm('a" OR tag:x \\')).toBe(
    '("a\\" OR tag:x \\\\" OR sku:"a\\" OR tag:x \\\\")',
  );
});

test("adds a next page only to results of the same search", () => {
  const page = (ids: number[], nextCursor: string | null = "c") => ({
    variants: ids.map((n) => variant(n)),
    nextCursor,
    message: null,
  });
  const ids = (results: { variants: OrderVariant[] }) =>
    results.variants.map(({ id }) => Number(id.split("/").pop()));
  const shirts = receiveProductResults(
    null,
    { more: false, term: "シャツ", filter: "test" },
    page([1, 2], "c1"),
  );
  // The next page of the same search is added, without repeats.
  const more = receiveProductResults(
    shirts,
    { more: true, term: "シャツ", filter: "test" },
    page([2, 3], null),
  );
  expect(ids(more)).toEqual([1, 2, 3]);
  expect(more.nextCursor).toBeNull();
  // An answer for another term or filter replaces the results.
  for (const request of [
    { more: true, term: "パンツ", filter: "test" as const },
    { more: true, term: "シャツ", filter: "all" as const },
    { more: false, term: "シャツ", filter: "test" as const },
  ])
    expect(ids(receiveProductResults(shirts, request, page([9])))).toEqual([9]);

  // A cursor is used only with the search it came from.
  expect(nextPageCursor(shirts, " シャツ ", "test", false)).toBe("c1");
  expect(nextPageCursor(shirts, "パンツ", "test", false)).toBeNull();
  expect(nextPageCursor(shirts, "シャツ", "normal", false)).toBeNull();
  expect(nextPageCursor(shirts, "シャツ", "test", true)).toBeNull();
  expect(nextPageCursor(more, "シャツ", "test", false)).toBeNull();
  expect(
    nextPageCursor({ ...shirts, message: "error" }, "シャツ", "test", false),
  ).toBeNull();
});
