import type { ActionFunctionArgs } from "react-router";
import { recordDataRequest } from "../db/data-requests.server";
import {
  dataRequestSchema,
  readComplianceWebhook,
  toCustomerIdentity,
} from "../services/compliance-webhooks.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload, at } = await readComplianceWebhook(
    request,
    dataRequestSchema,
  );
  // The operator answers by hand; see docs/development.md.
  recordDataRequest(
    shop,
    payload.data_request.id,
    toCustomerIdentity(payload.customer, payload.orders_requested),
    at,
  );
  return new Response();
};
