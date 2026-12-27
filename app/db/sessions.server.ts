import { and, asc, eq, gt, isNull, lte, ne, or, sql } from "drizzle-orm";
import db from "../db.server.ts";
import { sessionTable, shopUninstallTable as uninstalls } from "./schema.ts";

/**
 * Deletes a session whose access token Shopify refused. One stored since, such
 * as that of a reinstall, has the same ID but another refresh token, and stays.
 */
export function deleteRefusedSession(id: string, refreshToken?: string) {
  db.delete(sessionTable)
    .where(
      and(
        eq(sessionTable.id, id),
        refreshToken
          ? eq(sessionTable.refreshToken, refreshToken)
          : isNull(sessionTable.refreshToken),
      ),
    )
    .run();
}

/**
 * Deletes the sessions stored up to the given time; later ones stay, unless
 * they have no access token and so are not of a reinstall.
 */
export function deleteShopSessions(shop: string, until: Date) {
  db.delete(sessionTable)
    .where(
      and(
        eq(sessionTable.shop, shop),
        or(
          eq(sessionTable.accessToken, ""),
          isNull(sessionTable.updatedAt),
          lte(sessionTable.updatedAt, until),
        ),
      ),
    )
    .run();
}

/** An expired session counts, as it can be renewed; a refused one does not. */
export function hasShopSession(shop: string) {
  return !!db
    .select({ id: sessionTable.id })
    .from(sessionTable)
    .where(and(eq(sessionTable.shop, shop), ne(sessionTable.accessToken, "")))
    .get();
}

/** The recorded uninstalls of a store, the earliest first. */
export function getShopUninstalls(shop: string) {
  return db
    .select()
    .from(uninstalls)
    .where(eq(uninstalls.shop, shop))
    .orderBy(asc(uninstalls.uninstalledAt))
    .all()
    .map(({ uninstalledAt }) => uninstalledAt);
}

export const wasUninstalledSince = (shop: string, time: Date) =>
  getShopUninstalls(shop).some((uninstalledAt) => uninstalledAt >= time);

/**
 * Completes the storing of a session whose token was asked for at the given
 * time. Deletes it if the notice of an uninstall since then was processed
 * meanwhile, and otherwise dates it back, so that a later notice covers it.
 * Another token stored meanwhile under the same ID is left alone.
 */
export function settleStoredSession(
  { id, shop, accessToken }: { id: string; shop: string; accessToken: string },
  requestedAt: Date,
) {
  const stored = and(
    eq(sessionTable.id, id),
    eq(sessionTable.accessToken, accessToken),
  );
  if (wasUninstalledSince(shop, requestedAt))
    db.delete(sessionTable).where(stored).run();
  else
    db.update(sessionTable).set({ updatedAt: requestedAt }).where(stored).run();
}

/**
 * Whether data newer than an uninstall may be recorded: the app is in use
 * again, or was until a later uninstall.
 */
export function wasReinstalled(shop: string, uninstalledAt: Date) {
  return (
    hasShopSession(shop) ||
    !!db
      .select()
      .from(uninstalls)
      .where(
        and(
          eq(uninstalls.shop, shop),
          gt(uninstalls.uninstalledAt, uninstalledAt),
        ),
      )
      .get()
  );
}

/** False once everything of the store was erased, or if it never used the app. */
export const hasShopRecord = (shop: string) =>
  hasShopSession(shop) || getShopUninstalls(shop).length > 0;

export function updateSessionScope(shop: string, id: string, scope: string) {
  db.update(sessionTable)
    // The token was not issued again, so its time stays.
    .set({ scope, updatedAt: sql`${sessionTable.updatedAt}` })
    .where(and(eq(sessionTable.shop, shop), eq(sessionTable.id, id)))
    .run();
}
