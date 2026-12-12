import type { ActionFunctionArgs } from "react-router";
import { stopUninstalledShopJobs } from "../db/generation-jobs.server";
import { deleteShopSessions } from "../db/sessions.server";
import { removeUninstalledTestCustomers } from "../db/test-customers.server";
import { authenticate } from "../shopify.server";

// Shopify's trigger time, so a delivery that arrives after a reinstall
// leaves later jobs alone. A missing or future time falls back to now.
function uninstalledAt(triggeredAt: string | undefined) {
  const now = Date.now();
  const time = triggeredAt ? Date.parse(triggeredAt) : Number.NaN;
  return new Date(Number.isNaN(time) ? now : Math.min(time, now));
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, session, topic, triggeredAt } =
    await authenticate.webhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  // Idempotent, so it also runs for redeliveries without a session.
  const at = uninstalledAt(triggeredAt);
  stopUninstalledShopJobs(shop, at);
  // Registrations are confirmed again after a reinstall.
  removeUninstalledTestCustomers(shop, at);

  // Webhook requests can trigger multiple times and after an app has already been uninstalled.
  // If this webhook already ran, the session may have been deleted previously.
  if (session) {
    deleteShopSessions(shop);
  }

  return new Response();
};
