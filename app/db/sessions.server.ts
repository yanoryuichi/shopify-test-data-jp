import { and, eq } from "drizzle-orm";
import db from "../db.server";
import { sessionTable } from "./schema";

export function deleteShopSessions(shop: string) {
  db.delete(sessionTable).where(eq(sessionTable.shop, shop)).run();
}

export function updateSessionScope(shop: string, id: string, scope: string) {
  db.update(sessionTable)
    .set({ scope })
    .where(and(eq(sessionTable.shop, shop), eq(sessionTable.id, id)))
    .run();
}
