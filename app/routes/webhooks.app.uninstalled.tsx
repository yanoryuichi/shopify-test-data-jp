import type { ActionFunctionArgs } from "react-router";
import { recordAudit } from "../db/audit-log.server";
import { uninstallShop } from "../db/shop-data.server";
import { processDeliveryOnce } from "../db/webhook-deliveries.server";
import { webhookTime } from "../services/compliance-webhooks.server";
import { authenticateWebhookOnly } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, triggeredAt, webhookId } =
    await authenticateWebhookOnly(request);

  console.log(`Received ${topic} webhook`);

  const at = webhookTime(triggeredAt);
  processDeliveryOnce(webhookId, () => {
    uninstallShop(shop, at);
    recordAudit({
      shop,
      actor: "shopify",
      action: "erase",
      dataType: "run_input",
      at,
    });
  });

  return new Response();
};
