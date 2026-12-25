import { and, asc, desc, eq, isNotNull } from "drizzle-orm";

import db from "../db.server.ts";
import { generatedOrderTable as orders } from "./schema.ts";

type Order = typeof orders.$inferSelect;

export function getOrderRun(shop: string, runId: string) {
  return db
    .select()
    .from(orders)
    .where(and(eq(orders.shop, shop), eq(orders.runId, runId)))
    .orderBy(asc(orders.position))
    .all();
}

export function getLastOrderAttempt(shop: string) {
  return db
    .select({ at: orders.attemptedAt })
    .from(orders)
    .where(and(eq(orders.shop, shop), isNotNull(orders.attemptedAt)))
    .orderBy(desc(orders.attemptedAt))
    .get()?.at;
}

export function transitionOrder(
  row: Order,
  status: Order["status"],
  orderId = row.orderId,
  rejection: Order["rejection"] = null,
) {
  return db
    .update(orders)
    .set({
      status,
      orderId,
      rejection,
      attemptedAt: status === "creating" ? new Date() : row.attemptedAt,
    })
    .where(
      and(
        eq(orders.shop, row.shop),
        eq(orders.runId, row.runId),
        eq(orders.position, row.position),
        eq(orders.status, row.status),
      ),
    )
    .returning()
    .get();
}

/** Records the customer of an order that was not attempted yet. */
export function assignOrderCustomer(row: Order, customerId: string) {
  return db
    .update(orders)
    .set({ customerId })
    .where(
      and(
        eq(orders.shop, row.shop),
        eq(orders.runId, row.runId),
        eq(orders.position, row.position),
        eq(orders.status, "pending"),
      ),
    )
    .returning()
    .get();
}
