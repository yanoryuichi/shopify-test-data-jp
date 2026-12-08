import * as v from "valibot";
import { expect, test } from "vitest";

import {
  attributeProblems,
  inheritableTags,
  initialDuplicateInputs,
  orderAttributesSchema,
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
    inherit: { attributes: true, note: true, tags: false },
    attributes: source.attributes,
    note: "メモ",
  });
  // A choice changed for one source does not carry over to the next.
  first.inherit.tags = true;
  expect(initialDuplicateInputs(source).inherit.tags).toBe(false);
});
