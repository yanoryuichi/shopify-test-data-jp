import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import * as v from "valibot";

import {
  makeTestCustomer,
  testCustomerAddress,
} from "../customer-test-data.server";
import {
  isAccessDenied,
  requestTimeoutMs,
  sdkQueryError,
  writeShopifyResource,
} from "./resource-write.server";

// Check access without fetching customer records or their contact details.
const customerAccessQuery = `#graphql
  query CustomerGenerationAccess {
    customers(first: 1) {
      pageInfo { hasNextPage }
    }
  }
`;

const createCustomerMutation = `#graphql
  mutation GenerateTestCustomer($input: CustomerInput!) {
    customerCreate(input: $input) {
      customer { id }
      userErrors { field }
    }
  }
`;

const createAddressMutation = `#graphql
  mutation RegisterTestCustomerAddress($customerId: ID!, $address: MailingAddressInput!) {
    customerAddressCreate(customerId: $customerId, address: $address, setAsDefault: true) {
      address { id }
      userErrors { field }
    }
  }
`;

const customerReconciliationQuery = `#graphql
  query ReconcileTestCustomer($query: String!) {
    customers(first: 2, query: $query) {
      nodes {
        id
        tags
        defaultEmailAddress { emailAddress }
        defaultAddress { address1 city zip countryCodeV2 }
      }
      pageInfo { hasNextPage }
    }
  }
`;

const reconciliationResponse = v.object({
  data: v.object({
    customers: v.object({
      nodes: v.array(
        v.object({
          id: v.pipe(
            v.string(),
            v.regex(/^gid:\/\/shopify\/Customer\/[0-9]+$/),
          ),
          tags: v.array(v.string()),
          defaultEmailAddress: v.nullable(
            v.object({ emailAddress: v.string() }),
          ),
          defaultAddress: v.nullable(
            v.object({
              address1: v.nullable(v.string()),
              city: v.nullable(v.string()),
              zip: v.nullable(v.string()),
              countryCodeV2: v.nullable(v.string()),
            }),
          ),
        }),
      ),
      pageInfo: v.object({ hasNextPage: v.boolean() }),
    }),
  }),
  errors: v.optional(v.pipe(v.array(v.unknown()), v.empty())),
});

export async function findTestCustomer(
  admin: AdminApiContext,
  tag: string,
  email: string,
) {
  try {
    const response = await admin.graphql(customerReconciliationQuery, {
      variables: { query: `tag:"${tag}" email:"${email}"` },
      tries: 1,
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    if (!response.ok) return;
    const parsed = v.safeParse(reconciliationResponse, await response.json());
    if (!parsed.success) return;
    const { nodes, pageInfo } = parsed.output.data.customers;
    const matches = nodes.filter(
      (node) =>
        node.tags.includes(tag) &&
        node.defaultEmailAddress?.emailAddress === email,
    );
    if (pageInfo.hasNextPage || matches.length !== 1) return;

    const { id, defaultAddress: address } = matches[0];
    return {
      id,
      hasTestAddress:
        address?.address1 === testCustomerAddress.address1 &&
        address.city === testCustomerAddress.city &&
        address.zip === testCustomerAddress.zip &&
        address.countryCodeV2 === testCustomerAddress.countryCode,
    };
  } catch (error) {
    if (error instanceof Response) throw error;
  }
}

const customerAccessResponse = v.object({
  data: v.object({
    customers: v.object({ pageInfo: v.object({ hasNextPage: v.boolean() }) }),
  }),
  errors: v.optional(v.pipe(v.array(v.unknown()), v.empty())),
});

export async function checkCustomerGenerationAccess(admin: AdminApiContext) {
  try {
    const response = await admin.graphql(customerAccessQuery, {
      tries: 1,
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    if (response.status === 403) return "denied";
    if (!response.ok) return "unknown";

    const body: unknown = await response.json();
    if (isAccessDenied(body)) return "denied";
    if (v.safeParse(customerAccessResponse, body).success) return "allowed";
  } catch (error) {
    if (error instanceof Response) throw error;
    // The Shopify SDK throws GraphQL errors instead of returning a Response.
    const parsed = v.safeParse(sdkQueryError, error);
    if (
      parsed.success &&
      isAccessDenied({ errors: parsed.output.body.errors.graphQLErrors })
    ) {
      return "denied";
    }
  }
  return "unknown";
}

export function createTestCustomer(
  admin: AdminApiContext,
  input: ReturnType<typeof makeTestCustomer>,
) {
  return writeShopifyResource(
    admin,
    createCustomerMutation,
    { input },
    "customerCreate",
    "customer",
  );
}

export function registerTestCustomerAddress(
  admin: AdminApiContext,
  customerId: string,
) {
  return writeShopifyResource(
    admin,
    createAddressMutation,
    { customerId, address: testCustomerAddress },
    "customerAddressCreate",
    "address",
  );
}
