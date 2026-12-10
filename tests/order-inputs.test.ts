import * as v from "valibot";
import { expect, test } from "vitest";

import {
  attributeProblems,
  confirmMetafields,
  copiedMetafieldProblem,
  inheritableMetafields,
  inheritableTags,
  initialDuplicateInputs,
  metafieldValueProblem,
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

test("checks entered metafield values by type", () => {
  const valid: [Parameters<typeof metafieldValueProblem>[0], string][] = [
    ["single_line_text_field", "テスト"],
    ["multi_line_text_field", "一行目\n二行目"],
    ["multi_line_text_field", "一行目\r二行目"],
    ["multi_line_text_field", "一行目\r\n二行目"],
    ["number_integer", "-9007199254740991"],
    ["number_integer", "+10"],
    ["number_decimal", "9999999999999.999999999"],
    ["number_decimal", "-10"],
    ["boolean", "false"],
    ["date", "2024-02-29"],
    ["date_time", "2024-01-01T12:30:00"],
    ["date_time", "2024-01-01T12:30"],
    ["date_time", "2024-01-01T12:30:00.5+09:00"],
    ["date_time", "2024-01-01T12:30:00Z"],
    ["json", "null"],
    ["json", "0"],
    ["json", '{"ingredient": "flour"}'],
    ["list.single_line_text_field", "[]"],
    ["list.number_integer", '["10", "20"]'],
    ["list.date", '["2022-01-01"]'],
  ];
  for (const [type, value] of valid)
    expect(metafieldValueProblem(type, value), `${type} ${value}`).toBeNull();

  const invalid: [
    Parameters<typeof metafieldValueProblem>[0],
    string,
    string,
  ][] = [
    // Blank values are never turned into leaving the metafield out.
    ["single_line_text_field", " ", "blank"],
    // Only multi-line text may break lines.
    ["single_line_text_field", "一行目\n二行目", "format"],
    ["single_line_text_field", "一行目\r二行目", "format"],
    ["single_line_text_field", "一行目\r\n二行目", "format"],
    ["single_line_text_field", "末尾\n", "format"],
    ["json", "", "blank"],
    ["list.date", "\n", "blank"],
    ["number_integer", "9007199254740992", "format"],
    ["number_integer", "1.5", "format"],
    ["number_decimal", "1.0000000001", "format"],
    ["number_decimal", "10000000000000", "format"],
    ["number_decimal", "1e3", "format"],
    ["boolean", "TRUE", "format"],
    ["date", "2023-02-29", "format"],
    ["date", "2024/01/01", "format"],
    ["date_time", "2024-01-01", "format"],
    ["date_time", "2024-01-01T24:00:00", "format"],
    ["json", "{", "format"],
    ["list.single_line_text_field", '"a"', "format"],
    ["list.number_decimal", '{"0": "1"}', "format"],
    ["single_line_text_field", "あ".repeat(65537), "length"],
    // Bytes, not characters, count for JSON.
    ["json", JSON.stringify("あ".repeat(44000)), "length"],
  ];
  for (const [type, value, problem] of invalid)
    expect(
      metafieldValueProblem(type, value),
      `${type} ${value.slice(0, 20)}`,
    ).toBe(problem);
  expect(
    metafieldValueProblem("single_line_text_field", "あ".repeat(65536)),
  ).toBeNull();
});

test("never checks an unchanged value, and never allows editing other types", () => {
  const read = (type: string, value: string) => ({
    namespace: "custom",
    key: "x",
    type,
    value,
  });
  // Shopify's own value is used as it was read, whatever its format.
  expect(
    copiedMetafieldProblem(
      read("date_time", "2024-01-01T12:30:00+00:00"),
      "2024-01-01T12:30:00+00:00",
    ),
  ).toBeNull();
  expect(
    copiedMetafieldProblem(read("rich_text_field", "{}"), "{}"),
  ).toBeNull();
  expect(copiedMetafieldProblem(read("rich_text_field", "{}"), "{ }")).toBe(
    "read_only",
  );
  expect(
    copiedMetafieldProblem(read("list.product_reference", "[]"), '["x"]'),
  ).toBe("read_only");
  expect(copiedMetafieldProblem(read("number_integer", "1"), "x")).toBe(
    "format",
  );
});

test("confirms metafields left out or edited, and nothing else", () => {
  const source = [
    {
      namespace: "custom",
      key: "message",
      type: "multi_line_text_field",
      value: "元の値",
    },
    {
      namespace: "custom",
      key: "item",
      type: "product_reference",
      value: "gid://shopify/Product/5",
    },
    { namespace: "shopify--x", key: "flag", type: "boolean", value: "true" },
  ];
  const edited = [
    { ...source[0], value: "編集した値" },
    { ...source[2], value: "false" },
  ];
  expect(confirmMetafields(source, edited)).toEqual({ metafields: edited });
  expect(confirmMetafields(source, [])).toEqual({ metafields: [] });
  expect(confirmMetafields(source, source)).toEqual({ metafields: source });
  // Extra properties from the client are dropped.
  expect(
    confirmMetafields(source, [{ ...source[0], ownerId: "x" } as never]),
  ).toEqual({ metafields: [source[0]] });

  // Wrong input from the client.
  expect(confirmMetafields(source, [source[0], source[0]])).toEqual({
    problem: "invalid",
  });
  expect(confirmMetafields(source, [{ ...source[0], value: " " }])).toEqual({
    problem: "invalid",
  });
  expect(confirmMetafields(source, [{ ...source[2], value: "yes" }])).toEqual({
    problem: "invalid",
  });
  // What the source no longer offers, or read-only values that differ.
  expect(confirmMetafields(source, [{ ...source[0], key: "added" }])).toEqual({
    problem: "changed",
  });
  expect(
    confirmMetafields(source, [
      { ...source[0], type: "single_line_text_field" },
    ]),
  ).toEqual({ problem: "changed" });
  expect(
    confirmMetafields(source, [
      { ...source[1], value: "gid://shopify/Product/6" },
    ]),
  ).toEqual({ problem: "changed" });

  // Line breaks sent straight to the action are refused for single-line text.
  const singleLine = {
    namespace: "custom",
    key: "label",
    type: "single_line_text_field",
    value: "一行",
  };
  for (const value of ["改\n行", "改\r行", "改\r\n行"])
    expect(confirmMetafields([singleLine], [{ ...singleLine, value }])).toEqual(
      { problem: "invalid" },
    );
  expect(
    confirmMetafields(source, [{ ...source[0], value: "改\r\n行" }]),
  ).toEqual({ metafields: [{ ...source[0], value: "改\r\n行" }] });
});
