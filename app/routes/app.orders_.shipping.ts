import { data, type LoaderFunctionArgs } from "react-router";

import {
  getShippingMethods,
  type ShippingMethod,
} from "../services/shopify/shipping-methods.server";
import { authenticate } from "../shopify.server";

const headers = { "Cache-Control": "private, no-store" };

// Read only. Methods come from the authenticated store's delivery settings.
export async function loader({ request }: LoaderFunctionArgs) {
  const { admin } = await authenticate.admin(request);
  try {
    const methods = await getShippingMethods(admin);
    return data({ message: null, methods }, { headers });
  } catch (error) {
    // Reauthentication responses must reach the Shopify SDK.
    if (error instanceof Response && error.status !== 403) throw error;
    return data(
      {
        message:
          error instanceof Response
            ? "配送設定を読み取る権限がありません。アプリの権限を確認してください。"
            : "配送設定を取得できませんでした。時間をおいて再度お試しください。",
        methods: [] as ShippingMethod[],
      },
      { status: 503, headers },
    );
  }
}
