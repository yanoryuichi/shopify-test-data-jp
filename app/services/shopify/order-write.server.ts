import type {
  AdminApiContext,
  ApiVersion,
} from "@shopify/shopify-app-react-router/server";
import * as v from "valibot";

import type {
  OrderAttribute,
  OrderLineItem,
  OrderMetafield,
  OrderShippingLine,
} from "../../db/schema";
import type { OrderCustomer as CustomerChoice } from "../../order-customers";
import type { ShippingAddressInput } from "../order-shipping-address.server";
import {
  isAccessDenied,
  preserveAuthorizationFailure,
  requestTimeoutMs,
  sdkQueryError,
  writeShopifyResource,
} from "./resource-write.server";
import { familyFirstName } from "./resource-labels.server";

const orderInputQuery = `#graphql
  query OrderGenerationInputs {
    currentAppInstallation { accessScopes { handle } }
    productVariants(first: 1, sortKey: ID) { nodes { id } }
    orders(first: 1) { pageInfo { hasNextPage } }
  }
`;

const generatedCustomerQuery = `#graphql
  query OrderGenerationCustomers($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Customer { id }
    }
  }
`;

const customerSearchQuery = `#graphql
  query OrderCustomerSearch($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Customer {
        id
        firstName
        lastName
        displayName
        defaultEmailAddress { emailAddress }
      }
    }
  }
`;

const customerAddressQuery = `#graphql
  query OrderShippingCustomers($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Customer {
        id
        firstName
        lastName
        defaultAddress { address1 address2 city provinceCode zip countryCodeV2 }
      }
    }
  }
`;

const defaultAddressQuery = `#graphql
  query OrderCustomerDefaultAddress($id: ID!) {
    customer(id: $id) { defaultAddress { id } }
  }
`;

const restoreDefaultAddressMutation = `#graphql
  mutation RestoreTestCustomerDefaultAddress($customerId: ID!, $addressId: ID!) {
    customerUpdateDefaultAddress(customerId: $customerId, addressId: $addressId) {
      customer { defaultAddress { id } }
      userErrors { field message }
    }
  }
`;

const createOrderMutation = `#graphql
  mutation GenerateTestOrder($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput!) {
    orderCreate(order: $order, options: $options) {
      order { id }
      userErrors { code field message }
    }
  }
`;

const orderReconciliationQuery = `#graphql
  query ReconcileTestOrder($query: String!) {
    orders(first: 2, query: $query) {
      nodes { id tags test }
      pageInfo { hasNextPage }
    }
  }
`;

const id = v.pipe(v.string(), v.nonEmpty());
const errors = v.optional(v.pipe(v.array(v.unknown()), v.empty()));
const inputResponse = v.object({
  errors,
  data: v.object({
    currentAppInstallation: v.object({
      accessScopes: v.array(v.object({ handle: v.string() })),
    }),
    productVariants: v.object({ nodes: v.array(v.object({ id })) }),
    orders: v.object({ pageInfo: v.object({ hasNextPage: v.boolean() }) }),
  }),
});
const customerResponse = v.object({
  errors,
  data: v.object({ nodes: v.array(v.nullable(v.object({ id }))) }),
});
const customerSearchResponse = v.object({
  errors,
  data: v.object({
    nodes: v.array(
      v.nullable(
        v.object({
          id,
          firstName: v.nullable(v.string()),
          lastName: v.nullable(v.string()),
          displayName: v.string(),
          defaultEmailAddress: v.nullable(
            v.object({ emailAddress: v.nullable(v.string()) }),
          ),
        }),
      ),
    ),
  }),
});
const text = v.nullable(v.string());
const customerAddressResponse = v.object({
  errors,
  data: v.object({
    nodes: v.array(
      v.nullable(
        v.object({
          id,
          firstName: text,
          lastName: text,
          defaultAddress: v.nullable(
            v.object({
              address1: text,
              address2: text,
              city: text,
              provinceCode: text,
              zip: text,
              countryCodeV2: v.nullable(v.string()),
            }),
          ),
        }),
      ),
    ),
  }),
});
const defaultAddressResponse = v.object({
  errors,
  data: v.object({
    customer: v.nullable(
      v.object({ defaultAddress: v.nullable(v.object({ id })) }),
    ),
  }),
});
const restoreResponse = v.object({
  errors,
  data: v.object({
    customerUpdateDefaultAddress: v.nullable(
      v.object({
        customer: v.nullable(
          v.object({ defaultAddress: v.nullable(v.object({ id })) }),
        ),
        userErrors: v.array(v.unknown()),
      }),
    ),
  }),
});
const reconciliationResponse = v.object({
  errors,
  data: v.object({
    orders: v.object({
      nodes: v.array(
        v.object({ id, tags: v.array(v.string()), test: v.boolean() }),
      ),
      pageInfo: v.object({ hasNextPage: v.boolean() }),
    }),
  }),
});
const rejectionSchema = v.object({
  code: v.nullish(
    v.picklist([
      "FULFILLMENT_SERVICE_INVALID",
      "INVALID",
      "INVENTORY_CLAIM_FAILED",
      "PROCESSED_AT_INVALID",
      "REDUNDANT_CUSTOMER_FIELDS",
      "SHOP_DORMANT",
      "TAX_LINE_RATE_MISSING",
    ]),
  ),
  field: v.nullish(v.array(v.string())),
});
const orderFieldNames = new Set([
  "order",
  "customer",
  "customerId",
  "customer_id",
  "toAssociate",
  "to_associate",
  "id",
  "lineItems",
  "line_items",
  "variantId",
  "variant_id",
  "quantity",
  "requiresShipping",
  "requires_shipping",
  "financialStatus",
  "financial_status",
  "inventoryBehaviour",
  "inventory_behaviour",
  "shippingAddress",
  "shipping_address",
  "billingAddress",
  "billing_address",
  "currency",
  "test",
  "tags",
  "transactions",
  "processedAt",
  "processed_at",
  "customAttributes",
  "custom_attributes",
  "note_attributes",
  "note",
  "key",
  "value",
  "metafields",
  "namespace",
  "type",
  "shippingLines",
  "shipping_lines",
  "title",
  "priceSet",
  "price_set",
  "shopMoney",
  "amount",
  "currencyCode",
  "firstName",
  "first_name",
  "lastName",
  "last_name",
  "address1",
  "address2",
  "city",
  "provinceCode",
  "province_code",
  "zip",
  "countryCode",
  "country_code",
]);

