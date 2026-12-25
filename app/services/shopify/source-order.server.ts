import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import * as v from "valibot";

import type { OrderLineItem } from "../../db/schema";
import {
  inheritableMetafields,
  inheritableTags,
  sourceMetafieldsMax,
} from "../../order-inputs";
import { read } from "./order-write.server";

// Only the customer's ID is read, and only on submission: it finds the copied
// inputs again for a privacy request. Address, discount, shipping line and payment fields are never
// selected. Whether each line item needs shipping is copied as it is.
// Additional details, the note, the tags and metafields may be copied when
// chosen. Metafields the app cannot read are not returned at all.
const sourceFragment = `#graphql
  fragment DuplicateSource on Order {
    id
    name
    test
    note
    tags
    customAttributes { key value }
    lineItems(first: 100) {
      nodes {
        quantity
        isGiftCard
        requiresShipping
        variant { id displayName price }
      }
      pageInfo { hasNextPage }
    }
    metafields(first: ${sourceMetafieldsMax}) {
      nodes { namespace key type value }
      pageInfo { hasNextPage }
    }
  }
`;

const searchQuery = `#graphql
  query DuplicateSourceSearch($query: String!) {
    shop { currencyCode }
    orders(first: 5, query: $query) {
      nodes { ...DuplicateSource }
    }
  }
  ${sourceFragment}
`;

const orderQuery = `#graphql
  query DuplicateSourceOrder($id: ID!) {
    shop { currencyCode }
    order(id: $id) {
      ...DuplicateSource
      customer { id }
    }
  }
  ${sourceFragment}
`;

const id = v.pipe(v.string(), v.nonEmpty());
const errors = v.optional(v.pipe(v.array(v.unknown()), v.empty()));
const order = v.object({
  id,
  name: v.string(),
  test: v.boolean(),
  note: v.nullable(v.string()),
  tags: v.array(v.string()),
  customAttributes: v.array(
    v.object({ key: v.string(), value: v.nullable(v.string()) }),
  ),
  lineItems: v.object({
    nodes: v.array(
      v.object({
        quantity: v.number(),
        isGiftCard: v.boolean(),
        requiresShipping: v.boolean(),
        variant: v.nullable(
          v.object({ id, displayName: v.string(), price: v.string() }),
        ),
      }),
    ),
    pageInfo: v.object({ hasNextPage: v.boolean() }),
  }),
  metafields: v.object({
    nodes: v.array(
      v.object({
        namespace: v.string(),
        key: v.string(),
        type: v.string(),
        value: v.string(),
      }),
    ),
    pageInfo: v.object({ hasNextPage: v.boolean() }),
  }),
});
const shop = v.object({ currencyCode: v.string() });
const searchResponse = v.object({
  errors,
  data: v.object({ shop, orders: v.object({ nodes: v.array(order) }) }),
});
const orderResponse = v.object({
  errors,
  data: v.object({
    shop,
    order: v.nullable(
      v.object({ ...order.entries, customer: v.nullable(v.object({ id })) }),
    ),
  }),
});

/** Order numbers such as `#1001` or `JP1001-A`, safe inside a quoted search. */
export const orderNumberSchema = v.pipe(
  v.string(),
  v.trim(),
  v.regex(/^#?[0-9A-Za-z][0-9A-Za-z_-]{0,39}$/),
);

export const sourceOrderIdSchema = v.pipe(
  v.string(),
  v.regex(/^gid:\/\/shopify\/Order\/\d+$/),
);

export type SourceOrder = ReturnType<typeof toSourceOrder>;

function toSourceOrder(
  {
    id,
    name,
    test,
    note,
    tags,
    customAttributes,
    lineItems,
    metafields,
  }: v.InferOutput<typeof order>,
  currencyCode: string,
) {
  const items: (OrderLineItem & {
    label: string;
    unitPrice: string;
    requiresShipping: boolean;
  })[] = [];
  let giftCards = 0;
  let missingVariants = 0;
  for (const item of lineItems.nodes) {
    if (item.quantity < 1) continue;
    if (item.isGiftCard) giftCards += 1;
    else if (!item.variant) missingVariants += 1;
    else
      items.push({
        variantId: item.variant.id,
        quantity: item.quantity,
        label: item.variant.displayName,
        unitPrice: item.variant.price,
        // Kept as on the source order, whatever the variant's setting now.
        requiresShipping: item.requiresShipping,
      });
  }
  // Too many line items to read in one request: duplicating part is refused.
  const tooMany = lineItems.pageInfo.hasNextPage;
  const copiedTags = inheritableTags(tags);
  const copiedMetafields = inheritableMetafields(
    metafields.nodes,
    metafields.pageInfo.hasNextPage,
  );
  return {
    id,
    name,
    test,
    currencyCode,
    attributes: customAttributes.map(({ key, value }) => ({
      key,
      value: value ?? "",
    })),
    note: note ?? "",
    // Tags of this app are never copied; they are listed to explain why.
    tags: copiedTags.tags,
    excludedTags: copiedTags.excluded,
    // Those never copied are listed by name only, with the reason.
    metafields: copiedMetafields.metafields,
    excludedMetafields: copiedMetafields.excluded,
    tooManyMetafields: metafields.pageInfo.hasNextPage,
    items: tooMany ? [] : items,
    excluded: { giftCards, missingVariants },
    tooMany,
    subtotal: items
      .reduce((sum, item) => sum + Number(item.unitPrice) * item.quantity, 0)
      .toString(),
  };
}

/** Finds orders of the signed-in store whose order number matches exactly. */
export async function findSourceOrders(
  admin: AdminApiContext,
  orderNumber: string,
) {
  const names = orderNumber.startsWith("#")
    ? [orderNumber]
    : [`#${orderNumber}`, orderNumber];
  const { data } = await read(admin, searchQuery, searchResponse, {
    query: names.map((name) => `name:"${name}"`).join(" OR "),
  });
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  return data.orders.nodes
    .filter(({ name }) => wanted.has(name.toLowerCase()))
    .map((node) => toSourceOrder(node, data.shop.currencyCode));
}

/** Reads a source order again on the server; null when it is not visible. */
export async function getSourceOrder(admin: AdminApiContext, orderId: string) {
  const { data } = await read(admin, orderQuery, orderResponse, {
    id: orderId,
  });
  return data.order
    ? {
        ...toSourceOrder(data.order, data.shop.currencyCode),
        customerId: data.order.customer?.id ?? null,
      }
    : null;
}
