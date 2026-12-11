import * as v from "valibot";
import { expect, test } from "vitest";

import {
  addOrderLines,
  checkConfirmedLines,
  confirmedLinesSchema,
  lineCounts,
  linesTotal,
  lineSubtotal,
  orderLinesMax,
  orderLinesReady,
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
    testProduct: true,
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
  ])
    expect(v.safeParse(confirmedLinesSchema, lines).success).toBe(false);
});

test("never replaces a changed or missing variant", () => {
  const lines = [
    {
      variantId: variant(1).id,
      quantity: 2,
      unitPrice: "1000.00",
      testProduct: true,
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
      },
    ],
  });
});

test("quotes search terms so they are never search operators", () => {
  expect(searchTerm("Tシャツ")).toBe('("Tシャツ" OR sku:"Tシャツ")');
  expect(searchTerm('a" OR tag:x \\')).toBe(
    '("a\\" OR tag:x \\\\" OR sku:"a\\" OR tag:x \\\\")',
  );
});
