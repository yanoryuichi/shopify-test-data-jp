import { and, eq, inArray, isNotNull, lte, or, sql } from "drizzle-orm";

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
  getShopUninstall,
  hasShopSession,
} from "./sessions.server.ts";
import { removeUninstalledTestCustomers } from "./test-customers.server.ts";

const hourMs = 60 * 60_000;
// Shopify sends shop/redact this long after the uninstall.
const redactDelayMs = 48 * hourMs;
// How much later than that it may be triggered for a recorded uninstall.
const redactToleranceMs = 6 * hourMs;

/** Keeps the latest uninstall; deliveries may arrive late and out of order. */
function recordShopUninstall(shop: string, uninstalledAt: Date) {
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
 * Stops the store's jobs and erases its sessions, registrations and sensitive
 * inputs up to the uninstall. The rest waits for shop/redact. Repeating it
 * changes nothing.
 */
export function uninstallShop(shop: string, uninstalledAt: Date) {
  eraseWithOpenRequests(
    shop,
    uninstalledAt,
    () => {
      recordShopUninstall(shop, uninstalledAt);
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
 * The uninstall that shop/redact is about, and the time up to which data is
 * erased. The app may be in use again by the time it arrives, and the notice
 * of the uninstall may have been missed.
 */
function redactionTimes(shop: string, triggeredAt: Date) {
  const expected = new Date(triggeredAt.getTime() - redactDelayMs);
  const recorded = getShopUninstall(shop);
  // A record that is older than the tolerance is of an earlier uninstall: the
  // notice of this one was missed, so its time is estimated.
  const matches =
    !!recorded &&
    recorded <= triggeredAt &&
    recorded.getTime() >= expected.getTime() - redactToleranceMs;
  const uninstalledAt = matches ? recorded : expected;
  return {
    // Without a session the app was not used since, so nothing is newer.
    cutoff: hasShopSession(shop) ? uninstalledAt : triggeredAt,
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
  const { cutoff, dueFrom } = redactionTimes(shop, triggeredAt);
  eraseShopData(shop, cutoff, dueFrom);
}

/**
 * Erases the stores whose shop/redact did not arrive, or that are in use
 * again, in time for Shopify's limit counted from the uninstall.
 */
export function eraseUninstalledShops(now = new Date()) {
  const expired = db
    .select()
    .from(uninstalls)
    .where(lte(uninstalls.uninstalledAt, new Date(now.getTime() - holdLimitMs)))
    .all();
  for (const { shop, uninstalledAt } of expired)
    db.transaction(
      () => {
        eraseShopData(
          shop,
          hasShopSession(shop) ? uninstalledAt : now,
          uninstalledAt,
        );
        db.delete(uninstalls).where(eq(uninstalls.shop, shop)).run();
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

function eraseShopData(shop: string, cutoff: Date, dueFrom: Date) {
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
      // Without a session every entry is of the time before.
      eraseShopAuditLog(shop, hasShopSession(shop) ? cutoff : new Date());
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
