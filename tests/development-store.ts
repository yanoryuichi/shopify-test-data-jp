import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";

export const storePlan = (partnerDevelopment: unknown) =>
  Response.json({ data: { shop: { plan: { partnerDevelopment } } } });

/**
 * An admin client of a development store. The check made before each read is
 * answered here, so the test's own client sees only the calls after it.
 */
export function developmentStoreAdmin(admin: AdminApiContext) {
  return {
    ...admin,
    graphql: ((operation, options) =>
      String(operation).includes("query DevelopmentStorePlan")
        ? Promise.resolve(storePlan(true))
        : admin.graphql(operation, options)) as AdminApiContext["graphql"],
  } as AdminApiContext;
}
