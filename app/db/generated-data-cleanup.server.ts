import { and, eq } from "drizzle-orm";

import db from "../db.server";
import {
  clearUnneededBaseEmail,
  getCustomerRun,
} from "./generated-customers.server";
import { getOrderRun } from "./generated-orders.server";
import {
  generatedCustomerTable as customers,
  generatedOrderTable as orders,
} from "./schema";

export type CleanupKind = "customers" | "orders";
type DeletionStatus = NonNullable<typeof customers.$inferSelect.deletionStatus>;

export function getCleanupRows(shop: string, runId: string, kind: CleanupKind) {
  const rows =
    kind === "orders"
      ? getOrderRun(shop, runId).map((row) => ({ ...row, id: row.orderId }))
      : getCustomerRun(shop, runId).map((row) => ({
          ...row,
          id: row.customerId,
          attemptedAt: null,
        }));
  const gid =
    kind === "orders"
      ? /^gid:\/\/shopify\/Order\/[0-9]+$/
      : /^gid:\/\/shopify\/Customer\/[0-9]+$/;
  return rows.flatMap(({ id, position, attemptedAt, deletionStatus }) =>
    id && gid.test(id) ? [{ id, position, attemptedAt, deletionStatus }] : [],
  );
}

export function isRemoved(status: DeletionStatus | null) {
  return status === "deleted" || status === "absent";
}

export function recordDeletion(
  shop: string,
  runId: string,
  kind: CleanupKind,
  target: { position: number; id: string },
  deletionStatus: DeletionStatus,
) {
  const table = kind === "orders" ? orders : customers;
  db.update(table)
    .set({
      deletionStatus,
      deletedAt: deletionStatus === "deleted" ? new Date() : null,
    })
    .where(
      and(
        eq(table.shop, shop),
        eq(table.runId, runId),
        eq(table.position, target.position),
        eq(
          kind === "orders" ? orders.orderId : customers.customerId,
          target.id,
        ),
      ),
    )
    .run();
  if (kind === "customers") clearUnneededBaseEmail(shop, runId);
}
