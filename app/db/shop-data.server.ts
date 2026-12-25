import { and, eq, inArray, isNotNull, lte, or, sql } from "drizzle-orm";

import db from "../db.server";
import { eraseWithOpenRequests } from "./data-requests.server";
import {
  customerDataRequestTable as requests,
  generatedCustomerTable as customers,
  generatedOrderTable as orders,
  generatedProductTable as products,
  generationJobTable as jobs,
  shopUninstallTable as uninstalls,
} from "./schema";
import { deleteShopSessions, hasShopSession } from "./sessions.server";
import { removeUninstalledTestCustomers } from "./test-customers.server";

const dayMs = 24 * 60 * 60_000;

/** Keeps the latest uninstall; deliveries may arrive late and out of order. */
export function recordShopUninstall(shop: string, uninstalledAt: Date) {
  db.insert(uninstalls)
    .values({ shop, uninstalledAt })
    .onConflictDoUpdate({
      target: uninstalls.shop,
      set: {
        uninstalledAt: sql`max(${uninstalls.uninstalledAt}, excluded."uninstalledAt")`,
      },
    })
    .run();
}

/**
 * The time up to which the store's data belongs to the uninstall that
 * shop/redact is about. Shopify sends it 48 hours after the uninstall, when
 * the app may be in use again.
 */
function redactionCutoff(shop: string, triggeredAt: Date) {
  // Without a session the app was not used since, so nothing is newer.
  if (!hasShopSession(shop)) return triggeredAt;
  const recorded = db
    .select()
    .from(uninstalls)
    .where(eq(uninstalls.shop, shop))
    .get()?.uninstalledAt;
  const age = recorded ? triggeredAt.getTime() - recorded.getTime() : Infinity;
  // An older record is of an earlier uninstall: the notice of this one was
  // missed.
  return recorded && age >= 0 && age < 7 * dayMs
    ? recorded
    : new Date(triggeredAt.getTime() - 2 * dayMs);
}

/**
 * Erases what the app holds about a store up to its uninstall. Nothing in
 * Shopify is changed. Repeating it changes nothing.
 */
export function redactShop(shop: string, triggeredAt: Date, now = new Date()) {
  const cutoff = redactionCutoff(shop, triggeredAt);
  const isEarlier = ({ receivedAt }: { receivedAt: Date }) =>
    receivedAt <= cutoff;
  eraseWithOpenRequests(
    shop,
    now,
    () => {
      // A retry after a reinstall renews queuedAt, so the rows count too.
      const runIds = [
        ...db
          .select({ runId: jobs.runId })
          .from(jobs)
          .where(and(eq(jobs.shop, shop), lte(jobs.queuedAt, cutoff)))
          .all(),
        ...db
          .select({ runId: customers.runId })
          .from(customers)
          .where(
            and(eq(customers.shop, shop), lte(customers.createdAt, cutoff)),
          )
          .all(),
        ...db
          .select({ runId: orders.runId })
          .from(orders)
          .where(and(eq(orders.shop, shop), lte(orders.attemptedAt, cutoff)))
          .all(),
        ...db
          .select({ runId: products.runId })
          .from(products)
          .where(and(eq(products.shop, shop), lte(products.createdAt, cutoff)))
          .all(),
      ].map(({ runId }) => runId);
      const listed = sql`(select value from json_each(${JSON.stringify(runIds)}))`;
      for (const table of [customers, orders, products, jobs])
        db.delete(table)
          .where(and(eq(table.shop, shop), inArray(table.runId, listed)))
          .run();
      removeUninstalledTestCustomers(shop, cutoff);
      deleteShopSessions(shop, cutoff);
      // Open requests stay for their answer.
      db.delete(requests)
        .where(
          and(
            eq(requests.shop, shop),
            lte(requests.receivedAt, cutoff),
            or(isNotNull(requests.completedAt), isNotNull(requests.erasedAt)),
          ),
        )
        .run();
      // While the app is in use again, a redelivery still needs the time.
      if (!hasShopSession(shop))
        db.delete(uninstalls).where(eq(uninstalls.shop, shop)).run();
    },
    isEarlier,
    true,
  );
}
