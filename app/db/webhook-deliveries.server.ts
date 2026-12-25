import { and, eq, gt, lte } from "drizzle-orm";

import db from "../db.server.ts";
import { webhookDeliveryTable as deliveries } from "./schema.ts";

/** Longer than Shopify's retries, which end after four hours. */
export const deliveryRetentionMs = 24 * 60 * 60_000;

const expiry = (now: Date) => new Date(now.getTime() - deliveryRetentionMs);

/**
 * Processes a verified delivery unless it already was. The delivery is
 * recorded together with its changes: a failure undoes both, so that
 * Shopify's retry is processed. False for a redelivery.
 */
export function processDeliveryOnce(
  webhookId: string,
  process: () => void,
  now = new Date(),
) {
  return db.transaction(
    (tx) => {
      const processed = tx
        .select()
        .from(deliveries)
        .where(
          and(
            eq(deliveries.webhookId, webhookId),
            gt(deliveries.processedAt, expiry(now)),
          ),
        )
        .get();
      if (processed) return false;
      process();
      tx.insert(deliveries)
        .values({ webhookId, processedAt: now })
        .onConflictDoUpdate({
          target: deliveries.webhookId,
          set: { processedAt: now },
        })
        .run();
      return true;
    },
    { behavior: "immediate" },
  );
}

export function eraseExpiredDeliveries(now = new Date()) {
  db.delete(deliveries)
    .where(lte(deliveries.processedAt, expiry(now)))
    .run();
}
