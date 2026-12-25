import { and, desc, eq, lte } from "drizzle-orm";

import db from "../db.server.ts";
import { testCustomerTable as testCustomers } from "./schema.ts";

export const customerGidPattern = /^gid:\/\/shopify\/Customer\/[0-9]+$/;

/** Registrations of the store, most recently registered first. */
export function getTestCustomers(shop: string) {
  return db
    .select({
      id: testCustomers.customerId,
      registeredAt: testCustomers.registeredAt,
    })
    .from(testCustomers)
    .where(eq(testCustomers.shop, shop))
    .orderBy(desc(testCustomers.registeredAt), desc(testCustomers.customerId))
    .all();
}

/** Registered customer IDs of the store, most recently registered first. */
export const getTestCustomerIds = (shop: string) =>
  getTestCustomers(shop).map(({ id }) => id);

export function isTestCustomer(shop: string, customerId: string) {
  return !!db
    .select({ id: testCustomers.customerId })
    .from(testCustomers)
    .where(
      and(
        eq(testCustomers.shop, shop),
        eq(testCustomers.customerId, customerId),
      ),
    )
    .get();
}

/** False when the customer was already registered; the first date stays. */
export function registerTestCustomer(shop: string, customerId: string) {
  return !!db
    .insert(testCustomers)
    .values({ shop, customerId, registeredAt: new Date() })
    .onConflictDoNothing()
    .returning()
    .get();
}

/** Removes the registration only; the customer in Shopify is left alone. */
export function unregisterTestCustomer(shop: string, customerId: string) {
  return !!db
    .delete(testCustomers)
    .where(
      and(
        eq(testCustomers.shop, shop),
        eq(testCustomers.customerId, customerId),
      ),
    )
    .returning()
    .get();
}

/**
 * Removes the registrations made up to the uninstall. Registrations made
 * after a reinstall stay, so that a late redelivery leaves them alone.
 */
export function removeUninstalledTestCustomers(
  shop: string,
  uninstalledAt: Date,
) {
  db.delete(testCustomers)
    .where(
      and(
        eq(testCustomers.shop, shop),
        lte(testCustomers.registeredAt, uninstalledAt),
      ),
    )
    .run();
}
