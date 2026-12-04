import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import * as v from "valibot";

import type { CleanupKind } from "../../db/generated-data-cleanup.server";
import {
  preserveAuthorizationFailure,
  requestTimeoutMs,
} from "./resource-write.server";

const ordersQuery = `#graphql
  query CleanupOrders($ids: [ID!]!) {
    currentAppInstallation { accessScopes { handle } }
    nodes(ids: $ids) { ... on Order { id test } }
  }
`;

const customersQuery = `#graphql
  query CleanupCustomers($ids: [ID!]!) {
    currentAppInstallation { accessScopes { handle } }
    nodes(ids: $ids) { ... on Customer { id canDelete } }
  }
`;

const orderDelete = `#graphql
  mutation DeleteGeneratedOrder($id: ID!) {
    orderDelete(orderId: $id) { deletedId userErrors { code } }
  }
`;

const customerDelete = `#graphql
  mutation DeleteGeneratedCustomer($id: ID!) {
    customerDelete(input: { id: $id }) { deletedCustomerId userErrors { field } }
  }
`;

const response = v.object({
  errors: v.optional(v.pipe(v.array(v.unknown()), v.empty())),
  data: v.record(v.string(), v.unknown()),
});
const lookupSchema = v.object({
  currentAppInstallation: v.object({
    accessScopes: v.array(v.object({ handle: v.string() })),
  }),
  nodes: v.array(
    v.nullable(
      v.object({
        id: v.string(),
        test: v.optional(v.boolean()),
        canDelete: v.optional(v.boolean()),
      }),
    ),
  ),
});
const deletionSchema = v.object({
  deletedId: v.optional(v.nullable(v.string())),
  deletedCustomerId: v.optional(v.nullable(v.string())),
  userErrors: v.array(v.unknown()),
});

async function request(
  admin: AdminApiContext,
  operation: string,
  variables: Record<string, unknown>,
) {
  try {
    const result = await admin.graphql(operation, {
      variables,
      tries: 1,
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    if (result.status === 401 || result.status === 403) throw result;
    if (!result.ok) return;
    const parsed = v.safeParse(response, await result.json());
    if (parsed.success) return parsed.output.data;
  } catch (error) {
    preserveAuthorizationFailure(error);
  }
}

export async function readCleanupTargets(
  admin: AdminApiContext,
  kind: CleanupKind,
  ids: string[],
) {
  const data = await request(
    admin,
    kind === "orders" ? ordersQuery : customersQuery,
    { ids },
  );
  const result = v.safeParse(lookupSchema, data);
  if (!result.success) return;
  const { nodes, currentAppInstallation } = result.output;
  if (
    !currentAppInstallation.accessScopes.some(
      ({ handle }) => handle === `write_${kind}`,
    )
  )
    return;
  if (
    nodes.length !== ids.length ||
    nodes.some((node, index) => node && node.id !== ids[index])
  )
    return;
  return nodes;
}

export async function deleteGeneratedResource(
  admin: AdminApiContext,
  kind: CleanupKind,
  id: string,
) {
  const order = kind === "orders";
  const data = await request(admin, order ? orderDelete : customerDelete, {
    id,
  });
  const result = v.safeParse(
    deletionSchema,
    order ? data?.orderDelete : data?.customerDelete,
  );
  if (!result.success) return "unknown";
  const deletedId = order
    ? result.output.deletedId
    : result.output.deletedCustomerId;
  if (deletedId === id && !result.output.userErrors.length) return "deleted";
  if (deletedId === null && result.output.userErrors.length) return "rejected";
  return "unknown";
}
