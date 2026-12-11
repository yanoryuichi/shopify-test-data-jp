import { expect, test } from "vitest";

import {
  adminUrl,
  cleanupState,
  itemStatus,
  pinConfirmation,
  runCounts,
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

test("does not count resources still to be processed as failed", () => {
  const statuses = [
    ...Array(6).fill("completed"),
    "creating",
    ...Array(3).fill("pending"),
  ];
  const counts = (active: boolean, completed = 6) =>
    runCounts({ kind: "customers", statuses, active, total: 10, completed });
  // 10 requested, 6 done, 1 in flight, 3 waiting: nothing has failed.
  expect(counts(true)).toEqual([
    { label: "生成依頼", value: 10 },
    { label: "成功", value: 6 },
    { label: "処理中", value: 1 },
    { label: "未処理", value: 3 },
  ]);
  // Settled failures are shown apart from those still running.
  expect(
    runCounts({
      kind: "customers",
      statuses: ["completed", "address_failed", "creating", "pending"],
      active: true,
      total: 4,
      completed: 1,
    }),
  ).toEqual([
    { label: "生成依頼", value: 4 },
    { label: "成功", value: 1 },
    { label: "処理中", value: 1 },
    { label: "未処理", value: 1 },
    { label: "失敗・要確認", value: 1 },
  ]);
  // Once stopped, what did not succeed is to be checked.
  expect(counts(false)).toEqual([
    { label: "生成依頼", value: 10 },
    { label: "成功", value: 6 },
    { label: "失敗・要確認", value: 4 },
  ]);
  expect(counts(false, 10)).toEqual([
    { label: "生成依頼", value: 10 },
    { label: "成功", value: 10 },
  ]);
});

test("keeps the targets of a confirmation as they were when it opened", () => {
  const items = [
    { position: 1, label: "山田 太郎", deletionStatus: null as string | null },
    { position: 2, label: "佐藤 花子", deletionStatus: "deleted" },
    { position: 3, label: "鈴木 一郎", deletionStatus: null },
  ];
  const pinned = pinConfirmation(
    { count: 2, confirmation: "hash", positions: [1, 3] },
    items,
  );
  expect(pinned).toEqual({
    count: 2,
    confirmation: "hash",
    targets: [items[0], items[2]],
  });
  // Details refreshed while confirming do not change what is listed.
  items[0].label = "変更後";
  items[2].deletionStatus = "deleted";
  items.push({ position: 4, label: "追加", deletionStatus: null });
  expect(pinned.targets.map(({ label }) => label)).toEqual([
    "山田 太郎",
    "鈴木 一郎",
  ]);
  expect(pinned.targets).toHaveLength(pinned.count);
});
