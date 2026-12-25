import { data } from "react-router";

import {
  getShippingMethods,
  type ShippingMethod,
} from "../services/shopify/shipping-methods.server";
import { developmentStoreRead } from "../development-store-access.server";

const headers = { "Cache-Control": "private, no-store" };

const failure = (message: string, status: number) =>
  data({ message, methods: [] as ShippingMethod[] }, { status, headers });

// Read only. Methods come from the authenticated store's delivery settings.
export const loader = developmentStoreRead(
  failure,
  async (_args, { admin }) => {
    try {
      const methods = await getShippingMethods(admin);
      return data({ message: null, methods }, { headers });
    } catch (error) {
      // Reauthentication responses must reach the Shopify SDK.
      if (error instanceof Response && error.status !== 403) throw error;
      return failure(
        error instanceof Response
          ? "配送設定を読み取る権限がありません。アプリの権限を確認してください。"
          : "配送設定を取得できませんでした。時間をおいて再度お試しください。",
        503,
      );
    }
  },
);
