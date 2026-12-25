import { and, desc, eq, isNotNull, isNull, notInArray, or } from "drizzle-orm";

import db from "../db.server.ts";
import { generatedProductTable as products } from "./schema.ts";

export type GeneratedProduct = typeof products.$inferSelect;

export function getProductRun(shop: string, runId: string) {
  return db
    .select()
    .from(products)
    .where(and(eq(products.shop, shop), eq(products.runId, runId)))
    .get();
}

/**
 * Moves the product from the status it was read with, so that a row changed
 * meanwhile is left alone. Returns the updated row, or nothing.
 */
/**
 * IDs of the products the app created in this store and has not removed,
 * newest first. Only these count as test products: tags are not trusted.
 */
export function getGeneratedProductIds(shop: string) {
  return [
    ...new Set(
      db
        .select({ productId: products.productId })
        .from(products)
        .where(
          and(
            eq(products.shop, shop),
            isNotNull(products.productId),
            or(
              isNull(products.deletionStatus),
              notInArray(products.deletionStatus, ["deleted", "absent"]),
            ),
          ),
        )
        .orderBy(desc(products.createdAt))
        .all()
        .map(({ productId }) => productId as string),
    ),
  ];
}

export function transitionProduct(
  row: GeneratedProduct,
  status: GeneratedProduct["status"],
  productId = row.productId,
  rejection: GeneratedProduct["rejection"] = null,
) {
  return db
    .update(products)
    .set({
      status,
      productId,
      rejection,
      attemptedAt: status === "creating" ? new Date() : row.attemptedAt,
    })
    .where(
      and(
        eq(products.shop, row.shop),
        eq(products.runId, row.runId),
        eq(products.status, row.status),
      ),
    )
    .returning()
    .get();
}