export function getOrderRejection(errors: unknown[]) {
  for (const error of errors) {
    const parsed = v.safeParse(rejectionSchema, error);
    if (!parsed.success) continue;
    const { code, field } = parsed.output;
    const safeField = field
      ?.filter((part) => orderFieldNames.has(part) || /^\d{1,3}$/.test(part))
      .join(".");
    if (code || safeField)
      return { code: code ?? null, field: safeField || null };
  }
  return null;
}

export async function read<TSchema extends v.GenericSchema>(
  admin: AdminApiContext,
  query: string,
  schema: TSchema,
  variables?: Record<string, unknown>,
  apiVersion?: ApiVersion,
) {
  try {
    const response = await admin.graphql(query, {
      variables,
      // Left out by default, so that the version of the app applies.
      ...(apiVersion && { apiVersion }),
      tries: 1,
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    if (!response.ok) throw response;
    const body: unknown = await response.json();
    if (isAccessDenied(body)) throw new Response(null, { status: 403 });
    return v.parse(schema, body);
  } catch (error) {
    preserveAuthorizationFailure(error);
    const sdk = v.safeParse(sdkQueryError, error);
    if (
      sdk.success &&
      isAccessDenied({ errors: sdk.output.body.errors.graphQLErrors })
    ) {
      throw new Response(null, { status: 403 });
    }
    throw error;
  }
}

export async function getOrderGenerationVariant(admin: AdminApiContext) {
  const { data } = await read(admin, orderInputQuery, inputResponse);
  const scopes = new Set(
    data.currentAppInstallation.accessScopes.map(({ handle }) => handle),
  );
  if (
    !scopes.has("write_orders") ||
    (!scopes.has("read_products") && !scopes.has("write_products"))
  ) {
    throw new Response(null, { status: 403 });
  }
  return data.productVariants.nodes[0]?.id;
}

export type OrderCustomer = {
  id: string;
  // The name and default address; null without an address or when not read.
  address: ShippingAddressInput | null;
};

/**
 * Reads the given customers in batches, in the given order, and yields each
 * batch with those that still exist. Addresses are read only when asked for.
 * The caller stops reading once it has found enough.
 */
export async function* readGeneratedCustomers(
  admin: AdminApiContext,
  ids: string[],
  withAddress: boolean,
): AsyncGenerator<{ ids: string[]; customers: OrderCustomer[] }> {
  for (let offset = 0; offset < ids.length; offset += 50) {
    const batch = ids.slice(offset, offset + 50);
    if (!withAddress) {
      const { data } = await read(
        admin,
        generatedCustomerQuery,
        customerResponse,
        { ids: batch },
      );
      const available = new Set(data.nodes.map((node) => node?.id));
      yield {
        ids: batch,
        customers: batch
          .filter((id) => available.has(id))
          .map((id) => ({ id, address: null })),
      };
      continue;
    }
    const { data } = await read(
      admin,
      customerAddressQuery,
      customerAddressResponse,
      { ids: batch },
    );
    const customers = data.nodes.flatMap((node): OrderCustomer[] => {
      if (!node) return [];
      const address = node.defaultAddress;
      if (!address?.countryCodeV2) return [{ id: node.id, address: null }];
      const { countryCodeV2, ...rest } = address;
      return [
        {
          id: node.id,
          address: {
            firstName: node.firstName,
            lastName: node.lastName,
            ...rest,
            countryCode: countryCodeV2,
          },
        },
      ];
    });
    yield { ids: batch, customers };
  }
}

export const customerSearchLimit = 20;

const normalize = (value: string) =>
  value.normalize("NFKC").toLowerCase().replace(/\s/g, "");

/**
 * Matches names and email addresses among the given customers only, from the
 * position given by the cursor. Shopify is queried by ID, so customers the app
 * neither generated nor registered can never be returned. The next cursor is
 * the position of the first match not returned, so it is given only when one
 * more customer matches.
 */
export async function searchGeneratedCustomers(
  admin: AdminApiContext,
  ids: string[],
  term: string,
  registered: Set<string> = new Set(),
  start = 0,
) {
  const needle = normalize(term);
  const matches: CustomerChoice[] = [];
  let nextCursor: string | null = null;
  scan: for (let offset = start; offset < ids.length; offset += 100) {
    const { data } = await read(
      admin,
      customerSearchQuery,
      customerSearchResponse,
      { ids: ids.slice(offset, offset + 100) },
    );
    for (const [index, node] of data.nodes.entries()) {
      if (!node) continue;
      const { firstName, lastName, displayName } = node;
      const email = node.defaultEmailAddress?.emailAddress ?? null;
      const candidates = [
        displayName,
        `${lastName ?? ""}${firstName ?? ""}`,
        `${firstName ?? ""}${lastName ?? ""}`,
        email ?? "",
      ];
      if (!candidates.some((value) => normalize(value).includes(needle)))
        continue;
      if (matches.length === customerSearchLimit) {
        nextCursor = String(offset + index);
        break scan;
      }
      matches.push({
        id: node.id,
        name: familyFirstName(node) ?? displayName,
        email,
        kind: registered.has(node.id) ? "registered" : "generated",
        selectable: true,
      });
    }
  }
  return { customers: matches, nextCursor };
}

/** The customer's current default address ID; null without one. */
export async function getDefaultAddressId(
  admin: AdminApiContext,
  customerId: string,
) {
  const { data } = await read(
    admin,
    defaultAddressQuery,
    defaultAddressResponse,
    {
      id: customerId,
    },
  );
  return data.customer?.defaultAddress?.id ?? null;
}

/**
 * Makes the given saved address the customer's default again. True only when
 * Shopify confirms it; authorization failures still reach the caller.
 */
export async function restoreDefaultAddress(
  admin: AdminApiContext,
  customerId: string,
  addressId: string,
) {
  try {
    const { data } = await read(
      admin,
      restoreDefaultAddressMutation,
      restoreResponse,
      { customerId, addressId },
    );
    const result = data.customerUpdateDefaultAddress;
    return (
      !!result &&
      !result.userErrors.length &&
      result.customer?.defaultAddress?.id === addressId
    );
  } catch (error) {
    if (error instanceof Response) throw error;
    return false;
  }
}

export function createTestOrder(
  admin: AdminApiContext,
  {
    customerId,
    lineItems,
    tag,
    processedAt,
    customAttributes,
    note,
    tags,
    metafields,
    shippingAddress,
    shippingLine,
  }: {
    customerId: string;
    lineItems: OrderLineItem[];
    tag: string;
    processedAt?: Date | null;
    customAttributes?: OrderAttribute[] | null;
    note?: string | null;
    // Copied tags. The app's own tags are always set as well.
    tags?: string[] | null;
    // Metafields copied from a source order, as they were read.
    metafields?: OrderMetafield[] | null;
    shippingAddress?: ShippingAddressInput | null;
    shippingLine?: OrderShippingLine | null;
  },
) {
  return writeShopifyResource(
    admin,
    createOrderMutation,
    {
      order: {
        customer: { toAssociate: { id: customerId } },
        // priceSet is omitted so that the price comes from the variant.
        // requiresShipping is never inherited from the variant; it is sent
        // when recorded, and left out for runs recorded before #82.
        lineItems: lineItems.map(
          ({ variantId, quantity, requiresShipping }) => ({
            variantId,
            quantity,
            ...(requiresShipping !== undefined && { requiresShipping }),
          }),
        ),
        tags: [...new Set(["testdata-jp", tag, ...(tags ?? [])])],
        test: true,
        financialStatus: "PENDING",
        ...(processedAt && { processedAt: processedAt.toISOString() }),
        ...(customAttributes?.length && { customAttributes }),
        ...(note && { note }),
        ...(metafields?.length && { metafields }),
        ...(shippingAddress && { shippingAddress }),
        ...(shippingLine && {
          shippingLines: [
            {
              title: shippingLine.title,
              priceSet: {
                shopMoney: {
                  amount: shippingLine.amount,
                  currencyCode: shippingLine.currencyCode,
                },
              },
            },
          ],
        }),
      },
      options: {
        inventoryBehaviour: "BYPASS",
        sendReceipt: false,
        sendFulfillmentReceipt: false,
      },
    },
    "orderCreate",
    "order",
  );
}

export async function findTestOrder(admin: AdminApiContext, tags: string[]) {
  const { data } = await read(
    admin,
    orderReconciliationQuery,
    reconciliationResponse,
    {
      query: tags.map((tag) => `tag:"${tag}"`).join(" OR "),
    },
  );
  const { nodes, pageInfo } = data.orders;
  if (pageInfo.hasNextPage || nodes.length !== 1) return;
  const [order] = nodes;
  if (
    order.test &&
    order.tags.includes("testdata-jp") &&
    tags.some((tag) => order.tags.includes(tag))
  ) {
    return order.id;
  }
}
