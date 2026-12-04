import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import * as v from "valibot";

import {
  makeTestCustomer,
  testCustomerAddress,
} from "../customer-test-data.server";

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

const requestTimeoutMs = 15_000;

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

const resource = v.nullable(v.object({ id: v.pipe(v.string(), v.nonEmpty()) }));
const mutationResponse = v.object({
  data: v.optional(v.record(v.string(), v.unknown())),
  errors: v.optional(v.array(v.unknown())),
});
const payloadSchema = v.object({
  customer: v.optional(resource),
  address: v.optional(resource),
  userErrors: v.array(v.unknown()),
});

const deniedErrors = v.object({
  errors: v.array(
    v.object({
      extensions: v.optional(v.object({ code: v.optional(v.string()) })),
    }),
  ),
});
const sdkQueryError = v.object({
  body: v.object({
    data: v.optional(v.unknown()),
    errors: v.object({ graphQLErrors: v.array(v.unknown()) }),
  }),
});
const sdkHttpError = v.object({ response: v.object({ code: v.number() }) });

function preserveAuthorizationFailure(error: unknown) {
  if (error instanceof Response) throw error;
  const http = v.safeParse(sdkHttpError, error);
  if (http.success && [401, 403].includes(http.output.response.code)) {
    throw new Response(null, { status: http.output.response.code });
  }
}
const customerAccessResponse = v.object({
  data: v.object({
    customers: v.object({ pageInfo: v.object({ hasNextPage: v.boolean() }) }),
  }),
  errors: v.optional(v.pipe(v.array(v.unknown()), v.empty())),
});

function isAccessDenied(body: unknown) {
  const parsed = v.safeParse(deniedErrors, body);
  return (
    parsed.success &&
    parsed.output.errors.some(
      (error) => error.extensions?.code === "ACCESS_DENIED",
    )
  );
}

function wasThrottledBeforeExecution(errors: unknown) {
  const parsed = v.safeParse(deniedErrors, { errors });
  return (
    parsed.success &&
    parsed.output.errors.length > 0 &&
    parsed.output.errors.every(
      (error) => error.extensions?.code === "THROTTLED",
    )
  );
}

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

async function writeCustomerResource(
  admin: AdminApiContext,
  operation: string,
  variables: Record<string, unknown>,
  mutation: string,
  resultKey: "customer" | "address",
) {
  try {
    const response = await admin.graphql(operation, {
      variables,
      tries: 1,
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    if (response.status === 401 || response.status === 403) throw response;
    if (response.status === 429) return { status: "throttled" } as const;
    if (!response.ok) return { status: "unknown" } as const;

    const result = v.safeParse(mutationResponse, await response.json());
    if (
      result.success &&
      !result.output.data &&
      wasThrottledBeforeExecution(result.output.errors)
    ) {
      return { status: "throttled" } as const;
    }
    if (!result.success || result.output.errors?.length) {
      return { status: "unknown" } as const;
    }

    const payload = v.safeParse(payloadSchema, result.output.data?.[mutation]);
    if (!payload.success) return { status: "unknown" } as const;

    const created = payload.output[resultKey];
    if (created) {
      return { status: "created", id: created.id } as const;
    }
    if (payload.output.userErrors.length)
      return { status: "rejected" } as const;
  } catch (error) {
    preserveAuthorizationFailure(error);
    const sdk = v.safeParse(sdkQueryError, error);
    if (
      sdk.success &&
      !sdk.output.body.data &&
      wasThrottledBeforeExecution(sdk.output.body.errors.graphQLErrors)
    ) {
      return { status: "throttled" } as const;
    }
  }
  return { status: "unknown" } as const;
}

export function createTestCustomer(
  admin: AdminApiContext,
  input: ReturnType<typeof makeTestCustomer>,
) {
  return writeCustomerResource(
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
  return writeCustomerResource(
    admin,
    createAddressMutation,
    { customerId, address: testCustomerAddress },
    "customerAddressCreate",
    "address",
  );
}
