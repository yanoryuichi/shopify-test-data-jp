import type { ActionFunctionArgs } from "react-router";
import { redactCustomer } from "../db/data-requests.server";
import {
  customerRedactSchema,
  readComplianceWebhook,
  toCustomerIdentity,
} from "../services/compliance-webhooks.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await readComplianceWebhook(
    request,
    customerRedactSchema,
  );
  redactCustomer(
    shop,
    toCustomerIdentity(payload.customer, payload.orders_to_redact),
  );
  return new Response();
};
