import * as v from "valibot";
import { expect, test } from "vitest";

// Use the count schema from the development guide until the app has its own.
const countSchema = v.pipe(
  v.string(),
  v.trim(),
  v.regex(/^[0-9]+$/),
  v.transform(Number),
  v.safeInteger(),
  v.minValue(1),
);

test.each([
  [" 10 ", 10],
  ["1", 1],
  [String(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER],
])("parses the form count %j as %i", (input, count) => {
  const form = new FormData();
  form.set("count", input);

  expect(v.parse(countSchema, form.get("count"))).toBe(count);
});

test.each([
  null,
  "",
  "   ",
  "0",
  "-1",
  "1.5",
  "1e2",
  "12件",
  String(Number.MAX_SAFE_INTEGER + 1),
])("rejects the form count %j", (input) => {
  const form = new FormData();
  if (input !== null) {
    form.set("count", input);
  }

  expect(v.safeParse(countSchema, form.get("count")).success).toBe(false);
});
