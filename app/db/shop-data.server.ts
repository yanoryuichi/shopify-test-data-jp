import { and, asc, eq, inArray, isNotNull, lte, or, sql } from "drizzle-orm";

import db from "../db.server.ts";
import { eraseShopAuditLog, recordAudit } from "./audit-log.server.ts";
import { getRunIdsUntil } from "./customer-data.server.ts";
import {
  eraseWithOpenRequests,
  holdLimitMs,
  limitOpenRequests,
} from "./data-requests.server.ts";
import { stopUninstalledShopJobs } from "./generation-jobs.server.ts";
import {
  customerDataRequestTable as requests,
  generatedCustomerTable as customers,
  generatedOrderTable as orders,
  generatedProductTable as products,
  generationJobTable as jobs,
  shopUninstallTable as uninstalls,
} from "./schema.ts";
import {
  deleteShopSessions,
  getShopUninstalls,
  wasReinstalled,
} from "./sessions.server.ts";
import { removeUninstalledTestCustomers } from "./test-customers.server.ts";

const hourMs = 60 * 60_000;
// Shopify sends shop/redact this long after the uninstall.
const redactDelayMs = 48 * hourMs;
// How much later than that it may be triggered for a recorded uninstall.
const redactToleranceMs = 6 * hourMs;

/**
 * Stops the store's jobs and erases its sessions, registrations and sensitive
 * inputs up to the uninstall. The rest waits for shop/redact. Repeating it
 * changes nothing.
 */
export function uninstallShop(shop: string, uninstalledAt: Date) {
  eraseWithOpenRequests(
    shop,
    uninstalledAt,
    () => {
      // Every uninstall is kept until its own deadline.
      db.insert(uninstalls)
        .values({ shop, uninstalledAt })
        .onConflictDoNothing()
        .run();
      stopUninstalledShopJobs(shop, uninstalledAt);
      // Registrations are confirmed again after a reinstall.
      removeUninstalledTestCustomers(shop, uninstalledAt);
      deleteShopSessions(shop, uninstalledAt);
      limitOpenRequests(shop, uninstalledAt);
    },
    // Only requests that lose data; the others are left as they are.
    () => false,
  );
}

/**
 * The uninstall that shop/redact is about, and when its erasure became due.
 * The app may be in use again or uninstalled once more by the time it
 * arrives, and the notice of the uninstall may have been missed.
 */
function redactedUninstall(shop: string, triggeredAt: Date) {
  const expected = new Date(triggeredAt.getTime() - redactDelayMs);
  // Records older than the tolerance are of earlier uninstalls.
  const recorded = getShopUninstalls(shop).filter(
    (at) =>
      at <= triggeredAt &&
      at.getTime() >= expected.getTime() - redactToleranceMs,
  );
  // The last one that is old enough. If all are later, or there is none, the
  // notice of this one was missed.
  const uninstalledAt =
    recorded.filter((at) => at <= expected).at(-1) ?? recorded[0] ?? expected;
  return {
    uninstalledAt,
    // The store was uninstalled at the expected time at the latest, even if
    // the record is of a later uninstall.
    dueFrom: uninstalledAt < expected ? uninstalledAt : expected,
  };
}

/**
 * Erases what the app holds about a store up to its uninstall. Nothing in
 * Shopify is changed. Repeating it changes nothing.
 */
export function redactShop(shop: string, triggeredAt: Date) {
  const { uninstalledAt, dueFrom } = redactedUninstall(shop, triggeredAt);
  eraseShopData(shop, uninstalledAt, dueFrom, triggeredAt);
}

/**
 * Erases the stores whose shop/redact did not arrive, or that are in use
 * again, in time for Shopify's limit counted from each uninstall.
 */
export function eraseUninstalledShops(now = new Date()) {
  const expired = db
    .select()
    .from(uninstalls)
    .where(lte(uninstalls.uninstalledAt, new Date(now.getTime() - holdLimitMs)))
    .orderBy(asc(uninstalls.uninstalledAt))
    .all();
  for (const { shop, uninstalledAt } of expired)
    db.transaction(
      () => {
        eraseShopData(shop, uninstalledAt, uninstalledAt, now);
        db.delete(uninstalls)
          .where(
            and(
              eq(uninstalls.shop, shop),
              eq(uninstalls.uninstalledAt, uninstalledAt),
            ),
          )
          .run();
        recordAudit({
          shop,
          actor: "system",
          action: "erase",
          dataType: "shop",
          at: now,
        });
      },
      { behavior: "immediate" },
    );
}

/**
 * Erases a store's data up to the uninstall, or all of it, up to the given
 * end, if the app was not used since.
 */
function eraseShopData(
  shop: string,
  uninstalledAt: Date,
  dueFrom: Date,
  end: Date,
) {
  const cutoff = wasReinstalled(shop, uninstalledAt) ? uninstalledAt : end;
  const isEarlier = ({ receivedAt }: { receivedAt: Date }) =>
    receivedAt <= cutoff;
  eraseWithOpenRequests(
    shop,
    dueFrom,
    () => {
      const runIds = getRunIdsUntil(shop, cutoff);
      const listed = sql`(select value from json_each(${JSON.stringify(runIds)}))`;
      for (const table of [customers, orders, products, jobs])
        db.delete(table)
          .where(and(eq(table.shop, shop), inArray(table.runId, listed)))
          .run();
      removeUninstalledTestCustomers(shop, cutoff);
      deleteShopSessions(shop, cutoff);
      limitOpenRequests(shop, cutoff);
      // The session of a missed uninstall may be gone only now.
      const reinstalled = wasReinstalled(shop, cutoff);
      // Otherwise every entry is of the time before.
      eraseShopAuditLog(shop, reinstalled ? cutoff : new Date());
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
      // After a reinstall, late deliveries still need the time, and a later
      // uninstall has its own deadline.
      if (!reinstalled)
        db.delete(uninstalls).where(eq(uninstalls.shop, shop)).run();
    },
    isEarlier,
    true,
  );
}
