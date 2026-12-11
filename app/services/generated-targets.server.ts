import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";

import {
  getCleanupRows,
  isRemoved,
  type CleanupKind,
} from "../db/generated-data-cleanup.server";
import {
  formatResourceLabel,
  readResourceLabels,
} from "./shopify/resource-labels.server";

type Run = { runId: string; kind: CleanupKind };

/**
 * Lists the recorded resources of each run, in the order of the given runs.
 * Order numbers and customer names are read from Shopify and never stored.
 */
export async function getRunTargets(
  admin: AdminApiContext,
  shop: string,
  runs: Run[],
  { readLabels = true } = {},
) {
  const recorded = runs.map(({ runId, kind }) => ({
    kind,
    rows: getCleanupRows(shop, runId, kind),
  }));
  const read = (kind: CleanupKind) => {
    const ids = recorded
      .filter((run) => readLabels && run.kind === kind)
      .flatMap((run) => run.rows)
      .filter((row) => !isRemoved(row.deletionStatus))
      .map((row) => row.id);
    return readResourceLabels(admin, kind, [...new Set(ids)]);
  };
  const labels = new Map([
    ...(await read("orders")),
    ...(await read("customers")),
    ...(await read("products")),
  ]);
  return recorded.map(({ rows }) =>
    rows.map(({ id, position, deletionStatus }) => ({
      position,
      label: labels.has(id)
        ? formatResourceLabel(labels.get(id)!)
        : `ID ${id.split("/").at(-1)}`,
      deletionStatus,
    })),
  );
}
