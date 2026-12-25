import { and, eq } from "drizzle-orm";

import db from "../db.server.ts";
import {
  clearUnneededBaseEmail,
  getCustomerRun,
} from "./generated-customers.server.ts";
import { getOrderRun } from "./generated-orders.server.ts";
import { getProductRun } from "./generated-products.server.ts";
import {
  generatedCustomerTable as customers,
  generatedOrderTable as orders,
  generatedProductTable as products,
} from "./schema.ts";

export type CleanupKind = "customers" | "orders" | "products";

const gidPatterns = {
  customers: /^gid:\/\/shopify\/Customer\/[0-9]+$/,
  orders: /^gid:\/\/shopify\/Order\/[0-9]+$/,
  products: /^gid:\/\/shopify\/Product\/[0-9]+$/,
};

function getRecordedRows(shop: string, runId: string, kind: CleanupKind) {
  switch (kind) {
    case "orders":
      return getOrderRun(shop, runId).map((row) => ({
        ...row,
        id: row.orderId,
      }));
    case "customers":
      return getCustomerRun(shop, runId).map((row) => ({
        ...row,
        id: row.customerId,
        attemptedAt: null,
      }));
    case "products": {
      // A product run makes a single product.
      const row = getProductRun(shop, runId);
      return row ? [{ ...row, id: row.productId, position: 1 }] : [];
    }
  }
}
type DeletionStatus = NonNullable<typeof customers.$inferSelect.deletionStatus>;

export function getCleanupRows(shop: string, runId: string, kind: CleanupKind) {
  const rows = getRecordedRows(shop, runId, kind);
  const gid = gidPatterns[kind];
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
  const values = {
    deletionStatus,
    deletedAt: deletionStatus === "deleted" ? new Date() : null,
  };
  if (kind === "products") {
    db.update(products)
      .set(values)
      .where(
        and(
          eq(products.shop, shop),
          eq(products.runId, runId),
          eq(products.productId, target.id),
        ),
      )
      .run();
    return;
  }
  const table = kind === "orders" ? orders : customers;
  db.update(table)
    .set(values)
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
