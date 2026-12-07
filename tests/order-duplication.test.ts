import { expect, test } from "vitest";

import { currentSourceSearch } from "../app/order-duplication";

test("uses a source search result only for the order number in the field", () => {
  const result = { order: { name: "#1001" } };
  expect(currentSourceSearch(result, "#1001", "#1001", false)).toBe(result);
  expect(currentSourceSearch(result, "#1001", " #1001 ", false)).toBe(result);
  // Changed after a successful search: void until searched again.
  expect(currentSourceSearch(result, "#1001", "#1002", false)).toBeUndefined();
  // Changed while searching: the late result does not apply either.
  expect(currentSourceSearch(result, "#1001", "#1002", true)).toBeUndefined();
  expect(currentSourceSearch(result, "#1001", "#1001", true)).toBeUndefined();
  expect(currentSourceSearch(result, null, "#1001", false)).toBeUndefined();
  const next = { order: { name: "#1002" } };
  expect(currentSourceSearch(next, "#1002", "#1002", false)).toBe(next);
});
