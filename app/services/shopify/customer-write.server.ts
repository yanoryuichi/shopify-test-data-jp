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
  body: v.object({ errors: v.object({ graphQLErrors: v.array(v.unknown()) }) }),
});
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

export async function checkCustomerGenerationAccess(admin: AdminApiContext) {
  try {
    const response = await admin.graphql(customerAccessQuery, { tries: 1 });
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
    const response = await admin.graphql(operation, { variables, tries: 1 });
    if (!response.ok) return { status: "unknown" } as const;

    const result = v.safeParse(mutationResponse, await response.json());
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
    // An SDK authorization response still needs to reach the embedded app.
    if (error instanceof Response) throw error;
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
