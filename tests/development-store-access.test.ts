import type { ActionFunctionArgs } from "react-router";
import { beforeEach, expect, test, vi } from "vitest";

import { enqueueCustomerJob } from "../app/db/generation-jobs.server";
import { action as generateCustomers } from "../app/routes/app.customers";
import { action as deleteGeneratedData } from "../app/routes/app.history_.cleanup";
import { action as generateOrders } from "../app/routes/app.orders";
import { authenticate } from "../app/shopify.server";
import { developmentStoreAction } from "../app/development-store-access.server";

vi.mock("../app/shopify.server", () => ({ authenticate: { admin: vi.fn() } }));
vi.mock("../app/db/generation-jobs.server", () => ({
  enqueueCustomerJob: vi.fn(),
  getGenerationJob: vi.fn(),
}));
vi.mock("../app/services/customer-generation.server", () => ({
  summarizeCustomerRun: vi.fn(),
}));

const graphql = vi.fn();
const context = {
  admin: { graphql },
  session: { shop: "authenticated-store.myshopify.com" },
};
function makeActionArgs(page: string): ActionFunctionArgs {
  const pattern = `/app/${page}`;
  const url = new URL(
    `${pattern}?shop=untrusted-store.myshopify.com`,
    "https://app.example",
  );
  return {
    request: new Request(url, { method: "POST" }),
    url,
    pattern,
    params: {},
    context: {},
  };
}

const args = makeActionArgs("customers");

const execute = vi.fn(
  (
    _args: ActionFunctionArgs,
    shopContext: Awaited<ReturnType<typeof authenticate.admin>>,
  ) => shopContext.admin.graphql("mutation MockWrite { __typename }"),
);
const protectedAction = developmentStoreAction(execute);

function shopPlan(partnerDevelopment: unknown) {
  return { data: { shop: { plan: { partnerDevelopment } } } };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(authenticate.admin).mockResolvedValue(
    context as unknown as Awaited<ReturnType<typeof authenticate.admin>>,
  );
});

test("checks the authenticated store before handing it to the write operation", async () => {
  const success = new Response(null, { status: 204 });
  graphql
    .mockResolvedValueOnce(Response.json(shopPlan(true)))
    .mockResolvedValueOnce(success);

  expect(await protectedAction(args)).toBe(success);
  expect(authenticate.admin).toHaveBeenCalledWith(args.request);
  expect(execute).toHaveBeenCalledExactlyOnceWith(args, context);
  expect(graphql).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining("query DevelopmentStorePlan"),
    { signal: expect.any(AbortSignal) },
  );
  expect(graphql).toHaveBeenNthCalledWith(
    2,
    "mutation MockWrite { __typename }",
  );
});

test("rejects a non-development store without calling the write operation", async () => {
  graphql.mockResolvedValueOnce(Response.json(shopPlan(false)));

  expect((await protectedAction(args)).status).toBe(403);
  expect(execute).not.toHaveBeenCalled();
  expect(graphql).toHaveBeenCalledTimes(1);
});

test.each([
  ["missing development flag", () => Response.json(shopPlan(undefined))],
  ["non-boolean development flag", () => Response.json(shopPlan("true"))],
  [
    "GraphQL errors alongside data",
    () =>
      Response.json({
        ...shopPlan(true),
        errors: [{ message: "Access denied" }],
      }),
  ],
  [
    "non-success HTTP status",
    () => Response.json(shopPlan(true), { status: 429 }),
  ],
  ["invalid JSON", () => new Response("not JSON")],
])(
  "blocks writes if the result is inconclusive (%s)",
  async (_case, response) => {
    graphql.mockResolvedValueOnce(response());

    expect((await protectedAction(args)).status).toBe(503);
    expect(execute).not.toHaveBeenCalled();
    expect(graphql).toHaveBeenCalledTimes(1);
  },
);

test("blocks writes if the store lookup throws", async () => {
  graphql.mockRejectedValueOnce(new Error("Request failed"));

  expect((await protectedAction(args)).status).toBe(503);
  expect(execute).not.toHaveBeenCalled();
});

test("does not query the store or write when authentication fails", async () => {
  const authResponse = new Response(null, { status: 401 });
  vi.mocked(authenticate.admin).mockRejectedValueOnce(authResponse);

  await expect(protectedAction(args)).rejects.toBe(authResponse);
  expect(graphql).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
});

test("preserves Shopify SDK authentication responses during the store lookup", async () => {
  const authResponse = new Response(null, { status: 401 });
  graphql.mockRejectedValueOnce(authResponse);

  await expect(protectedAction(args)).rejects.toBe(authResponse);
  expect(execute).not.toHaveBeenCalled();
});

test.each([
  ["customers", generateCustomers, 400],
  ["orders", generateOrders, 400],
  ["history/cleanup", deleteGeneratedData, 400],
] as const)(
  "applies the guard at the %s route action",
  async (page, action, allowedStatus) => {
    const routeArgs = makeActionArgs(page);

    for (const [payload, status] of [
      [shopPlan(false), 403],
      [shopPlan(undefined), 503],
      [shopPlan(true), allowedStatus],
    ] as const) {
      graphql.mockResolvedValueOnce(Response.json(payload));
      expect((await action(routeArgs)).status).toBe(status);
    }

    expect(graphql).toHaveBeenCalledTimes(3);
    expect(enqueueCustomerJob).not.toHaveBeenCalled();
  },
);
