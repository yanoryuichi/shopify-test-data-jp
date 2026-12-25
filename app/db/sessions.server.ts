import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import db from "../db.server.ts";
import { sessionTable, shopUninstallTable as uninstalls } from "./schema.ts";

/** Deletes the sessions stored up to the given time; later ones stay. */
export function deleteShopSessions(shop: string, until: Date) {
  db.delete(sessionTable)
    .where(
      and(
        eq(sessionTable.shop, shop),
        or(isNull(sessionTable.updatedAt), lte(sessionTable.updatedAt, until)),
      ),
    )
    .run();
}

export function hasShopSession(shop: string) {
  return !!db
    .select({ id: sessionTable.id })
    .from(sessionTable)
    .where(eq(sessionTable.shop, shop))
    .get();
}

export function getShopUninstall(shop: string) {
  return db.select().from(uninstalls).where(eq(uninstalls.shop, shop)).get()
    ?.uninstalledAt;
}

/** False once everything of the store was erased, or if it never used the app. */
export const hasShopRecord = (shop: string) =>
  hasShopSession(shop) || !!getShopUninstall(shop);

export function updateSessionScope(shop: string, id: string, scope: string) {
  db.update(sessionTable)
    // The token was not issued again, so its time stays.
    .set({ scope, updatedAt: sql`${sessionTable.updatedAt}` })
    .where(and(eq(sessionTable.shop, shop), eq(sessionTable.id, id)))
    .run();
}
