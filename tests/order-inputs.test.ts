import * as v from "valibot";
import { expect, test } from "vitest";

import {
  attributeProblems,
  inheritableMetafields,
  inheritableTags,
  initialDuplicateInputs,
  orderAttributesSchema,
  previewMetafieldValue,
} from "../app/order-inputs";

test("finds blank and duplicate keys of additional details", () => {
  expect(
    attributeProblems([
      { key: "a", value: "" },
      { key: " a ", value: "x" },
      { key: "  ", value: "x" },
      { key: "b", value: "" },
      { key: "k".repeat(256), value: "" },
      { key: "c", value: "v".repeat(5001) },
    ]),
  ).toEqual([
    "duplicate",
    "duplicate",
    "blank",
    null,
    "key_length",
    "value_length",
  ]);
  expect(
    v.parse(orderAttributesSchema, [{ key: " a ", value: " x " }]),
  ).toEqual([{ key: "a", value: " x " }]);
  expect(
    v.safeParse(
      orderAttributesSchema,
      Array.from({ length: 51 }, (_, index) => ({
        key: String(index),
        value: "",
      })),
    ).success,
  ).toBe(false);
});

test("never copies the app's own tags", () => {
  expect(
    inheritableTags([
      "VIP",
      "testdata-jp",
      "TESTDATA-JP",
      "testdata-jp-order-run-1",
      "tdjp-abc-1",
      "testdata-jpx",
      "my-tdjp",
    ]),
  ).toEqual({
    tags: ["VIP", "testdata-jpx", "my-tdjp"],
    excluded: [
      "testdata-jp",
      "TESTDATA-JP",
      "testdata-jp-order-run-1",
      "tdjp-abc-1",
    ],
  });
});

test("starts each source order from the default choices", () => {
  const source = {
    attributes: [{ key: "配送希望日", value: "2026-12-24" }],
    note: "メモ",
  };
  const first = initialDuplicateInputs(source);
  expect(first).toEqual({
    inherit: { attributes: true, note: true, tags: false, metafields: false },
    attributes: source.attributes,
    note: "メモ",
  });
  // A choice changed for one source does not carry over to the next.
  first.inherit.tags = true;
  first.inherit.metafields = true;
  expect(initialDuplicateInputs(source).inherit).toMatchObject({
    tags: false,
    metafields: false,
  });
});

test("never copies metafields of other apps or references to people and orders", () => {
  const metafield = (namespace: string, key: string, type: string) => ({
    namespace,
    key,
    type,
    value: "x",
  });
  const copied = [
    metafield("custom", "gift", "single_line_text_field"),
    metafield("shopify--discovery", "rank", "number_integer"),
    metafield("custom", "item", "product_reference"),
    metafield("custom", "files", "list.file_reference"),
    metafield("custom", "entry", "metaobject_reference"),
    // Only the reserved prefix marks another app; a similar name does not.
    metafield("my-app--x", "flag", "boolean"),
  ];
  expect(
    inheritableMetafields(
      [
        ...copied,
        metafield("app--453004099585", "own", "single_line_text_field"),
        metafield("app--1--sub", "data", "json"),
        metafield("custom", "buyer", "customer_reference"),
        metafield("custom", "buyers", "list.customer_reference"),
        metafield("custom", "company", "company_reference"),
        metafield("custom", "orders", "list.order_reference"),
      ],
      false,
    ),
  ).toEqual({
    metafields: copied,
    excluded: [
      { namespace: "app--453004099585", key: "own", reason: "other_app" },
      { namespace: "app--1--sub", key: "data", reason: "other_app" },
      { namespace: "custom", key: "buyer", reason: "reference" },
      { namespace: "custom", key: "buyers", reason: "reference" },
      { namespace: "custom", key: "company", reason: "reference" },
      { namespace: "custom", key: "orders", reason: "reference" },
    ],
  });
  // With more than one request reads, nothing is copied.
  expect(inheritableMetafields(copied.slice(0, 1), true)).toEqual({
    metafields: [],
    excluded: [{ namespace: "custom", key: "gift", reason: "too_many" }],
  });
});

test("shortens long metafield values to one line", () => {
  expect(previewMetafieldValue(" 一行目\n二行目 ")).toBe("一行目 二行目");
  expect(previewMetafieldValue("あ".repeat(100))).toBe("あ".repeat(100));
  expect(previewMetafieldValue("😀".repeat(101))).toBe(`${"😀".repeat(100)}…`);
});
