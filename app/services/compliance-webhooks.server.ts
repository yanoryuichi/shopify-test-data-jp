import * as v from "valibot";

import type { CustomerIdentity } from "../db/data-requests.server";
import { authenticateWebhookOnly } from "../shopify.server";

const shopifyId = v.pipe(
  v.union([v.pipe(v.number(), v.safeInteger()), v.string()]),
  v.transform(String),
  v.regex(/^[1-9][0-9]*$/),
);
// Only names a request, so any plain identifier will do, kept as received. The
// characters are safe as an argument of the operator's commands. A number that
// is not a safe integer may have lost digits and name another request.
const requestId = v.pipe(
  v.union([
    v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
    v.pipe(
      v.string(),
      v.maxLength(255),
      v.regex(/^[A-Za-z0-9][A-Za-z0-9._:/=+-]*$/),
    ),
  ]),
  v.transform(String),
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
  data_request: v.object({ id: requestId }),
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

const maxLoggedIssues = 10;

/**
 * Where and why a payload was rejected, without its values. Issues contain
 * them (input, received, message, path), so only what the schema defines and
 * the type of the value are taken from an issue.
 */
function describeIssues(issues: v.BaseIssue<unknown>[]) {
  const described = issues.slice(0, maxLoggedIssues).map((issue) => {
    const path = issue.path?.map(({ key }) => String(key)).join(".");
    const { input } = issue;
    const received =
      input === null ? "null" : Array.isArray(input) ? "array" : typeof input;
    // The type of a schema. Other checks are clear from their name.
    const expected =
      issue.kind === "schema" ? `, expected ${issue.expected}` : "";
    return `${path || "body"}: ${issue.type}${expected}, received ${received}`;
  });
  const more = issues.length - described.length;
  return [...described, ...(more ? [`${more} more`] : [])].join("; ");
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
  if (!parsed.success) {
    console.error(
      `Unexpected ${topic} payload: ${describeIssues(parsed.issues)}`,
    );
    throw new Response(null, { status: 400 });
  }
  // The signature covers the body only, not the header naming the store.
  if (parsed.output.shop_domain !== shop) {
    console.error(
      `The store in the ${topic} payload is not that of its header`,
    );
    throw new Response(null, { status: 400 });
  }
  return {
    shop,
    webhookId,
    payload: parsed.output,
    at: webhookTime(triggeredAt),
  };
}
