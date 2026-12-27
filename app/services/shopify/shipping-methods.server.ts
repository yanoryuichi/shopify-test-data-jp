import {
  ApiVersion,
  type AdminApiContext,
} from "@shopify/shopify-app-react-router/server";
import * as v from "valibot";

import type { OrderShippingLine } from "../../db/schema";
import { read } from "./order-write.server";

const shippingModelQuery = `#graphql
  query ShippingModel {
    shop { currencyCode features { marketDrivenShipping } }
  }
`;

// Bounded so that the query cost stays well under the single query limit.
const shippingMethodsQuery = `#graphql
  query OrderShippingMethods {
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
const shippingModelResponse = v.object({
  errors,
  data: v.object({
    shop: v.object({
      currencyCode: v.string(),
      features: v.object({ marketDrivenShipping: v.boolean() }),
    }),
  }),
});
const shippingMethodsResponse = v.object({
  errors,
  data: v.object({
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

// Market.parentMarkets needs 2026-10. The rest of the app stays on its version.
const marketsApiVersion = ApiVersion.October26;

const shippingMarketsQuery = `#graphql
  query OrderShippingMarkets {
    markets(first: 50, type: REGION, query: "status:ACTIVE") {
      pageInfo { hasNextPage }
      nodes {
        id
        handle
        status
        conditions {
          regionsCondition {
            applicationLevel
            regions(first: 250) {
              pageInfo { hasNextPage }
              nodes {
                __typename
                ... on MarketRegionCountry { code }
              }
            }
          }
        }
        parentMarkets(first: 10) { nodes { id } }
        delivery { shipping { isEnabled } }
      }
    }
  }
`;

const marketShippingQuery = `#graphql
  query OrderMarketShipping($id: ID!) {
    market(id: $id) {
      delivery {
        shipping {
          isEnabled
          optionDefinitions(first: 20, active: true) {
            nodes {
              __typename
              ... on DeliveryFlatRateOptionDefinition {
                name
                isActive
                rateGroups(first: 10) {
                  nodes { id rate { price { amount currencyCode } } }
                }
              }
            }
          }
        }
      }
    }
  }
