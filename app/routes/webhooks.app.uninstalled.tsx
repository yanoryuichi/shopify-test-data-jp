import type { ActionFunctionArgs } from "react-router";
import { uninstallShop } from "../db/shop-data.server";
import { webhookTime } from "../services/compliance-webhooks.server";
import { authenticateWebhookOnly } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, triggeredAt } = await authenticateWebhookOnly(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  uninstallShop(shop, webhookTime(triggeredAt));

  return new Response();
};
