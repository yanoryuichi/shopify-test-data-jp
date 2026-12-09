import { and, eq } from "drizzle-orm";

import db from "../db.server";
import { generatedProductTable as products } from "./schema";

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
