import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import * as v from "valibot";

import type { OrderShippingLine } from "../../db/schema";
import { read } from "./order-write.server";

// Bounded so that the query cost stays well under the single query limit.
const shippingMethodsQuery = `#graphql
  query OrderShippingMethods {
    shop { currencyCode }
    deliveryProfiles(first: 5, merchantOwnedOnly: true) {
      nodes {
        profileLocationGroups {
          locationGroupZones(first: 10) {
            nodes {
              zone { countries { code { countryCode restOfWorld } } }
              methodDefinitions(first: 10) {
                nodes {
                  id
                  name
                  active
                  rateProvider {
                    ... on DeliveryRateDefinition { price { amount currencyCode } }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
`;

const errors = v.optional(v.pipe(v.array(v.unknown()), v.empty()));
const method = v.object({
  id: v.pipe(v.string(), v.nonEmpty()),
  name: v.string(),
  active: v.boolean(),
  // Empty for carrier-calculated rates, which have no fixed price.
  rateProvider: v.object({
    price: v.optional(
      v.object({ amount: v.string(), currencyCode: v.string() }),
    ),
  }),
});
const zone = v.object({
  zone: v.object({
    countries: v.array(
      v.object({
        code: v.object({
          countryCode: v.nullable(v.string()),
          restOfWorld: v.boolean(),
        }),
      }),
    ),
  }),
  methodDefinitions: v.object({ nodes: v.array(method) }),
});
const shippingMethodsResponse = v.object({
  errors,
  data: v.object({
    shop: v.object({ currencyCode: v.string() }),
    deliveryProfiles: v.object({
      nodes: v.array(
        v.object({
          profileLocationGroups: v.array(
            v.object({
              locationGroupZones: v.object({ nodes: v.array(zone) }),
            }),
          ),
        }),
      ),
    }),
  }),
});

export const shippingMethodIdSchema = v.pipe(
  v.string(),
  v.regex(/^gid:\/\/shopify\/DeliveryMethodDefinition\/\d+$/),
);

export type ShippingMethod = OrderShippingLine & { id: string };

/**
 * Active fixed rates that ship to Japan, in the shop currency. Each name and
 * price appears once, so the same method in several profiles is listed once.
 */
export async function getShippingMethods(admin: AdminApiContext) {
  const { data } = await read(
    admin,
    shippingMethodsQuery,
    shippingMethodsResponse,
  );
  const { currencyCode } = data.shop;
  const methods = new Map<string, ShippingMethod>();
  for (const profile of data.deliveryProfiles.nodes) {
    for (const group of profile.profileLocationGroups) {
      for (const { zone, methodDefinitions } of group.locationGroupZones
        .nodes) {
        const toJapan = zone.countries.some(
          ({ code }) => code.countryCode === "JP" || code.restOfWorld,
        );
        if (!toJapan) continue;
        for (const {
          id,
          name,
          active,
          rateProvider,
        } of methodDefinitions.nodes) {
          const price = rateProvider.price;
          const title = name.trim();
          if (!active || !title || price?.currencyCode !== currencyCode)
            continue;
          const amount = String(Number(price.amount));
          const key = `${title}\n${amount}`;
          if (!methods.has(key))
            methods.set(key, { id, title, amount, currencyCode });
        }
      }
    }
  }
  return [...methods.values()];
}
