import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import * as v from "valibot";

const storePlanQuery = `#graphql
  query DevelopmentStorePlan {
    shop {
      plan {
        partnerDevelopment
      }
    }
  }
`;

const storePlanResponse = v.object({
  data: v.object({
    shop: v.object({
      plan: v.object({ partnerDevelopment: v.boolean() }),
    }),
  }),
  errors: v.optional(v.pipe(v.array(v.unknown()), v.empty())),
});

export async function checkDevelopmentStore(admin: AdminApiContext) {
  try {
    const response = await admin.graphql(storePlanQuery, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return "unknown";

    const result = v.safeParse(storePlanResponse, await response.json());
    if (!result.success) return "unknown";

    return result.output.data.shop.plan.partnerDevelopment
      ? "allowed"
      : "denied";
  } catch (error) {
    // Preserve authentication responses from the Shopify SDK.
    if (error instanceof Response) throw error;
    return "unknown";
  }
}
