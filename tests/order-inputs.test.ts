import * as v from "valibot";
import { expect, test } from "vitest";

import {
  attributeProblems,
  inheritableTags,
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
