// The access log of protected customer data. Also loaded by the scripts of
// the operator, so imports of this app name the file extension.
import { and, desc, eq, gte, lte } from "drizzle-orm";

import db from "../db.server.ts";
import {
  type auditActions,
  type auditActors,
  type auditDataTypes,
  type auditResults,
  auditLogTable as log,
} from "./schema.ts";
import { hasShopRecord } from "./sessions.server.ts";

export const auditRetentionMs = 90 * 24 * 60 * 60_000;

type Action = (typeof auditActions)[number];
type DataType = (typeof auditDataTypes)[number];
type Result = (typeof auditResults)[number];

/**
 * Records an operation other than a user's. The store is left out once the
 * rest of its data is erased: nothing would remove its name in time.
 */
export function recordAudit({
  shop,
  at = new Date(),
  result = "succeeded",
  ...entry
}: {
  shop: string;
  at?: Date;
  actor: Exclude<(typeof auditActors)[number], "user">;
  action: Action;
  dataType: DataType;
  result?: Result;
}) {
  db.insert(log)
    .values({ ...entry, at, result, shop: hasShopRecord(shop) ? shop : null })
    .run();
}

/**
 * Records an operation of the signed-in user. The store and the user come
 * from the session and the token that Shopify's SDK verified, never from the
 * input of the request.
 */
export function recordUserAudit(
  context: { session: { shop: string }; sessionToken?: { sub: string } },
  action: Action,
  dataType: DataType,
  result: Result = "succeeded",
) {
  db.insert(log)
    .values({
      at: new Date(),
      shop: context.session.shop,
      actor: "user",
      actorId: context.sessionToken?.sub ?? null,
      action,
      dataType,
      result,
    })
    .run();
}

export function getAuditLog(since: Date, shop?: string) {
  return db
    .select()
    .from(log)
    .where(and(gte(log.at, since), shop ? eq(log.shop, shop) : undefined))
    .orderBy(desc(log.at), desc(log.id))
    .all();
}

export function eraseShopAuditLog(shop: string, until: Date) {
  db.delete(log)
    .where(and(eq(log.shop, shop), lte(log.at, until)))
    .run();
}

export function eraseExpiredAuditLog(now = new Date()) {
  db.delete(log)
    .where(lte(log.at, new Date(now.getTime() - auditRetentionMs)))
    .run();
}
