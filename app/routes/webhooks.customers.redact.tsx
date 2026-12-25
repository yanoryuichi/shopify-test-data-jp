import type { ActionFunctionArgs } from "react-router";
import { recordAudit } from "../db/audit-log.server";
import { redactCustomer } from "../db/data-requests.server";
import { processDeliveryOnce } from "../db/webhook-deliveries.server";
import {
  customerRedactSchema,
  readComplianceWebhook,
  toCustomerIdentity,
} from "../services/compliance-webhooks.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, webhookId, payload, at } = await readComplianceWebhook(
    request,
    customerRedactSchema,
  );
  processDeliveryOnce(webhookId, () => {
    redactCustomer(
      shop,
      toCustomerIdentity(payload.customer, payload.orders_to_redact),
      at,
    );
    recordAudit({
      shop,
      actor: "shopify",
      action: "erase",
      dataType: "customer",
      at,
    });
  });
  return new Response();
};
