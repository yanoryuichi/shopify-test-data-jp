import { data } from "react-router";
import * as v from "valibot";

import { getGeneratedProductIds } from "../db/generated-products.server";
import { productFilters } from "../order-products";
import { searchOrderVariants } from "../services/shopify/order-products.server";
import { developmentStoreRead } from "../development-store-access.server";

const inputSchema = v.object({
  term: v.pipe(v.string(), v.trim(), v.maxLength(100)),
  filter: v.picklist(productFilters),
  after: v.optional(v.pipe(v.string(), v.maxLength(500))),
});
const headers = { "Cache-Control": "private, no-store" };

function failure(message: string, status: number) {
  return data(
    { message, variants: [], nextCursor: null, currencyCode: null },
    { status, headers },
  );
}

// Read only. Variants are looked up in the authenticated store, never another,
// and test products are told apart by the app's own records for that store.
export const action = developmentStoreRead(
  failure,
  async ({ request }, { admin, session }) => {
    const form = await request.formData().catch((): null => null);
    const input = v.safeParse(inputSchema, {
      term: form?.get("term") ?? "",
      filter: form?.get("filter"),
      after: form?.get("after") || undefined,
    });
    if (!input.success) return failure("検索条件を確認してください。", 400);

    try {
      const result = await searchOrderVariants(admin, {
        ...input.output,
        testProductIds: getGeneratedProductIds(session.shop),
      });
      return data({ message: null, ...result }, { headers });
    } catch (error) {
      // Reauthentication responses must reach the Shopify SDK.
      if (error instanceof Response && error.status !== 403) throw error;
      return failure(
        "商品を検索できませんでした。商品へのアクセス権限を確認し、時間をおいて再度お試しください。",
        503,
      );
    }
  },
);
