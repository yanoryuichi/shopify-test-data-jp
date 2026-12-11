import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import * as v from "valibot";

import type { CleanupKind } from "../../db/generated-data-cleanup.server";
import { preserveAuthorizationFailure } from "./resource-write.server";

const orderLabelsQuery = `#graphql
  query GeneratedOrderLabels($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Order { id name }
    }
  }
`;

const customerLabelsQuery = `#graphql
  query GeneratedCustomerLabels($ids: [ID!]!) {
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

const productLabelsQuery = `#graphql
  query GeneratedProductLabels($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Product { id title }
    }
  }
`;

const labelQueries = {
  customers: customerLabelsQuery,
  orders: orderLabelsQuery,
  products: productLabelsQuery,
};

const batchSize = 100;
// Labels are supplementary, so a page should not wait as long as a write does.
const labelTimeoutMs = 5_000;

const response = v.object({
  errors: v.optional(v.pipe(v.array(v.unknown()), v.empty())),
  data: v.object({
    nodes: v.array(
      v.nullable(
        v.object({
          id: v.string(),
          name: v.optional(v.string()),
          title: v.optional(v.string()),
          displayName: v.optional(v.string()),
          firstName: v.optional(v.nullable(v.string())),
          lastName: v.optional(v.nullable(v.string())),
          defaultEmailAddress: v.optional(
            v.nullable(v.object({ emailAddress: v.nullable(v.string()) })),
          ),
        }),
      ),
    ),
  }),
});

/** A Japanese name, family name first, as the test data is made. */
export function familyFirstName({
  firstName,
  lastName,
  displayName,
}: {
  firstName?: string | null;
  lastName?: string | null;
  displayName?: string | null;
}) {
  const name = [lastName, firstName]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" ");
  return name || displayName || undefined;
}

export type ResourceLabel = { name: string; email?: string };

function toLabel(
  node: NonNullable<v.InferOutput<typeof response>["data"]["nodes"][number]>,
): ResourceLabel | undefined {
  if (node.name) return { name: node.name };
  if (node.title) return { name: node.title };
  const name = familyFirstName(node);
  if (!name) return;
  const email = node.defaultEmailAddress?.emailAddress;
  return email ? { name, email } : { name };
}

/** One line for a resource, such as `山田 太郎（taro@example.com）`. */
export const formatResourceLabel = ({ name, email }: ResourceLabel) =>
  email ? `${name}（${email}）` : name;

/** Returns the labels that could be read. Missing entries are shown by ID. */
export async function readResourceLabels(
  admin: AdminApiContext,
  kind: CleanupKind,
  ids: string[],
) {
  const labels = new Map<string, ResourceLabel>();
  const query = labelQueries[kind];
  try {
    for (let offset = 0; offset < ids.length; offset += batchSize) {
      const result = await admin.graphql(query, {
        variables: { ids: ids.slice(offset, offset + batchSize) },
        tries: 1,
        signal: AbortSignal.timeout(labelTimeoutMs),
      });
      if (result.status === 401) throw result;
      if (!result.ok) break;
      const parsed = v.safeParse(response, await result.json());
      if (!parsed.success) break;
      for (const node of parsed.output.data.nodes) {
        const label = node && toLabel(node);
        if (node && label) labels.set(node.id, label);
      }
    }
  } catch (error) {
    try {
      preserveAuthorizationFailure(error);
    } catch (failure) {
      // Denied access only hides labels; reauthentication still has to happen.
      if (!(failure instanceof Response) || failure.status !== 403)
        throw failure;
    }
  }
  return labels;
}
