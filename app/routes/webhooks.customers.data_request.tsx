import type { ActionFunctionArgs } from "react-router";
import { recordAudit } from "../db/audit-log.server";
import { recordDataRequest } from "../db/data-requests.server";
import { processDeliveryOnce } from "../db/webhook-deliveries.server";
import { readDataRequest } from "../services/compliance-webhooks.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, webhookId, requestId, identity, at } =
    await readDataRequest(request);
  // The operator answers by hand; see docs/development.md.
  processDeliveryOnce(webhookId, () => {
    recordDataRequest(shop, requestId, identity, at);
    recordAudit({
      shop,
      actor: "shopify",
      action: "receive",
      dataType: "data_request",
      at,
    });
  });
  return new Response();
};
