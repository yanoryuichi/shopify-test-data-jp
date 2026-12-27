import { createHash } from "node:crypto";

import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";

import { recordUserAudit } from "../db/audit-log.server";
import {
  getCleanupRows,
  isRemoved,
  recordDeletion,
  type CleanupKind,
} from "../db/generated-data-cleanup.server";
import { mayHaveRemainingOrder } from "../db/generated-orders.server";
import {
  getGenerationJob,
  hasRunningGenerationJob,
} from "../db/generation-jobs.server";
import {
  deleteGeneratedResource,
  readCleanupTargets,
} from "./shopify/generated-data-delete.server";

const shopsInCleanup = new Set<string>();
const orderLookupWindowMs = 60 * 24 * 60 * 60 * 1000;

export function getShopsInCleanup() {
  return [...shopsInCleanup];
}

export function getCleanupPlan(shop: string, runId: string, kind: CleanupKind) {
  const job = getGenerationJob(shop, runId);
  // Only customer runs may predate jobs.
  if ((job && job.kind !== kind) || (!job && kind !== "customers")) return;
  if (job?.status === "running" || job?.status === "pending") return;
  const rows = getCleanupRows(shop, runId, kind).filter(
    (row) => !isRemoved(row.deletionStatus),
  );
  const ids = rows.map(({ id }) => id);
  if (!rows.length || new Set(ids).size !== ids.length) return;
  const confirmation = createHash("sha256")
    .update(
      JSON.stringify([
        shop,
        runId,
        kind,
        rows.map(({ position, id, deletionStatus }) => [
          position,
          id,
          deletionStatus,
        ]),
      ]),
    )
    .digest("hex");
  return { rows, ids, confirmation };
}

type CleanupPlan = NonNullable<ReturnType<typeof getCleanupPlan>>;
export type CleanupTarget = { runId: string; kind: CleanupKind };

// Orders go first so that customers whose orders were deleted can be deleted.
const cleanupOrder: CleanupKind[] = ["orders", "customers", "products"];

/**
 * Deletes the selected runs' recorded data in the order orders → customers →
 * products. Every run must still match the plan the user confirmed.
 */
export async function cleanSelectedGeneratedData(
  admin: AdminApiContext,
  shop: string,
  targets: (CleanupTarget & { confirmation: string })[],
  onRemoved: (kind: CleanupKind) => void = () => {},
) {
  if (shopsInCleanup.has(shop) || hasRunningGenerationJob(shop))
    return "busy" as const;
  if (new Set(targets.map(({ runId }) => runId)).size !== targets.length)
    return "stale" as const;
  const plans: { runId: string; kind: CleanupKind; plan: CleanupPlan }[] = [];
  for (const { runId, kind, confirmation } of targets) {
    const plan = getCleanupPlan(shop, runId, kind);
    if (!plan || plan.confirmation !== confirmation) return "stale" as const;
    plans.push({ runId, kind, plan });
  }
  if (!plans.length) return "stale" as const;
  plans.sort(
    (a, b) => cleanupOrder.indexOf(a.kind) - cleanupOrder.indexOf(b.kind),
  );
  shopsInCleanup.add(shop);
  try {
    // Each run is looked up just before its deletion, after the runs before it.
    for (const { runId, kind, plan } of plans)
      await cleanRun(admin, shop, runId, kind, plan, onRemoved);
    return "recorded" as const;
  } finally {
    shopsInCleanup.delete(shop);
  }
}

type Outcome = Awaited<ReturnType<typeof cleanSelectedGeneratedData>>;

/**
 * Deletes for the signed-in user and records it in the audit log, also when a
 * lost authorization interrupts it halfway.
 */
export async function cleanGeneratedDataAs(
  user: Parameters<typeof recordUserAudit>[0],
  admin: AdminApiContext,
  targets: (CleanupTarget & { confirmation: string })[],
) {
  const { shop } = user.session;
  // Only what this deletion covers, without what was removed before. Counted
  // here, not read back afterwards: Shopify may send customers/redact during
  // the deletion, which erases the records of what was deleted.
  const counts = { customers: 0, orders: 0, products: 0 };
  const totals = { ...counts };
  for (const { runId, kind } of targets)
    totals[kind] += getCleanupRows(shop, runId, kind).filter(
      (row) => !isRemoved(row.deletionStatus),
    ).length;
  let outcome: Outcome | "interrupted" = "interrupted";
  try {
    outcome = await cleanSelectedGeneratedData(admin, shop, targets, (kind) => {
      counts[kind] += 1;
    });
    return outcome;
  } finally {
    // Products are no customer data.
    for (const [kind, dataType] of [
      ["orders", "order"],
      ["customers", "customer"],
    ] as const) {
      if (!targets.some((target) => target.kind === kind)) continue;
      const removed = counts[kind];
      const refused = outcome === "busy" || outcome === "stale";
      recordUserAudit(
        user,
        "delete",
        dataType,
        refused || !removed
          ? "failed"
          : removed === totals[kind]
            ? "succeeded"
            : "partial",
      );
    }
  }
}

async function cleanRun(
  admin: AdminApiContext,
  shop: string,
  runId: string,
  kind: CleanupKind,
  plan: CleanupPlan,
  onRemoved: (kind: CleanupKind) => void,
) {
  const record = (
    row: CleanupPlan["rows"][number],
    status: Parameters<typeof recordDeletion>[4],
  ) => {
    recordDeletion(shop, runId, kind, row, status);
    if (isRemoved(status)) onRemoved(kind);
  };
  const nodes = await readCleanupTargets(admin, kind, plan.ids);
  for (const [index, row] of plan.rows.entries()) {
    const node = nodes?.[index];
    if (node === null) {
      // An order outside the standard read window may be invisible even if it still exists.
      const age = row.attemptedAt
        ? Date.now() - row.attemptedAt.getTime()
        : Infinity;
      const orderInWindow = age >= 0 && age < orderLookupWindowMs;
      record(row, kind !== "orders" || orderInWindow ? "absent" : "unknown");
      continue;
    }

    // Shopify may accept the deletion of a customer that still has test orders.
    // The redaction that follows erases the records needed to delete them.
    if (kind === "customers" && mayHaveRemainingOrder(shop, row.id)) {
      record(row, "blocked");
      continue;
    }

    // Products are deleted on their own, even when orders refer to them.
    const eligible =
      kind === "orders"
        ? node?.test
        : kind === "customers"
          ? node?.canDelete
          : node && true;
    if (eligible !== true) {
      record(row, eligible === false ? "blocked" : "unknown");
      continue;
    }

    // After an interruption, a fresh lookup is required before trying again.
    record(row, "unknown");
    const result = await deleteGeneratedResource(admin, kind, row.id);
    record(row, result);
  }
}
