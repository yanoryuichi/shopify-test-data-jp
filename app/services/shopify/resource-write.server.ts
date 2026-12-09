import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import * as v from "valibot";

export const requestTimeoutMs = 15_000;

const resource = v.nullable(v.object({ id: v.pipe(v.string(), v.nonEmpty()) }));
const mutationResponse = v.object({
  data: v.optional(v.record(v.string(), v.unknown())),
  errors: v.optional(v.array(v.unknown())),
});
const payloadSchema = v.object({
  customer: v.optional(resource),
  address: v.optional(resource),
  order: v.optional(resource),
  product: v.optional(resource),
  userErrors: v.array(v.unknown()),
});

const deniedErrors = v.object({
  errors: v.array(
    v.object({
      extensions: v.optional(v.object({ code: v.optional(v.string()) })),
    }),
  ),
});
export const sdkQueryError = v.object({
  body: v.object({
    data: v.optional(v.unknown()),
    errors: v.object({ graphQLErrors: v.array(v.unknown()) }),
  }),
});
const sdkHttpError = v.object({ response: v.object({ code: v.number() }) });

export function preserveAuthorizationFailure(error: unknown) {
  if (error instanceof Response) throw error;
  const http = v.safeParse(sdkHttpError, error);
  if (http.success && [401, 403].includes(http.output.response.code)) {
    throw new Response(null, { status: http.output.response.code });
  }
}

export function isAccessDenied(body: unknown) {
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

export async function writeShopifyResource(
  admin: AdminApiContext,
  operation: string,
  variables: Record<string, unknown>,
  mutation: string,
  resultKey: "customer" | "address" | "order" | "product",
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
      return { status: "rejected", errors: payload.output.userErrors } as const;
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
