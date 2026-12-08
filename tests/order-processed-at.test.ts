import { expect, test } from "vitest";

import {
  formatJstInput,
  formatJstLabel,
  parseJstInput,
} from "../app/order-processed-at";

test("reads processed dates as Japan time", () => {
  expect(parseJstInput("2026-09-10T12:00")?.toISOString()).toBe(
    "2026-09-10T03:00:00.000Z",
  );
  // The day before in UTC.
  expect(parseJstInput("2026-10-01T08:59")?.toISOString()).toBe(
    "2026-09-30T23:59:00.000Z",
  );
  const date = new Date("2026-02-28T15:30:00Z");
  expect(formatJstInput(date)).toBe("2026-03-01T00:30");
  expect(formatJstLabel(date)).toBe("2026/03/01 00:30（日本時間）");
  expect(parseJstInput(formatJstInput(date))).toEqual(date);
});

test("rejects dates and times that do not exist", () => {
  for (const value of [
    "",
    "2026-02-29T12:00",
    "2026-04-31T12:00",
    "2026-09-10T24:00",
    "2026-09-10T12:60",
    "2026-09-10 12:00",
    "2026-09-10T12:00:00",
    "2026-09-10T12:00+09:00",
    "0050-01-01T00:00",
  ]) {
    expect(parseJstInput(value), value).toBeNull();
  }
});
