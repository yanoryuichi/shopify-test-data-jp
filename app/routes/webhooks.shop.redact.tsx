import type { ActionFunctionArgs } from "react-router";
import { redactShop } from "../db/shop-data.server";
import {
  readComplianceWebhook,
  shopRedactSchema,
} from "../services/compliance-webhooks.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, at } = await readComplianceWebhook(request, shopRedactSchema);
  redactShop(shop, at);
  return new Response();
};
