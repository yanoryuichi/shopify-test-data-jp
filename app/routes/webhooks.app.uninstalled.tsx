import type { ActionFunctionArgs } from "react-router";
import { stopUninstalledShopJobs } from "../db/generation-jobs.server";
import { deleteShopSessions } from "../db/sessions.server";
import { recordShopUninstall } from "../db/shop-data.server";
import { removeUninstalledTestCustomers } from "../db/test-customers.server";
import { webhookTime } from "../services/compliance-webhooks.server";
import { authenticateWebhookOnly } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, triggeredAt } = await authenticateWebhookOnly(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  // Each step is idempotent and only touches data up to the uninstall.
  const at = webhookTime(triggeredAt);
  recordShopUninstall(shop, at);
  stopUninstalledShopJobs(shop, at);
  // Registrations are confirmed again after a reinstall.
  removeUninstalledTestCustomers(shop, at);
  deleteShopSessions(shop, at);

  return new Response();
};