`;

const pageInfo = v.object({ hasNextPage: v.boolean() });
const market = v.object({
  id: v.pipe(v.string(), v.nonEmpty()),
  handle: v.string(),
  status: v.string(),
  conditions: v.nullable(
    v.object({
      regionsCondition: v.nullable(
        v.object({
          applicationLevel: v.nullable(v.string()),
          regions: v.object({
            pageInfo,
            // Only whole countries have a code here, not their subdivisions.
            nodes: v.array(v.object({ code: v.optional(v.string()) })),
          }),
        }),
      ),
    }),
  ),
  parentMarkets: v.object({ nodes: v.array(v.object({ id: v.string() })) }),
  // Null shipping is inherited from the parent.
  delivery: v.object({
    shipping: v.nullable(v.object({ isEnabled: v.boolean() })),
  }),
});
type Market = v.InferOutput<typeof market>;
const shippingMarketsResponse = v.object({
  errors,
  data: v.object({
    markets: v.object({ pageInfo, nodes: v.array(market) }),
  }),
});
const flatRateOption = v.object({
  __typename: v.literal("DeliveryFlatRateOptionDefinition"),
  name: v.string(),
  isActive: v.boolean(),
  rateGroups: v.nullable(
    v.object({
      nodes: v.array(
        v.object({
          id: v.pipe(v.string(), v.nonEmpty()),
          rate: v.object({
            price: v.object({ amount: v.string(), currencyCode: v.string() }),
          }),
        }),
      ),
    }),
  ),
});
const marketShippingResponse = v.object({
  errors,
  data: v.object({
    market: v.object({
      delivery: v.object({
        shipping: v.nullable(
          v.object({
            isEnabled: v.boolean(),
            optionDefinitions: v.object({
              nodes: v.array(
                v.variant("__typename", [
                  flatRateOption,
                  // Rates by weight, value or carrier have no fixed price.
                  v.object({
                    __typename: v.pipe(
                      v.string(),
                      v.notValue("DeliveryFlatRateOptionDefinition"),
                    ),
                  }),
                ]),
              ),
            }),
          }),
        ),
      }),
    }),
  }),
});

// A rate of a delivery profile, or a rate group of a market's flat rate.
export const shippingMethodIdSchema = v.pipe(
  v.string(),
  v.regex(
    /^gid:\/\/shopify\/(DeliveryMethodDefinition|DeliveryFlatRateGroup)\/[\w-]+$/,
  ),
);

export type ShippingMethod = OrderShippingLine & { id: string };

type Rate = {
  id: string;
  name: string;
  price?: { amount: string; currencyCode: string };
};

/**
 * Active fixed rates that ship to Japan, in the shop currency. Each name and
 * price appears once, so the same method in several places is listed once.
 */
export async function getShippingMethods(admin: AdminApiContext) {
  // Delivery profiles may be outdated on stores that ship by market, so a
  // store whose model is unknown is an error rather than assumed to use them.
  const { data } = await read(admin, shippingModelQuery, shippingModelResponse);
  const { currencyCode, features } = data.shop;
  const rates = features.marketDrivenShipping
    ? await marketRates(admin)
    : await profileRates(admin);
  const methods = new Map<string, ShippingMethod>();
  for (const { id, name, price } of rates) {
    const title = name.trim();
    if (!title || price?.currencyCode !== currencyCode) continue;
    const amount = String(Number(price.amount));
    const key = `${title}\n${amount}`;
    if (!methods.has(key))
      methods.set(key, { id, title, amount, currencyCode });
  }
  return [...methods.values()];
}

async function profileRates(admin: AdminApiContext): Promise<Rate[]> {
  const { data } = await read(
    admin,
    shippingMethodsQuery,
    shippingMethodsResponse,
  );
  return data.deliveryProfiles.nodes
    .flatMap(({ profileLocationGroups }) => profileLocationGroups)
    .flatMap(({ locationGroupZones }) => locationGroupZones.nodes)
    .filter(({ zone }) =>
      zone.countries.some(
        ({ code }) => code.countryCode === "JP" || code.restOfWorld,
      ),
    )
    .flatMap(({ methodDefinitions }) => methodDefinitions.nodes)
    .filter(({ active }) => active)
    .map(({ id, name, rateProvider }) => ({
      id,
      name,
      price: rateProvider.price,
    }));
}

async function marketRates(admin: AdminApiContext): Promise<Rate[]> {
  const { data } = await read(
    admin,
    shippingMarketsQuery,
    shippingMarketsResponse,
    undefined,
    marketsApiVersion,
  );
  // A market left out could be the one that applies to Japan.
  if (data.markets.pageInfo.hasNextPage) throw new Error("Too many markets");
  const source = findShippingMarket(data.markets.nodes);
  if (!source?.delivery.shipping?.isEnabled) return [];
  const { data: detail } = await read(
    admin,
    marketShippingQuery,
    marketShippingResponse,
    { id: source.id },
    marketsApiVersion,
  );
  const { shipping } = detail.market.delivery;
  if (!shipping?.isEnabled) return [];
  return shipping.optionDefinitions.nodes.flatMap((option) =>
    "rateGroups" in option && option.isActive
      ? (option.rateGroups?.nodes ?? []).map(({ id, rate }) => ({
          id,
          name: option.name,
          price: rate.price,
        }))
      : [],
  );
}

/**
 * The market whose shipping settings apply to all of Japan: the most specific
 * one, or else the closest parent with settings of its own. Settings that turn
 * shipping off count as its own. Among equals the first handle wins, as Shopify
 * documents for market metafields.
 */
function findShippingMarket(nodes: Market[]) {
  const markets = nodes
    .filter((market) => market.status === "ACTIVE" && coversJapan(market))
    .sort((a, b) => (a.handle < b.handle ? -1 : 1));
  const parentIds = new Set(
    markets.flatMap(({ parentMarkets }) =>
      parentMarkets.nodes.map(({ id }) => id),
    ),
  );
  let level = markets.filter(({ id }) => !parentIds.has(id)).slice(0, 1);
  const seen = new Set<string>();
  while (level.length > 0) {
    const source = level.find(({ delivery }) => delivery.shipping);
    if (source) return source;
    for (const { id } of level) seen.add(id);
    const next = new Set(
      level.flatMap(({ parentMarkets }) =>
        parentMarkets.nodes.map(({ id }) => id),
      ),
    );
    level = markets.filter(({ id }) => next.has(id) && !seen.has(id));
  }
}

function coversJapan({ conditions }: Market) {
  const condition = conditions?.regionsCondition;
  if (!condition) return false;
  if (condition.applicationLevel === "ALL") return true;
  if (condition.regions.nodes.some(({ code }) => code === "JP")) return true;
  if (condition.regions.pageInfo.hasNextPage)
    throw new Error("Too many regions in a market");
  return false;
}
