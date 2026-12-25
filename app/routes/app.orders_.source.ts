import { data } from "react-router";
import * as v from "valibot";

import { recordUserAudit } from "../db/audit-log.server";
import {
  findSourceOrders,
  orderNumberSchema,
} from "../services/shopify/source-order.server";
import { developmentStoreRead } from "../development-store-access.server";

const headers = { "Cache-Control": "private, no-store" };

function failure(message: string, status: number) {
  return data({ message, order: null }, { status, headers });
}

// Read only. Orders are looked up in the authenticated store, never another.
export const action = developmentStoreRead(
  failure,
  async ({ request }, { admin, session, sessionToken }) => {
    const form = await request.formData().catch((): null => null);
    const orderNumber = v.safeParse(
      orderNumberSchema,
      form?.get("orderNumber"),
    );
    if (!orderNumber.success) {
      return failure(
        "注文番号は「#1001」のように、英数字・ハイフン・アンダースコアで入力してください。",
        400,
      );
    }

    try {
      const [order, ...others] = await findSourceOrders(
        admin,
        orderNumber.output,
      );
      recordUserAudit({ session, sessionToken }, "search", "order");
      if (!order) {
        return failure(
          "注文が見つかりませんでした。検索できるのは、このストアで作成から60日以内の注文です。",
          404,
        );
      }
      if (others.length) {
        return failure(
          "同じ注文番号の注文が複数あるため、複製元を決められませんでした。",
          409,
        );
      }
      return data({ message: null, order }, { headers });
    } catch (error) {
      // Reauthentication responses must reach the Shopify SDK.
      if (error instanceof Response && error.status !== 403) throw error;
      recordUserAudit({ session, sessionToken }, "search", "order", "failed");
      return failure(
        "注文を検索できませんでした。注文へのアクセス権限を確認し、時間をおいて再度お試しください。",
        503,
      );
    }
  },
);
