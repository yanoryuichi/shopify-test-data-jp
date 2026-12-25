import type { ActionFunctionArgs } from "react-router";
import { recordAudit } from "../db/audit-log.server";
import { recordDataRequest } from "../db/data-requests.server";
import { processDeliveryOnce } from "../db/webhook-deliveries.server";
import {
  dataRequestSchema,
  readComplianceWebhook,
  toCustomerIdentity,
} from "../services/compliance-webhooks.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, webhookId, payload, at } = await readComplianceWebhook(
    request,
    dataRequestSchema,
  );
  // The operator answers by hand; see docs/development.md.
  processDeliveryOnce(webhookId, () => {
    recordDataRequest(
      shop,
      payload.data_request.id,
      toCustomerIdentity(payload.customer, payload.orders_requested),
      at,
    );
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
