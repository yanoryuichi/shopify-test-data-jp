import * as v from "valibot";

import type { CustomerIdentity } from "../db/data-requests.server";
import { authenticateWebhookOnly } from "../shopify.server";

const shopifyId = v.pipe(
  v.union([v.pipe(v.number(), v.safeInteger()), v.string()]),
  v.transform(String),
  v.regex(/^[1-9][0-9]*$/),
);
// Some requests identify the customer by email only.
const customer = v.nullish(
  v.object({ id: v.nullish(shopifyId), email: v.nullish(v.string()) }),
);
const orderIds = v.nullish(v.array(shopifyId));
const shop = { shop_domain: v.string() };

export const dataRequestSchema = v.object({
  ...shop,
  customer,
  orders_requested: orderIds,
  data_request: v.object({ id: shopifyId }),
});
export const customerRedactSchema = v.object({
  ...shop,
  customer,
  orders_to_redact: orderIds,
});
export const shopRedactSchema = v.object(shop);

/**
 * Shopify's trigger time, so a delivery that arrives after a reinstall
 * leaves later data alone. A missing or future time falls back to now.
 */
export function webhookTime(triggeredAt: string | undefined) {
  const now = Date.now();
  const time = triggeredAt ? Date.parse(triggeredAt) : Number.NaN;
  return new Date(Number.isNaN(time) ? now : Math.min(time, now));
}

export function toCustomerIdentity(
  person: v.InferOutput<typeof customer>,
  orders: v.InferOutput<typeof orderIds>,
): CustomerIdentity {
  return {
    customerId: person?.id ? `gid://shopify/Customer/${person.id}` : null,
    email: person?.email?.trim().toLowerCase() || null,
    orderIds: (orders ?? []).map((id) => `gid://shopify/Order/${id}`),
  };
}

/**
 * Verifies a compliance webhook and reads its payload. Works for any store,
 * with or without a session. The payload is never logged: it identifies a
 * customer.
 */
export async function readComplianceWebhook<
  Schema extends v.GenericSchema<unknown, { shop_domain: string }>,
>(request: Request, schema: Schema) {
  const { shop, topic, triggeredAt, payload, webhookId } =
    await authenticateWebhookOnly(request);
  console.log(`Received ${topic} webhook`);
  const parsed = v.safeParse(schema, payload);
  // The signature covers the body only, not the header naming the store.
  if (!parsed.success || parsed.output.shop_domain !== shop) {
    console.error(`Unexpected ${topic} payload`);
    throw new Response(null, { status: 400 });
  }
  return {
    shop,
    webhookId,
    payload: parsed.output,
    at: webhookTime(triggeredAt),
  };
}
