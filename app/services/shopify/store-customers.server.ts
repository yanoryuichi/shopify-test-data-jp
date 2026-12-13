import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import * as v from "valibot";

import { read } from "./order-write.server";
import { familyFirstName } from "./resource-labels.server";

const storeCustomerSearchQuery = `#graphql
  query StoreCustomerSearch(
    $first: Int!
    $after: String
    $query: String
    $sortKey: CustomerSortKeys!
    $reverse: Boolean!
  ) {
    customers(
      first: $first
      after: $after
      query: $query
      sortKey: $sortKey
      reverse: $reverse
    ) {
      nodes {
        id
        firstName
        lastName
        displayName
        defaultEmailAddress { emailAddress }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const storeCustomerQuery = `#graphql
  query StoreCustomer($id: ID!) {
    customer(id: $id) { id }
  }
`;

const errors = v.optional(v.pipe(v.array(v.unknown()), v.empty()));
const text = v.nullable(v.string());
const customerNode = v.object({
  id: v.pipe(v.string(), v.nonEmpty()),
  firstName: text,
  lastName: text,
  displayName: v.string(),
  defaultEmailAddress: v.nullable(v.object({ emailAddress: text })),
});
const searchResponse = v.object({
  errors,
  data: v.object({
    customers: v.object({
      nodes: v.array(customerNode),
      pageInfo: v.object({
        hasNextPage: v.boolean(),
        endCursor: v.nullable(v.string()),
      }),
    }),
  }),
});
const customerResponse = v.object({
  errors,
  data: v.object({ customer: v.nullable(v.object({ id: v.string() })) }),
});

export const storeCustomerSearchLimit = 20;

/**
 * The search terms for Shopify's search syntax: every word must match the
 * start of a word of the customer, such as a name or an email address.
 * Special characters are escaped and words are lowercased, so that nothing
 * the user types is read as a field, a connective or a modifier.
 */
export function toCustomerSearchQuery(term: string) {
  const words = term
    .normalize("NFKC")
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/^[-'"]+/, "").replace(/[\\:()"'*]/g, "\\$&"))
    .filter(Boolean)
    .slice(0, 5);
  return words.length ? words.map((word) => `${word}*`).join(" ") : null;
}

/**
 * Searches every customer of the authenticated store by name or email; an
 * empty term lists the newest. A next page is read with the cursor of the
 * previous one. Nothing is stored or logged.
 */
export async function searchStoreCustomers(
  admin: AdminApiContext,
  term: string,
  after?: string,
) {
  const query = toCustomerSearchQuery(term);
  const { data } = await read(admin, storeCustomerSearchQuery, searchResponse, {
    first: storeCustomerSearchLimit,
    after: after ?? null,
    query,
    sortKey: query ? "RELEVANCE" : "CREATED_AT",
    reverse: !query,
  });
  const { nodes, pageInfo } = data.customers;
  const nextCursor = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  return {
    customers: nodes.map((node) => ({
      id: node.id,
      name: familyFirstName(node) ?? node.displayName,
      email: node.defaultEmailAddress?.emailAddress ?? null,
    })),
    truncated: !!nextCursor,
    nextCursor,
  };
}

/** True when the customer exists in the authenticated store. */
export async function storeCustomerExists(
  admin: AdminApiContext,
  customerId: string,
) {
  const { data } = await read(admin, storeCustomerQuery, customerResponse, {
    id: customerId,
  });
  return data.customer?.id === customerId;
}
