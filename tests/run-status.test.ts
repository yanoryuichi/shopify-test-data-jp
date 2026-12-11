import { expect, test } from "vitest";

import {
  adminUrl,
  cleanupState,
  itemStatus,
  runProgress,
  runState,
} from "../app/run-status";

test("counts only settled resources as processed", () => {
  expect(
    runProgress("customers", [
      "completed",
      "address_failed",
      "addressing",
      "creating",
      "pending",
    ]),
  ).toEqual({
    total: 5,
    processed: 2,
    succeeded: 1,
    inProgress: 2,
    pending: 1,
  });
  expect(runProgress("orders", ["completed", "create_failed"])).toEqual({
    total: 2,
    processed: 2,
    succeeded: 1,
    inProgress: 0,
    pending: 0,
  });
  // A product waiting for its image is not done yet.
  expect(runProgress("products", ["media_processing"])).toMatchObject({
    processed: 0,
    inProgress: 1,
  });
});

test("never shows a run with unknown results or an error as completed", () => {
  expect(runState({ status: "completed", error: null, unknown: 0 })).toEqual(
    expect.objectContaining({ label: "完了", tone: "success" }),
  );
  expect(runState({ status: "completed", error: null, unknown: 1 })).toEqual(
    expect.objectContaining({ label: "結果不明あり", tone: "warning" }),
  );
  expect(
    runState({ status: "partial_failed", error: "processing", unknown: 0 }),
  ).toEqual(expect.objectContaining({ label: "停止", tone: "critical" }));
  expect(runState({ status: "running", error: null, unknown: 2 })).toEqual(
    expect.objectContaining({ label: "処理中", tone: "info" }),
  );
  expect(runState({ status: "failed", error: null, unknown: 0 }).tone).toBe(
    "critical",
  );
});

test("reads in-flight statuses as unknown once the job stopped", () => {
  expect(itemStatus("orders", "creating", true)).toEqual({
    label: "作成中",
    tone: "info",
  });
  expect(itemStatus("orders", "creating", false)).toEqual({
    label: "作成の結果不明",
    tone: "warning",
  });
  expect(itemStatus("customers", "address_failed", false).label).toBe(
    "顧客のみ作成済み",
  );
});

test("separates the deletion state from the generation result", () => {
  expect(cleanupState({ total: 0, removed: 0, unresolved: 0 })).toBeNull();
  expect(cleanupState({ total: 2, removed: 0, unresolved: 0 })?.label).toBe(
    "未削除",
  );
  expect(cleanupState({ total: 2, removed: 1, unresolved: 0 })?.label).toBe(
    "一部削除",
  );
  expect(cleanupState({ total: 2, removed: 1, unresolved: 1 })).toEqual({
    label: "削除できない対象あり",
    tone: "critical",
  });
  expect(cleanupState({ total: 2, removed: 2, unresolved: 0 })).toEqual({
    label: "削除済み",
    tone: "neutral",
  });
});

test("links only recorded resource IDs into the admin", () => {
  expect(adminUrl("orders", "gid://shopify/Order/12")).toBe(
    "shopify://admin/orders/12",
  );
  expect(adminUrl("customers", "gid://shopify/Customer/3")).toBe(
    "shopify://admin/customers/3",
  );
  expect(adminUrl("products", null)).toBeNull();
  expect(adminUrl("products", "javascript:alert(1)")).toBeNull();
});
