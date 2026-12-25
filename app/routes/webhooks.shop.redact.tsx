import type { ActionFunctionArgs } from "react-router";
import { recordAudit } from "../db/audit-log.server";
import { redactShop } from "../db/shop-data.server";
import { processDeliveryOnce } from "../db/webhook-deliveries.server";
import {
  readComplianceWebhook,
  shopRedactSchema,
} from "../services/compliance-webhooks.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, webhookId, at } = await readComplianceWebhook(
    request,
    shopRedactSchema,
  );
  processDeliveryOnce(webhookId, () => {
    redactShop(shop, at);
    // Names the store only if it is in use again.
    recordAudit({ shop, actor: "shopify", action: "erase", dataType: "shop" });
  });
  return new Response();
};
