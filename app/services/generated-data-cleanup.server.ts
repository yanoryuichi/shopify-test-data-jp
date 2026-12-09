import { createHash } from "node:crypto";

import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";

import {
  getCleanupRows,
  isRemoved,
  recordDeletion,
  type CleanupKind,
} from "../db/generated-data-cleanup.server";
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
        rows.map(({ position, id }) => [position, id]),
      ]),
    )
    .digest("hex");
  return { rows, ids, confirmation };
}

export async function cleanGeneratedData(
  admin: AdminApiContext,
  shop: string,
  runId: string,
  kind: CleanupKind,
  confirmation: string,
) {
  if (shopsInCleanup.has(shop) || hasRunningGenerationJob(shop))
    return "busy" as const;
  const plan = getCleanupPlan(shop, runId, kind);
  if (!plan || plan.confirmation !== confirmation) return "stale" as const;
  shopsInCleanup.add(shop);
  try {
    const nodes = await readCleanupTargets(admin, kind, plan.ids);
    for (const [index, row] of plan.rows.entries()) {
      const node = nodes?.[index];
      if (node === null) {
        // An order outside the standard read window may be invisible even if it still exists.
        const age = row.attemptedAt
          ? Date.now() - row.attemptedAt.getTime()
          : Infinity;
        const orderInWindow = age >= 0 && age < orderLookupWindowMs;
        recordDeletion(
          shop,
          runId,
          kind,
          row,
          kind !== "orders" || orderInWindow ? "absent" : "unknown",
        );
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
        recordDeletion(
          shop,
          runId,
          kind,
          row,
          eligible === false ? "blocked" : "unknown",
        );
        continue;
      }

      // After an interruption, a fresh lookup is required before trying again.
      recordDeletion(shop, runId, kind, row, "unknown");
      const result = await deleteGeneratedResource(admin, kind, row.id);
      recordDeletion(shop, runId, kind, row, result);
    }
    return "recorded" as const;
  } finally {
    shopsInCleanup.delete(shop);
  }
}
