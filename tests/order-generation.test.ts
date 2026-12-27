import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createStaticHandler,
  createStaticRouter,
  StaticRouterProvider,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
} from "react-router";
import { afterAll, expect, test, vi } from "vitest";

import {
  reserveCustomerRun,
  transitionCustomer,
} from "../app/db/generated-customers.server";
import {
  getOrderRun,
  transitionOrder,
} from "../app/db/generated-orders.server";
import { recordDeletion } from "../app/db/generated-data-cleanup.server";
import {
  claimGenerationJob,
  enqueueCustomerJob,
  enqueueOrderJob,
  enqueueProductJob,
  finishGenerationJob,
  getGenerationJob,
  recoverRunningJobs,
  stopUninstalledShopJobs,
} from "../app/db/generation-jobs.server";
import History, { loader as historyLoader } from "../app/routes/app.history";
import { loader as detailsLoader } from "../app/routes/app.history_.details";
import Orders, { action, loader } from "../app/routes/app.orders";
import { action as searchCustomers } from "../app/routes/app.orders_.customers";
import { loader as shippingLoader } from "../app/routes/app.orders_.shipping";
import { action as searchSourceOrders } from "../app/routes/app.orders_.source";
import { action as searchProducts } from "../app/routes/app.orders_.products";
import {
  getProductRun,
  transitionProduct,
} from "../app/db/generated-products.server";
import { describeRunJob } from "../app/services/run-details.server";
import { restoreAddressList } from "../app/db/schema";
import {
  registerTestCustomer,
  unregisterTestCustomer,
} from "../app/db/test-customers.server";
import { getGenerationHistory } from "../app/services/generation-history.server";
import {
  planOrderCustomers,
  shuffle,
} from "../app/services/order-generation.server";
import { processNextGenerationJob } from "../app/services/generation-worker.server";
import { authenticate, unauthenticated } from "../app/shopify.server";
import { developmentStoreAdmin } from "./development-store";

const sqlite = vi.hoisted(() => ({ close: () => {} }));
vi.mock("../app/shopify.server", () => ({
  authenticate: { admin: vi.fn() },
  unauthenticated: { admin: vi.fn() },
}));
vi.mock("../app/db.server", async () => {
  const { default: SQLite } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  const connection = new SQLite(":memory:");
  const db = drizzle(connection);
  migrate(db, { migrationsFolder: "drizzle" });
  sqlite.close = () => connection.close();
  return { default: db };
});
vi.mock("node:timers/promises", async (original) => ({
  ...(await original<typeof import("node:timers/promises")>()),
  setTimeout: vi.fn(async (ms: number) => vi.setSystemTime(Date.now() + ms)),
}));
afterAll(() => sqlite.close());

const customerId = "gid://shopify/Customer/1";
const variantId = "gid://shopify/ProductVariant/1";
const orderId = "gid://shopify/Order/1";
const response = (data: object) => Response.json({ data });
const devStore = () =>
  response({ shop: { plan: { partnerDevelopment: true } } });
const input = (variant: string | null = variantId) =>
  response({
    currentAppInstallation: {
      accessScopes: [{ handle: "write_orders" }, { handle: "read_products" }],
    },
    productVariants: { nodes: variant ? [{ id: variant }] : [] },
    orders: { pageInfo: { hasNextPage: false } },
  });
const availableCustomer = () => response({ nodes: [{ id: customerId }] });
const created = () =>
  response({ orderCreate: { order: { id: orderId }, userErrors: [] } });
const productId = "gid://shopify/Product/1";
const variantNode = (
  id = variantId,
  overrides: {
    price?: string;
    product?: string;
    requiresShipping?: boolean;
  } = {},
) => ({
  id,
  title: "Default Title",
  sku: null,
  price: overrides.price ?? "1000.00",
  inventoryItem: {
    tracked: false,
    requiresShipping: overrides.requiresShipping ?? false,
  },
  product: {
    id: overrides.product ?? productId,
    title: "テスト商品",
    isGiftCard: false,
    hasOnlyDefaultVariant: true,
  },
});
const variantsRead = (nodes: (object | null)[] = [variantNode()]) =>
  response({ shop: { currencyCode: "JPY" }, nodes });
/** Line items as the confirmation dialog sends them. */
const chosenLines = (
  lines: object[] = [
    {
      variantId,
      quantity: 1,
      unitPrice: "1000.00",
      currencyCode: "JPY",
      testProduct: false,
      requiresShipping: false,
    },
  ],
) => JSON.stringify(lines);
const search = (nodes: object[] = []) =>
  response({ orders: { nodes, pageInfo: { hasNextPage: false } } });

function setup(name: string) {
  const shop = `${name}.myshopify.com`;
  const graphql = vi.fn<AdminApiContext["graphql"]>();
  // Chosen variants are read again before submitting and before each order.
  // Those reads are answered separately, so the other calls keep their order.
  const variants = vi.fn<AdminApiContext["graphql"]>(async () =>
    variantsRead(),
  );
  const admin = {
    graphql: ((operation, options) =>
      String(operation).includes("query OrderVariants(")
        ? variants(operation, options)
        : graphql(operation, options)) as AdminApiContext["graphql"],
  } as AdminApiContext;
  const context = { admin, session: { shop, isOnline: false } };
  return {
    shop,
    graphql,
    variants,
    queue(count = 1) {
      const runId = randomUUID();
      enqueueOrderJob(shop, runId, { mode: "generate", count });
      return runId;
    },
    seedCustomer() {
      const [customer] = reserveCustomerRun(shop, randomUUID(), 1);
      transitionCustomer(customer, "completed", customerId);
    },
    async runWorker() {
      vi.mocked(unauthenticated.admin).mockResolvedValueOnce(
        context as Awaited<ReturnType<typeof unauthenticated.admin>>,
      );
      expect(await processNextGenerationJob()).toBe(true);
    },
    authenticate() {
      vi.mocked(authenticate.admin).mockResolvedValueOnce(
        context as Awaited<ReturnType<typeof authenticate.admin>>,
      );
    },
    /** Signs in for a read, whose store check passes. */
    authenticateRead() {
      vi.mocked(authenticate.admin).mockResolvedValueOnce({
        ...context,
        admin: developmentStoreAdmin(admin),
      } as Awaited<ReturnType<typeof authenticate.admin>>);
    },
  };
}

test("validates counts and scopes submissions and results to the authenticated shop", async () => {
  const store = setup("orders-route");
  const runId = randomUUID();
  const url = new URL(
    `https://test.example/app/orders?shop=other.myshopify.com&runId=${runId}`,
  );
  const submit = (count: string) => {
    store.authenticate();
    store.graphql.mockResolvedValueOnce(devStore());
    const request = new Request(url, {
      method: "POST",
      body: new URLSearchParams({
        intent: "generate",
        count,
        runId,
        lineItems: chosenLines(),
      }),
    });
    return action({ request, url } as ActionFunctionArgs);
  };
  expect((await submit("6")).status).toBe(400);
  expect(getOrderRun(store.shop, runId)).toEqual([]);
  expect((await submit("1")).status).toBe(303);
  expect((await submit("5")).status).toBe(303);
  expect(getOrderRun(store.shop, runId)).toHaveLength(1);

  store.seedCustomer();
  store.graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(input())
    .mockResolvedValueOnce(availableCustomer())
    .mockResolvedValueOnce(created());
  await store.runWorker();
  expect(getOrderRun(store.shop, runId)[0].orderId).toBe(orderId);
  expect(store.graphql).toHaveBeenLastCalledWith(
    expect.stringContaining("GenerateTestOrder"),
    {
      tries: 1,
      signal: expect.any(AbortSignal),
      variables: {
        order: {
          customer: { toAssociate: { id: customerId } },
          lineItems: [{ variantId, quantity: 1, requiresShipping: false }],
          tags: ["testdata-jp", `tdjp-${runId.replaceAll("-", "")}-1`],
          test: true,
          financialStatus: "PENDING",
        },
        options: {
          inventoryBehaviour: "BYPASS",
          sendReceipt: false,
          sendFulfillmentReceipt: false,
        },
      },
    },
  );
  setup("other").authenticateRead();
  const args = { request: new Request(url) } as LoaderFunctionArgs;
  expect((await loader(args)).data.result).toBeNull();
  store.authenticateRead();
  expect((await loader(args)).data.result?.completed).toBe(1);

  const handler = createStaticHandler([
    { path: "/app/orders", Component: Orders, loader },
  ]);
  async function renderOrders(search: string) {
    store.authenticateRead();
    const context = await handler.query(
      new Request(`https://test.example/app/orders${search}`),
    );
    if (context instanceof Response)
      throw new Error("Expected the orders route to render");
    return renderToStaticMarkup(
      createElement(StaticRouterProvider, {
        router: createStaticRouter(handler.dataRoutes, context),
        context,
        hydrate: false,
      }),
    );
  }
  const resultMarkup = await renderOrders(`?host=shopify-test&runId=${runId}`);
  expect(resultMarkup).toContain("作成済み");
  // An accepted run shows its result instead of the form.
  expect(resultMarkup).toContain("注文の生成が完了しました");
  expect(resultMarkup).not.toContain("内容を確認");
  const formMarkup = await renderOrders("?host=shopify-test");
  expect(formMarkup).toMatch(/<s-button [^>]*command="--show"[^>]*>内容を確認/);
  expect(formMarkup).not.toContain("実行結果");
});

test("searches only available generated customers of the signed-in store", async () => {
  const store = setup("customer-search");
  const runId = randomUUID();
  const ids = [1, 2, 3].map((n) => `gid://shopify/Customer/${100 + n}`);
  reserveCustomerRun(store.shop, runId, 3).forEach((row, index) => {
    const saved = transitionCustomer(row, "completed", ids[index]);
    if (index === 2) {
      const target = { position: saved.position, id: ids[index] };
      recordDeletion(store.shop, saved.runId, "customers", target, "deleted");
    }
  });
  const node = (id: string, firstName: string, email: string) => ({
    id,
    firstName,
    lastName: "山田",
    displayName: `${firstName} 山田`,
    defaultEmailAddress: { emailAddress: email },
  });
  const search = async (term: string, target = store) => {
    target.authenticateRead();
    const request = new Request("https://test.example/app/orders/customers", {
      method: "POST",
      body: new URLSearchParams({ term, filter: "target" }),
    });
    return (await searchCustomers({ request } as ActionFunctionArgs)).data;
  };
  const respond = () =>
    store.graphql.mockResolvedValueOnce(
      response({
        nodes: [
          node(ids[0], "太郎", "taro@example.com"),
          node(ids[1], "花子", "hanako@example.com"),
        ],
      }),
    );

  respond();
  expect((await search("山田太郎")).customers).toEqual([
    {
      id: ids[0],
      name: "山田 太郎",
      email: "taro@example.com",
      kind: "generated",
      selectable: true,
    },
  ]);
  expect(store.graphql.mock.calls[0][1]?.variables?.ids).toEqual(
    ids.slice(0, 2),
  );
  respond();
  expect((await search("HANAKO@")).customers).toMatchObject([{ id: ids[1] }]);
  const other = setup("other-customer-search");
  expect((await search("", other)).customers).toEqual([]);
  expect(other.graphql).not.toHaveBeenCalled();
  store.graphql.mockRejectedValueOnce(new Error("network"));
  expect((await search("")).message).toContain("検索できませんでした");
});

test("uses the chosen customer and never substitutes another", async () => {
  const store = setup("chosen-customer");
  const [first, second] = reserveCustomerRun(store.shop, randomUUID(), 2);
  const chosen = "gid://shopify/Customer/202";
  transitionCustomer(first, "completed", "gid://shopify/Customer/201");
  transitionCustomer(second, "completed", chosen);

  const runId = randomUUID();
  const submit = (id: string, customer: string) => {
    store.authenticate();
    store.graphql.mockResolvedValueOnce(devStore());
    const url = new URL("https://test.example/app/orders");
    const request = new Request(url, {
      method: "POST",
      body: new URLSearchParams({
        intent: "generate",
        count: "1",
        runId: id,
        customerId: customer,
        lineItems: chosenLines(),
      }),
    });
    return action({ request, url } as ActionFunctionArgs);
  };
  expect((await submit(runId, "gid://shopify/Customer/999")).status).toBe(400);
  expect(getOrderRun(store.shop, runId)).toEqual([]);
  expect((await submit(runId, chosen)).status).toBe(303);
  store.graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(input())
    .mockResolvedValueOnce(response({ nodes: [{ id: chosen }] }))
    .mockResolvedValueOnce(created());
  await store.runWorker();
  expect(store.graphql.mock.lastCall?.[1]?.variables?.order.customer).toEqual({
    toAssociate: { id: chosen },
  });

  const missingRun = randomUUID();
  await submit(missingRun, chosen);
  store.graphql.mockClear();
  store.graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(input())
    .mockResolvedValueOnce(response({ nodes: [null] }));
  await store.runWorker();
  expect(getGenerationJob(store.shop, missingRun)).toMatchObject({
    status: "failed",
    error: "selected_customer",
    customerId: chosen,
  });
  expect(store.graphql).toHaveBeenCalledTimes(3);
  expect(store.graphql.mock.lastCall?.[1]?.variables?.ids).toEqual([chosen]);
});

test.each([
  { variant: null, error: "missing_variant" },
  { variant: variantId, error: "missing_customer" },
])(
  "stops before writing when prerequisites are missing ($error)",
  async ({ variant, error }) => {
    const store = setup(error.replace("_", "-"));
    const runId = store.queue();
    store.graphql
      .mockResolvedValueOnce(devStore())
      .mockResolvedValueOnce(input(variant));
    await store.runWorker();
    expect(getGenerationJob(store.shop, runId)).toMatchObject({
      status: "failed",
      error,
    });
    expect(store.graphql).toHaveBeenCalledTimes(2);
    expect(getOrderRun(store.shop, runId)[0].status).toBe("pending");
  },
);

test("preserves created order IDs on partial failure and spaces attempts across jobs", async () => {
  vi.setSystemTime(new Date("2026-12-04T00:00:00Z"));
  vi.mocked(setTimeout).mockClear();
  try {
    const store = setup("partial-orders");
    const runId = store.queue(2);
    store.seedCustomer();
    store.graphql
      .mockResolvedValueOnce(devStore())
      .mockResolvedValueOnce(input())
      .mockResolvedValueOnce(availableCustomer())
      .mockResolvedValueOnce(created())
      .mockResolvedValueOnce(
        response({
          orderCreate: {
            order: null,
            userErrors: [
              {
                code: "INVALID",
                field: ["lineItems", "0", "variantId"],
                message: "Raw Shopify error associated with a customer",
              },
            ],
          },
        }),
      );
    await store.runWorker();
    expect(getGenerationJob(store.shop, runId)?.status).toBe("partial_failed");
    expect(getOrderRun(store.shop, runId)).toMatchObject([
      { status: "completed", orderId },
      {
        status: "create_failed",
        orderId: null,
        rejection: { code: "INVALID", field: "lineItems.0.variantId" },
      },
    ]);
    const orderTags = store.graphql.mock.calls
      .filter(([operation]) => String(operation).includes("GenerateTestOrder"))
      .map(([, options]) => options?.variables?.order.tags[1]);
    expect(orderTags).toEqual([
      `tdjp-${runId.replaceAll("-", "")}-1`,
      `tdjp-${runId.replaceAll("-", "")}-2`,
    ]);
    expect(orderTags.every((tag) => tag.length <= 55)).toBe(true);
    const args = {
      request: new Request(`https://test.example/app/orders?runId=${runId}`),
    } as LoaderFunctionArgs;
    store.authenticateRead();
    const display = await loader(args);
    expect(new Headers(display.init?.headers).get("Cache-Control")).toBe(
      "private, no-store",
    );
    expect(display.data.recentErrors).toEqual({
      2: ["Raw Shopify error associated with a customer"],
    });
    setup("another-order-store").authenticateRead();
    expect((await loader(args)).data.recentErrors).toEqual({});

    store.queue();
    store.graphql
      .mockResolvedValueOnce(devStore())
      .mockResolvedValueOnce(input())
      .mockResolvedValueOnce(availableCustomer())
      .mockResolvedValueOnce(
        response({
          orderCreate: {
            order: { id: "gid://shopify/Order/2" },
            userErrors: [],
          },
        }),
      );
    await store.runWorker();
    expect(vi.mocked(setTimeout).mock.calls).toEqual([[15_000], [15_000]]);
  } finally {
    vi.useRealTimers();
  }
});

test.each(["current", "previous"])(
  "reconciles one exact test order with the %s tag format",
  async (format) => {
    const store = setup(`recover-orders-${format}`);
    const runId = store.queue();
    expect(claimGenerationJob()?.runId).toBe(runId);
    transitionOrder(getOrderRun(store.shop, runId)[0], "creating");
    recoverRunningJobs();
    const currentTag = `tdjp-${runId.replaceAll("-", "")}-1`;
    const previousTag = `testdata-jp-order-${runId}-1`;
    const tags = [
      "testdata-jp",
      format === "current" ? currentTag : previousTag,
    ];
    store.graphql
      .mockResolvedValueOnce(devStore())
      .mockResolvedValueOnce(search([{ test: false, tags, id: orderId }]));
    await store.runWorker();
    expect(getOrderRun(store.shop, runId)[0].status).toBe("creating");
    expect(store.graphql).toHaveBeenLastCalledWith(
      expect.stringContaining("ReconcileTestOrder"),
      expect.objectContaining({
        variables: { query: `tag:"${currentTag}" OR tag:"${previousTag}"` },
      }),
    );

    enqueueOrderJob(store.shop, runId, { mode: "reconcile" });
    store.graphql
      .mockResolvedValueOnce(devStore())
      .mockResolvedValueOnce(search([{ test: true, tags, id: orderId }]));
    await store.runWorker();
    expect(getGenerationJob(store.shop, runId)?.status).toBe("completed");
    expect(getOrderRun(store.shop, runId)[0].orderId).toBe(orderId);
    expect(
      store.graphql.mock.calls.map(([query]) => String(query)),
    ).not.toEqual(
      expect.arrayContaining([expect.stringContaining("GenerateTestOrder")]),
    );
  },
);

test("history shows consistent customer and order counts only for the signed-in store", async () => {
  const store = setup("history");
  const other = setup("other-history");
  const empty = setup("empty-history");
  const legacyRun = randomUUID();
  const [legacy] = reserveCustomerRun(store.shop, legacyRun, 1);
  transitionCustomer(legacy, "completed", customerId);

  const customerRun = randomUUID();
  enqueueCustomerJob(store.shop, customerRun, { mode: "generate", count: 3 });
  const customerJob = claimGenerationJob()!;
  expect(customerJob.runId).toBe(customerRun);
  const orderRun = store.queue(2);
  const request = new Request(
    `https://test.example/app/history?shop=${other.shop}`,
  );
  const args = { request } as LoaderFunctionArgs;
  store.authenticateRead();
  expect((await historyLoader(args)).data.runs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        runId: legacyRun,
        status: "completed",
        total: 1,
        completed: 1,
      }),
      expect.objectContaining({
        runId: customerRun,
        status: "running",
        total: 3,
        pending: 3,
      }),
      expect.objectContaining({
        runId: orderRun,
        status: "pending",
        total: 2,
        pending: 2,
      }),
    ]),
  );

  finishGenerationJob(customerJob, "failed", "session");
  const orderJob = claimGenerationJob()!;
  expect(orderJob.runId).toBe(orderRun);
  const foreignRun = other.queue();
  const [createdOrder, rejectedOrder] = getOrderRun(store.shop, orderRun);
  transitionOrder(createdOrder, "completed", orderId);
  transitionOrder(rejectedOrder, "create_failed", null, {
    code: "PRIVATE_UPSTREAM_ERROR",
    field: null,
  });
  finishGenerationJob(orderJob, "partial_failed");

  store.authenticateRead();
  const result = await historyLoader(args);
  expect(result.data).toMatchObject({ page: 1, pageCount: 1 });
  expect(result.data.runs).toHaveLength(3);
  expect(result.data.runs.map(({ runId }) => runId)).not.toContain(foreignRun);
  expect(
    result.data.runs.find(({ runId }) => runId === customerRun),
  ).toMatchObject({
    status: "failed",
    error: "session",
    total: 3,
    completed: 0,
    pending: 3,
  });
  expect(
    result.data.runs.find(({ runId }) => runId === orderRun),
  ).toMatchObject({
    status: "partial_failed",
    total: 2,
    completed: 1,
    failed: 1,
    pending: 0,
  });
  expect(JSON.stringify(result.data.runs)).not.toMatch(
    /gid:\/\/shopify|PRIVATE_UPSTREAM_ERROR/,
  );
  expect(new Headers(result.init?.headers).get("Cache-Control")).toBe(
    "private, no-store",
  );

  const handler = createStaticHandler([
    { path: "/app/history", Component: History, loader: historyLoader },
  ]);
  async function renderHistory(target: ReturnType<typeof setup>) {
    target.authenticateRead();
    const context = await handler.query(request);
    if (context instanceof Response)
      throw new Error("Expected the history route to render");
    return renderToStaticMarkup(
      createElement(StaticRouterProvider, {
        router: createStaticRouter(handler.dataRoutes, context),
        context,
        hydrate: false,
      }),
    );
  }
  const populated = await renderHistory(store);
  expect(populated).toContain("一部失敗");
  // The list keeps one row per run; the reason is in the detail dialog.
  expect(populated).toContain("停止");
  expect(populated).not.toContain("Shopifyの認証を確認できませんでした。");
  expect(populated).not.toContain("表示できませんでした");

  const details = async (runId: string, kind: string) => {
    store.authenticateRead();
    const url = new URL(`https://test.example/app/history/details`);
    url.search = new URLSearchParams({ runId, kind, labels: "1" }).toString();
    return detailsLoader({ request: new Request(url) } as LoaderFunctionArgs);
  };
  const customerDetails = await details(customerRun, "customers");
  expect(customerDetails.data.details).toMatchObject({
    runId: customerRun,
    status: "failed",
    error: "session",
    deletable: null,
  });
  expect((await details(orderRun, "orders")).data.details?.items).toMatchObject(
    [
      { position: 1, status: "completed", id: orderId },
      { position: 2, status: "create_failed", id: null },
    ],
  );
  // Another store's run, or a run of another kind, is not found.
  expect((await details(foreignRun, "orders")).init?.status).toBe(404);
  expect((await details(orderRun, "customers")).init?.status).toBe(404);
  const nothing = await renderHistory(empty);
  expect(nothing).toContain("生成履歴はありません");
  // The dialog outlives the last run, to show the result of deleting it.
  expect(nothing).toContain('id="history-detail"');
});

test("history shows one page and looks up names only in a run's details", async () => {
  const store = setup("history-pages");
  const other = setup("other-history-pages");
  const customerIds: string[] = [];
  for (let index = 0; index < 21; index++) {
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 1, 0, index)));
    const [customer] = reserveCustomerRun(store.shop, randomUUID(), 1);
    customerIds.push(`gid://shopify/Customer/${100 + index}`);
    transitionCustomer(customer, "completed", customerIds[index]);
  }
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 2)));
  const activeRun = store.queue();
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 3)));
  other.queue();
  vi.useRealTimers();
  const activeJob = claimGenerationJob()!;
  expect(activeJob.runId).toBe(activeRun);

  store.graphql.mockImplementation(async () =>
    Response.json({ data: { nodes: [] } }),
  );
  const load = async (page?: string) => {
    store.authenticateRead();
    const url = new URL(`https://test.example/app/history?shop=${other.shop}`);
    if (page !== undefined) url.searchParams.set("page", page);
    const args = { request: new Request(url) } as LoaderFunctionArgs;
    return (await historyLoader(args)).data;
  };

  try {
    // The list reads only the app's records, also while it polls.
    const first = await load();
    expect(first).toMatchObject({ page: 1, pageCount: 2 });
    expect(first.runs).toHaveLength(20);
    expect(first.runs[0]).toMatchObject({
      runId: activeRun,
      status: "running",
    });
    const second = await load("2");
    expect(second).toMatchObject({ page: 2, pageCount: 2 });
    expect(second.runs.map(({ status }) => status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(store.graphql).not.toHaveBeenCalled();

    const details = async (runId: string, kind: string, labels: string) => {
      store.authenticateRead();
      const url = new URL("https://test.example/app/history/details");
      url.search = new URLSearchParams({ runId, kind, labels }).toString();
      const args = { request: new Request(url) } as LoaderFunctionArgs;
      return (await detailsLoader(args)).data.details;
    };
    // Status polls and active runs send no lookup.
    const settled = await details(second.runs[0].runId, "customers", "0");
    expect(settled).toMatchObject({
      items: [{ id: customerIds[1], label: null }],
    });
    // The confirmation lists the targets it covers.
    expect(settled?.deletable).toMatchObject({ count: 1, positions: [1] });
    expect(await details(activeRun, "orders", "1")).toMatchObject({
      status: "running",
    });
    expect(store.graphql).not.toHaveBeenCalled();
    // Opening a settled run looks up only its own resources.
    await details(second.runs[0].runId, "customers", "1");
    expect(store.graphql).toHaveBeenCalledTimes(1);
    expect(store.graphql.mock.calls[0][1]?.variables).toEqual({
      ids: [customerIds[1]],
    });

    expect(await load("99")).toMatchObject({ page: 2, pageCount: 2 });
    for (const invalid of ["0", "-1", "1.5", "abc", ""])
      expect(await load(invalid)).toMatchObject({ page: 1, pageCount: 2 });
  } finally {
    // Leave no queued job for the tests that claim the next one.
    finishGenerationJob(activeJob, "failed", "processing");
    finishGenerationJob(claimGenerationJob()!, "failed", "processing");
  }
});

test("sends no further order once the job is stopped by an uninstall", async () => {
  vi.setSystemTime(new Date("2026-12-05T00:00:00Z"));
  try {
    const store = setup("uninstalled-orders");
    const runId = store.queue(2);
    store.seedCustomer();
    store.graphql
      .mockResolvedValueOnce(devStore())
      .mockResolvedValueOnce(input())
      .mockResolvedValueOnce(availableCustomer())
      .mockImplementationOnce(async () => {
        // The webhook arrives while the first order is being created.
        stopUninstalledShopJobs(store.shop, new Date());
        return created();
      });
    await store.runWorker();

    expect(store.graphql).toHaveBeenCalledTimes(4);
    expect(getGenerationJob(store.shop, runId)).toMatchObject({
      status: "failed",
      error: "uninstalled",
    });
    // The order already sent keeps its recorded ID.
    expect(getOrderRun(store.shop, runId)).toMatchObject([
      { status: "completed", orderId },
      { status: "pending", orderId: null },
    ]);
  } finally {
    vi.useRealTimers();
  }
});

const sourceOrderId = "gid://shopify/Order/900";
const sourceAttributes = [
  { key: "配送希望日", value: "2026-12-24" },
  { key: "のし", value: null },
];
const copiedAttributes = [
  { key: "配送希望日", value: "2026-12-24" },
  { key: "のし", value: "" },
];
const copiedMetafields = [
  {
    namespace: "custom",
    key: "gift_message",
    type: "multi_line_text_field",
    value: "お誕生日\nおめでとう",
  },
  {
    namespace: "custom",
    key: "item",
    type: "product_reference",
    value: "gid://shopify/Product/5",
  },
];
const sourceOrder = (name = "#1001", requiresShipping = [false, false]) => ({
  id: sourceOrderId,
  name,
  test: false,
  note: "ギフト包装をお願いします",
  tags: ["VIP", "testdata-jp", "tdjp-0123-1", "TestData-JP-order-x-1"],
  customAttributes: sourceAttributes,
  lineItems: {
    nodes: [
      {
        quantity: 2,
        isGiftCard: false,
        requiresShipping: requiresShipping[0],
        variant: {
          id: "gid://shopify/ProductVariant/11",
          displayName: "Tシャツ - M",
          price: "1500.00",
        },
      },
      {
        quantity: 1,
        isGiftCard: false,
        requiresShipping: requiresShipping[1],
        variant: {
          id: "gid://shopify/ProductVariant/12",
          displayName: "靴下",
          price: "300.00",
        },
      },
      { quantity: 1, isGiftCard: true, requiresShipping: false, variant: null },
      { quantity: 3, isGiftCard: false, requiresShipping: true, variant: null },
    ],
    pageInfo: { hasNextPage: false },
  },
  customer: { id: "gid://shopify/Customer/77" },
  metafields: {
    nodes: [
      copiedMetafields[0],
      {
        namespace: "app--453004099585",
        key: "sync",
        type: "single_line_text_field",
        value: "1",
      },
      {
        namespace: "custom",
        key: "buyer",
        type: "customer_reference",
        value: "gid://shopify/Customer/1",
      },
      copiedMetafields[1],
    ],
    pageInfo: { hasNextPage: false },
  },
});
const shopCurrency = { currencyCode: "JPY" };

test("finds a source order by exact number in the signed-in store only", async () => {
  const store = setup("source-search");
  const find = async (orderNumber: string) => {
    store.authenticateRead();
    const request = new Request("https://test.example/app/orders/source", {
      method: "POST",
      body: new URLSearchParams({ orderNumber }),
    });
    const result = await searchSourceOrders({ request } as ActionFunctionArgs);
    return { status: result.init?.status ?? 200, ...result.data };
  };

  expect(await find('1001" OR tag:x')).toMatchObject({ status: 400 });
  expect(store.graphql).not.toHaveBeenCalled();

  store.graphql.mockResolvedValueOnce(
    response({
      shop: shopCurrency,
      orders: { nodes: [sourceOrder("#10010"), sourceOrder()] },
    }),
  );
  const found = await find("1001");
  const [operation, options] = store.graphql.mock.lastCall!;
  expect(options?.variables).toEqual({
    query: 'name:"#1001" OR name:"1001"',
  });
  // Nothing about the original buyer, delivery or payment is requested.
  // Only whether each line item needs shipping is read.
  expect(String(operation).replaceAll("requiresShipping", "")).not.toMatch(
    /customer|address|discount|shipping|transaction|email|phone/i,
  );
  expect(found.order).toEqual({
    id: sourceOrderId,
    name: "#1001",
    test: false,
    currencyCode: "JPY",
    attributes: copiedAttributes,
    note: "ギフト包装をお願いします",
    // The app's own tags are never offered for copying.
    tags: ["VIP"],
    excludedTags: ["testdata-jp", "tdjp-0123-1", "TestData-JP-order-x-1"],
    // Other apps' metafields and references to buyers are never offered.
    metafields: copiedMetafields,
    excludedMetafields: [
      { namespace: "app--453004099585", key: "sync", reason: "other_app" },
      { namespace: "custom", key: "buyer", reason: "reference" },
    ],
    tooManyMetafields: false,
    items: [
      {
        variantId: "gid://shopify/ProductVariant/11",
        quantity: 2,
        label: "Tシャツ - M",
        unitPrice: "1500.00",
        requiresShipping: false,
      },
      {
        variantId: "gid://shopify/ProductVariant/12",
        quantity: 1,
        label: "靴下",
        unitPrice: "300.00",
        requiresShipping: false,
      },
    ],
    excluded: { giftCards: 1, missingVariants: 1 },
    tooMany: false,
    subtotal: "3300",
  });

  store.graphql.mockResolvedValueOnce(
    response({ shop: shopCurrency, orders: { nodes: [] } }),
  );
  expect(await find("#2000")).toMatchObject({ status: 404, order: null });
  expect(store.graphql.mock.lastCall?.[1]?.variables).toEqual({
    query: 'name:"#2000"',
  });

  store.graphql.mockRejectedValueOnce(new Error("network"));
  expect(await find("#1001")).toMatchObject({ status: 503, order: null });
});

test("copies the source line items read again on the server", async () => {
  const store = setup("duplicate-orders");
  const runId = randomUUID();
  const submit = (
    id: string,
    extra: Record<string, string>,
    ...responses: Response[]
  ) => {
    store.authenticate();
    store.graphql.mockResolvedValueOnce(devStore());
    for (const result of responses) store.graphql.mockResolvedValueOnce(result);
    const url = new URL("https://test.example/app/orders");
    const request = new Request(url, {
      method: "POST",
      body: new URLSearchParams({
        intent: "generate",
        count: "2",
        runId: id,
        ...extra,
      }),
    });
    return action({ request, url } as ActionFunctionArgs);
  };

  const invalidRun = randomUUID();
  expect((await submit(invalidRun, { sourceOrderId: "1001" })).status).toBe(
    400,
  );
  expect(getGenerationJob(store.shop, invalidRun)).toBeUndefined();

  // Every line item is gone: nothing could be copied.
  const emptyRun = randomUUID();
  const empty = await submit(
    emptyRun,
    { sourceOrderId },
    response({
      shop: shopCurrency,
      order: {
        ...sourceOrder(),
        lineItems: {
          nodes: [
            {
              quantity: 1,
              isGiftCard: false,
              requiresShipping: true,
              variant: null,
            },
          ],
          pageInfo: { hasNextPage: false },
        },
      },
    }),
  );
  expect(empty.status).toBe(400);
  expect(getGenerationJob(store.shop, emptyRun)).toBeUndefined();

  // Duplicate keys, also those copied from a source order, are refused.
  for (const extra of <Record<string, string>[]>[
    {
      customAttributes: JSON.stringify([
        { key: "のし", value: "" },
        { key: " のし", value: "x" },
      ]),
    },
    { customAttributes: JSON.stringify([{ key: " ", value: "x" }]) },
    { customAttributes: "{" },
    { note: "あ".repeat(5001) },
    // Tags and metafields are copied only from a source order.
    { inheritTags: "true", tags: JSON.stringify(["VIP"]) },
    {
      inheritMetafields: "true",
      metafields: JSON.stringify(copiedMetafields),
    },
    { metafields: "{" },
  ]) {
    const rejectedRun = randomUUID();
    expect((await submit(rejectedRun, extra)).status).toBe(400);
    expect(getGenerationJob(store.shop, rejectedRun)).toBeUndefined();
  }
  // The tags must be those shown when the user confirmed.
  const changedRun = randomUUID();
  expect(
    (
      await submit(
        changedRun,
        {
          sourceOrderId,
          inheritTags: "true",
          tags: JSON.stringify(["旧タグ"]),
        },
        response({ shop: shopCurrency, order: sourceOrder() }),
      )
    ).status,
  ).toBe(409);
  expect(getGenerationJob(store.shop, changedRun)).toBeUndefined();
  // Metafields must be those the source offers, and values of types that
  // cannot be edited must be as read.
  for (const [status, metafields] of <[number, unknown[]][]>[
    [
      409,
      [
        copiedMetafields[0],
        { ...copiedMetafields[1], value: "gid://shopify/Product/6" },
      ],
    ],
    // Other apps' metafields and references to buyers are never copied.
    [
      409,
      [
        {
          namespace: "custom",
          key: "buyer",
          type: "customer_reference",
          value: "gid://shopify/Customer/1",
        },
      ],
    ],
    [409, [{ ...copiedMetafields[0], type: "single_line_text_field" }]],
    // Entered values are checked again.
    [400, [{ ...copiedMetafields[0], value: " " }]],
    [400, [copiedMetafields[0], copiedMetafields[0]]],
  ]) {
    const changedMetafieldsRun = randomUUID();
    expect(
      (
        await submit(
          changedMetafieldsRun,
          {
            sourceOrderId,
            inheritMetafields: "true",
            metafields: JSON.stringify(metafields),
          },
          response({ shop: shopCurrency, order: sourceOrder() }),
        )
      ).status,
    ).toBe(status);
    expect(getGenerationJob(store.shop, changedMetafieldsRun)).toBeUndefined();
  }

  // An edited value is set; a metafield left out is not.
  const editedMetafields = [{ ...copiedMetafields[0], value: "編集した\n値" }];
  const editedAttributes = [
    { key: "配送希望日", value: "2026-12-25" },
    { key: "のし", value: "" },
    { key: "ラッピング", value: "あり" },
  ];
  const accepted = await submit(
    runId,
    {
      sourceOrderId,
      // Line items from the client are never used.
      lineItems: JSON.stringify([{ variantId: "x", quantity: 99 }]),
      customAttributes: JSON.stringify([
        { key: " 配送希望日 ", value: "2026-12-25" },
        ...editedAttributes.slice(1),
      ]),
      note: "編集したメモ",
      inheritTags: "true",
      tags: JSON.stringify(["VIP"]),
      inheritMetafields: "true",
      metafields: JSON.stringify(editedMetafields),
    },
    response({ shop: shopCurrency, order: sourceOrder() }),
  );
  expect(accepted.status).toBe(303);
  expect(store.graphql.mock.lastCall?.[1]?.variables).toEqual({
    id: sourceOrderId,
  });
  const copied = [
    {
      variantId: "gid://shopify/ProductVariant/11",
      quantity: 2,
      requiresShipping: false,
    },
    {
      variantId: "gid://shopify/ProductVariant/12",
      quantity: 1,
      requiresShipping: false,
    },
  ];
  expect(getGenerationJob(store.shop, runId)).toMatchObject({
    sourceOrderId,
    sourceCustomerId: "gid://shopify/Customer/77",
    lineItems: copied,
    customAttributes: editedAttributes,
    note: "編集したメモ",
    tags: ["VIP"],
    metafields: editedMetafields,
    shippingAddress: null,
    shippingLine: null,
  });
  // A copied line that needs shipping needs an address, which may be set.
  const unshippedRun = randomUUID();
  expect(
    (
      await submit(
        unshippedRun,
        { sourceOrderId },
        response({
          shop: shopCurrency,
          order: sourceOrder("#1001", [true, false]),
        }),
      )
    ).status,
  ).toBe(400);
  expect(getGenerationJob(store.shop, unshippedRun)).toBeUndefined();
  const shippedRun = randomUUID();
  expect(
    (
      await submit(
        shippedRun,
        { sourceOrderId, shippingAddress: "customer" },
        response({
          shop: shopCurrency,
          order: sourceOrder("#1001", [true, false]),
        }),
      )
    ).status,
  ).toBe(303);
  // Each line keeps the source's setting, not the variant's current one.
  expect(getGenerationJob(store.shop, shippedRun)).toMatchObject({
    lineItems: [
      { ...copied[0], requiresShipping: true },
      { ...copied[1], requiresShipping: false },
    ],
    shippingAddress: "customer",
    shippingLine: null,
  });
  expect(store.variants).not.toHaveBeenCalled();
  expect(
    describeRunJob(getGenerationJob(store.shop, shippedRun)),
  ).toMatchObject({ lineItemSource: "duplicate", shippingAddress: "customer" });
  // A shipping method is never set when copying an order.
  const shippingRun = randomUUID();
  expect(
    (
      await submit(shippingRun, {
        sourceOrderId,
        shippingAddress: "generated",
        shippingMethodId: "gid://shopify/DeliveryMethodDefinition/7",
      })
    ).status,
  ).toBe(400);
  expect(getGenerationJob(store.shop, shippingRun)).toBeUndefined();

  // Earlier tests may leave jobs of other stores queued ahead of this one.
  for (let job; (job = claimGenerationJob([store.shop]));)
    finishGenerationJob(job, "failed");
  store.seedCustomer();
  store.graphql.mockClear();
  store.graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(input())
    .mockResolvedValueOnce(availableCustomer())
    .mockResolvedValueOnce(created())
    .mockResolvedValueOnce(
      response({
        orderCreate: { order: { id: "gid://shopify/Order/2" }, userErrors: [] },
      }),
    );
  await store.runWorker();
  expect(getGenerationJob(store.shop, runId)?.status).toBe("completed");
  const orders = store.graphql.mock.calls
    .filter(([operation]) => String(operation).includes("GenerateTestOrder"))
    .map(([, options]) => options?.variables?.order);
  expect(orders).toHaveLength(2);
  for (const order of orders) {
    expect(order).toEqual({
      customer: { toAssociate: { id: customerId } },
      lineItems: copied,
      tags: ["testdata-jp", expect.stringMatching(/^tdjp-/), "VIP"],
      test: true,
      financialStatus: "PENDING",
      customAttributes: editedAttributes,
      note: "編集したメモ",
      metafields: editedMetafields,
    });
  }

  const history = getGenerationHistory(store.shop);
  expect(history.find((run) => run.runId === runId)).toMatchObject({
    duplicated: true,
    completed: 2,
  });
  const plainRun = store.queue();
  expect(
    getGenerationHistory(store.shop).find((run) => run.runId === plainRun),
  ).toMatchObject({ duplicated: false });

  // With nothing chosen to copy, only the line items come from the source.
  const bareRun = randomUUID();
  expect(
    (
      await submit(
        bareRun,
        {
          sourceOrderId,
          customAttributes: "[]",
          note: " ",
          tags: "[]",
          metafields: "[]",
        },
        response({ shop: shopCurrency, order: sourceOrder() }),
      )
    ).status,
  ).toBe(303);
  expect(getGenerationJob(store.shop, bareRun)).toMatchObject({
    lineItems: copied,
    customAttributes: null,
    note: null,
    tags: null,
    metafields: null,
  });
});

test("sets entered additional details and a note without a source order", async () => {
  const store = setup("entered-order-inputs");
  for (let job; (job = claimGenerationJob());)
    finishGenerationJob(job, "failed");
  const runId = randomUUID();
  store.authenticate();
  store.graphql.mockResolvedValueOnce(devStore());
  const url = new URL("https://test.example/app/orders");
  const attributes = [
    { key: "テスト区分", value: "Flow確認" },
    { key: "空欄", value: "" },
  ];
  const request = new Request(url, {
    method: "POST",
    body: new URLSearchParams({
      intent: "generate",
      count: "1",
      runId,
      lineItems: chosenLines(),
      customAttributes: JSON.stringify(attributes),
      note: "1行目\n2行目",
    }),
  });
  expect((await action({ request, url } as ActionFunctionArgs)).status).toBe(
    303,
  );
  expect(getGenerationJob(store.shop, runId)).toMatchObject({
    customAttributes: attributes,
    note: "1行目\n2行目",
    tags: null,
  });

  store.seedCustomer();
  store.graphql.mockClear();
  store.graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(input())
    .mockResolvedValueOnce(availableCustomer())
    .mockResolvedValueOnce(created());
  await store.runWorker();
  expect(getGenerationJob(store.shop, runId)?.status).toBe("completed");
  expect(store.graphql.mock.lastCall?.[1]?.variables?.order).toMatchObject({
    tags: ["testdata-jp", expect.stringMatching(/^tdjp-/)],
    customAttributes: attributes,
    note: "1行目\n2行目",
  });
});

test("sets the processed date in Japan time on every order of the run", async () => {
  const store = setup("processed-orders");
  vi.setSystemTime(new Date("2026-12-09T03:00:00Z"));
  try {
    const submit = (id: string, processedAt: string) => {
      store.authenticate();
      store.graphql.mockResolvedValueOnce(devStore());
      const url = new URL("https://test.example/app/orders");
      const request = new Request(url, {
        method: "POST",
        body: new URLSearchParams({
          intent: "generate",
          count: "2",
          runId: id,
          processedAt,
          lineItems: chosenLines(),
        }),
      });
      return action({ request, url } as ActionFunctionArgs);
    };

    for (const value of [
      "2026-02-30T12:00",
      "2026-09-10T12:00:00Z",
      // One minute after the current time, 12:00 in Japan time.
      "2026-12-09T12:01",
    ]) {
      const rejectedRun = randomUUID();
      expect((await submit(rejectedRun, value)).status, value).toBe(400);
      expect(getGenerationJob(store.shop, rejectedRun)).toBeUndefined();
    }
    const nowRun = randomUUID();
    expect((await submit(nowRun, "2026-12-09T12:00")).status).toBe(303);
    expect(getGenerationJob(store.shop, nowRun)?.processedAt).toEqual(
      new Date(),
    );

    // Leave only the next run queued, including none from earlier tests.
    for (let job; (job = claimGenerationJob());)
      finishGenerationJob(job, "failed");
    const runId = randomUUID();
    expect((await submit(runId, "2026-09-10T12:00")).status).toBe(303);
    expect(getGenerationJob(store.shop, runId)?.processedAt).toEqual(
      new Date("2026-09-10T03:00:00Z"),
    );

    store.seedCustomer();
    store.graphql.mockClear();
    store.graphql
      .mockResolvedValueOnce(devStore())
      .mockResolvedValueOnce(input())
      .mockResolvedValueOnce(availableCustomer())
      .mockResolvedValueOnce(created())
      .mockResolvedValueOnce(
        response({
          orderCreate: {
            order: { id: "gid://shopify/Order/2" },
            userErrors: [],
          },
        }),
      );
    await store.runWorker();
    expect(getGenerationJob(store.shop, runId)?.status).toBe("completed");
    const orders = store.graphql.mock.calls
      .filter(([operation]) => String(operation).includes("GenerateTestOrder"))
      .map(([, options]) => options?.variables?.order);
    expect(orders).toHaveLength(2);
    for (const order of orders)
      expect(order.processedAt).toBe("2026-09-10T03:00:00.000Z");

    const plainRun = store.queue();
    const history = getGenerationHistory(store.shop);
    expect(history.find((run) => run.runId === runId)).toMatchObject({
      processedAt: "2026-09-10T03:00:00.000Z",
      completed: 2,
    });
    expect(history.find((run) => run.runId === plainRun)).toMatchObject({
      processedAt: null,
    });
  } finally {
    vi.useRealTimers();
  }
});

const methodId = (n: number) => `gid://shopify/DeliveryMethodDefinition/${n}`;
const deliveryMethod = (
  n: number,
  name: string,
  price: { amount: string; currencyCode: string } | null,
  active = true,
) => ({ id: methodId(n), name, active, rateProvider: price ? { price } : {} });
const deliveryZone = (countries: object[], methods: object[]) => ({
  zone: { countries: countries.map((code) => ({ code })) },
  methodDefinitions: { nodes: methods },
});
const yen = (amount: string) => ({ amount, currencyCode: "JPY" });
const shippingModel = (marketDrivenShipping: boolean) =>
  response({ shop: { ...shopCurrency, features: { marketDrivenShipping } } });
const shippingSettings = () =>
  response({
    deliveryProfiles: {
      nodes: [
        {
          profileLocationGroups: [
            {
              locationGroupZones: {
                nodes: [
                  deliveryZone(
                    [{ countryCode: "JP", restOfWorld: false }],
                    [
                      deliveryMethod(1, "宅配便", yen("800.00")),
                      deliveryMethod(2, "停止中", yen("500.0"), false),
                      // Carrier-calculated rates have no fixed price.
                      deliveryMethod(3, "運送会社の料金", null),
                      deliveryMethod(4, "海外通貨", {
                        amount: "5.00",
                        currencyCode: "USD",
                      }),
                    ],
                  ),
                  deliveryZone(
                    [{ countryCode: "US", restOfWorld: false }],
                    [deliveryMethod(5, "米国向け", yen("3000"))],
                  ),
                  deliveryZone(
                    [{ countryCode: null, restOfWorld: true }],
                    [
                      deliveryMethod(6, "宅配便", yen("800")),
                      deliveryMethod(7, "クール便", yen("1200")),
                    ],
                  ),
                ],
              },
            },
          ],
        },
      ],
    },
  });

test("lists fixed shipping rates to Japan from the store's delivery settings", async () => {
  const store = setup("shipping-methods");
  const load = async () => {
    store.authenticateRead();
    const request = new Request("https://test.example/app/orders/shipping");
    const result = await shippingLoader({ request } as LoaderFunctionArgs);
    return { status: result.init?.status ?? 200, ...result.data };
  };

  store.graphql
    .mockResolvedValueOnce(shippingModel(false))
    .mockResolvedValueOnce(shippingSettings());
  expect(await load()).toEqual({
    status: 200,
    message: null,
    methods: [
      { id: methodId(1), title: "宅配便", amount: "800", currencyCode: "JPY" },
      {
        id: methodId(7),
        title: "クール便",
        amount: "1200",
        currencyCode: "JPY",
      },
    ],
  });

  const denied = () =>
    Response.json({
      errors: [{ message: "denied", extensions: { code: "ACCESS_DENIED" } }],
    });
  // Without read_shipping, and without read_markets on the other model.
  for (const marketDriven of [false, true]) {
    store.graphql
      .mockResolvedValueOnce(shippingModel(marketDriven))
      .mockResolvedValueOnce(denied());
    expect(await load()).toMatchObject({
      status: 503,
      message: expect.stringContaining("権限"),
      methods: [],
    });
  }

  // An unknown model is an error, and the delivery profiles are not read.
  store.graphql.mockClear();
  store.graphql.mockResolvedValueOnce(response({ shop: shopCurrency }));
  expect(await load()).toMatchObject({ status: 503, methods: [] });
  expect(store.graphql).toHaveBeenCalledTimes(1);
});

type MarketOptions = {
  regions?: string[];
  all?: boolean;
  status?: string;
  parents?: string[];
  // Null is inherited from the parent.
  enabled?: boolean | null;
};
const marketId = (handle: string) => `gid://shopify/Market/${handle}`;
const marketNode = (
  handle: string,
  {
    regions = ["JP"],
    all = false,
    status = "ACTIVE",
    parents = [],
    enabled = null,
  }: MarketOptions,
) => ({
  id: marketId(handle),
  status,
  conditions: {
    regionsCondition: {
      applicationLevel: all ? "ALL" : "SPECIFIED",
      regions: {
        pageInfo: { hasNextPage: false },
        nodes: regions.map((code) =>
          code.includes("-")
            ? { __typename: "MarketRegionSubdivision" }
            : { __typename: "MarketRegionCountry", code },
        ),
      },
    },
  },
  parentMarkets: { nodes: parents.map((id) => ({ id: marketId(id) })) },
  delivery: { shipping: enabled === null ? null : { isEnabled: enabled } },
});
const marketList = (nodes: object[], hasNextPage = false) =>
  response({ markets: { pageInfo: { hasNextPage }, nodes } });
const rateGroupId = (n: number) => `gid://shopify/DeliveryFlatRateGroup/${n}`;
const flatRate = (
  name: string,
  prices: [number, { amount: string; currencyCode: string }][],
  isActive = true,
) => ({
  __typename: "DeliveryFlatRateOptionDefinition",
  name,
  isActive,
  rateGroups: {
    nodes: prices.map(([n, price]) => ({
      id: rateGroupId(n),
      rate: { price },
    })),
  },
});
const marketShipping = () =>
  response({
    market: {
      delivery: {
        shipping: {
          isEnabled: true,
          optionDefinitions: {
            nodes: [
              // One option whose rate depends on the product or the origin.
              flatRate("宅配便", [
                [1, yen("800.0")],
                [2, yen("1500.0")],
                [3, yen("800")],
              ]),
              flatRate("停止中", [[4, yen("500")]], false),
              flatRate("海外通貨", [[5, { amount: "5", currencyCode: "USD" }]]),
              { __typename: "DeliveryWeightBasedOptionDefinition" },
              { __typename: "DeliveryValueBasedOptionDefinition" },
              { __typename: "DeliveryCarrierCalculatedOptionDefinition" },
            ],
          },
        },
      },
    },
  });

test("lists the fixed rates of the market that applies to Japan", async () => {
  const store = setup("market-shipping");
  const load = async (...responses: Response[]) => {
    store.authenticateRead();
    store.graphql.mockClear();
    store.graphql.mockResolvedValueOnce(shippingModel(true));
    for (const result of responses) store.graphql.mockResolvedValueOnce(result);
    const request = new Request("https://test.example/app/orders/shipping");
    const result = await shippingLoader({ request } as LoaderFunctionArgs);
    return { status: result.init?.status ?? 200, ...result.data };
  };

  const listed = await load(
    marketList([marketNode("jp", { enabled: true })]),
    marketShipping(),
  );
  expect(listed).toEqual({
    status: 200,
    message: null,
    methods: [
      {
        id: rateGroupId(1),
        title: "宅配便",
        amount: "800",
        currencyCode: "JPY",
      },
      {
        id: rateGroupId(2),
        title: "宅配便",
        amount: "1500",
        currencyCode: "JPY",
      },
    ],
  });
  const calls = store.graphql.mock.calls;
  // Only the markets are read with the newer version.
  expect(calls.map(([, options]) => options?.apiVersion)).toEqual([
    undefined,
    "2026-10",
    "2026-10",
  ]);
  expect(
    calls.some(([query]) => String(query).includes("deliveryProfiles")),
  ).toBe(false);

  const world = { all: true, regions: [], enabled: true };
  const asia = { regions: ["JP", "KR"], parents: ["world"] };
  const sources: [string, string | null, object[]][] = [
    [
      "own settings before the parent's",
      "jp",
      [
        marketNode("asia", { ...asia, enabled: true }),
        marketNode("jp", { parents: ["asia"], enabled: true }),
      ],
    ],
    [
      "inherited through two parents",
      "world",
      [
        marketNode("world", world),
        marketNode("asia", asia),
        marketNode("jp", { parents: ["asia"] }),
      ],
    ],
    [
      "shipping turned off is not inherited over",
      null,
      [
        marketNode("world", world),
        marketNode("jp", { parents: ["world"], enabled: false }),
      ],
    ],
    ["nothing to inherit", null, [marketNode("jp", {})]],
    [
      "other countries, prefectures and drafts",
      null,
      [
        marketNode("us", { regions: ["US"], enabled: true }),
        marketNode("tokyo", { regions: ["JP-13"], enabled: true }),
        marketNode("draft", { status: "DRAFT", enabled: true }),
      ],
    ],
    [
      "own settings before those of two parents",
      "jp",
      [
        marketNode("jp-us", { regions: ["JP", "US"], enabled: true }),
        marketNode("jp-kr", { regions: ["JP", "KR"], enabled: true }),
        marketNode("jp", { parents: ["jp-us", "jp-kr"], enabled: true }),
      ],
    ],
    [
      "two parents that inherit from the same market",
      "world",
      [
        marketNode("world", world),
        marketNode("jp-us", { regions: ["JP", "US"], parents: ["world"] }),
        marketNode("jp-kr", { regions: ["JP", "KR"], parents: ["world"] }),
        marketNode("jp", { parents: ["jp-us", "jp-kr"] }),
      ],
    ],
  ];
  for (const [name, source, nodes] of sources) {
    const result = await load(
      marketList(nodes),
      ...(source ? [marketShipping()] : []),
    );
    expect(result, name).toMatchObject({ status: 200, message: null });
    expect(result.methods, name).toHaveLength(source ? 2 : 0);
    expect(store.graphql.mock.calls[2]?.[1]?.variables, name).toEqual(
      source ? { id: marketId(source) } : undefined,
    );
  }

  // Shopify combines the options of these, so no single market applies.
  const overlapping = [
    marketNode("jp-us", { regions: ["JP", "US"], enabled: true }),
    marketNode("jp-kr", { regions: ["JP", "KR"], enabled: true }),
  ];
  for (const nodes of [
    overlapping,
    [...overlapping, marketNode("jp", { parents: ["jp-us", "jp-kr"] })],
    // Turned off in one of them only.
    [overlapping[0], marketNode("jp-kr", { enabled: false })],
  ]) {
    expect(await load(marketList(nodes))).toMatchObject({
      status: 503,
      message: expect.stringContaining("取得できませんでした"),
      methods: [],
    });
    // The rates of neither market are read.
    expect(store.graphql).toHaveBeenCalledTimes(2);
  }

  // A market that was not read could be the one for Japan.
  expect(
    await load(marketList([marketNode("jp", { enabled: true })], true)),
  ).toMatchObject({ status: 503, methods: [] });
});

const originalAddressId =
  "gid://shopify/MailingAddress/7?model_name=CustomerAddress";
const defaultAddress = (id: string | null) =>
  response({ customer: { defaultAddress: id ? { id } : null } });
const restored = (id: string | null) =>
  response({
    customerUpdateDefaultAddress: {
      customer: { defaultAddress: id ? { id } : null },
      userErrors: [],
    },
  });

test("sets the shipping address and the store's shipping rate on every order", async () => {
  const store = setup("shipping-orders");
  // A product that needs shipping, as most physical products do.
  store.variants.mockImplementation(async () =>
    variantsRead([variantNode(variantId, { requiresShipping: true })]),
  );
  const shippedLines = chosenLines([
    {
      variantId,
      quantity: 1,
      unitPrice: "1000.00",
      currencyCode: "JPY",
      testProduct: false,
      requiresShipping: true,
    },
  ]);
  const submit = (
    id: string,
    extra: Record<string, string>,
    ...responses: Response[]
  ) => {
    store.authenticate();
    store.graphql.mockResolvedValueOnce(devStore());
    for (const result of responses) store.graphql.mockResolvedValueOnce(result);
    const url = new URL("https://test.example/app/orders");
    const request = new Request(url, {
      method: "POST",
      body: new URLSearchParams({
        intent: "generate",
        count: "2",
        runId: id,
        lineItems: shippedLines,
        ...extra,
      }),
    });
    return action({ request, url } as ActionFunctionArgs);
  };

  for (const extra of [
    { shippingAddress: "home" },
    { shippingAddress: "generated", shippingMethodId: "宅配便" },
    // A line that needs shipping needs an address.
    {},
  ] as Record<string, string>[]) {
    const rejectedRun = randomUUID();
    expect((await submit(rejectedRun, extra)).status).toBe(400);
    expect(getGenerationJob(store.shop, rejectedRun)).toBeUndefined();
  }
  // A method that is inactive or not in the settings is refused.
  const missingRun = randomUUID();
  expect(
    (
      await submit(
        missingRun,
        { shippingMethodId: methodId(2) },
        shippingModel(false),
        shippingSettings(),
      )
    ).status,
  ).toBe(400);
  expect(getGenerationJob(store.shop, missingRun)).toBeUndefined();
  // A shipping method alone is not an address.
  const methodOnlyRun = randomUUID();
  expect(
    (
      await submit(
        methodOnlyRun,
        { shippingMethodId: methodId(7) },
        shippingModel(false),
        shippingSettings(),
      )
    ).status,
  ).toBe(400);
  expect(getGenerationJob(store.shop, methodOnlyRun)).toBeUndefined();

  // A rate of a market is read again in the same way.
  const marketRun = randomUUID();
  const marketAccepted = await submit(
    marketRun,
    {
      shippingAddress: "generated",
      shippingMethodId: rateGroupId(2),
      amount: "0",
    },
    shippingModel(true),
    marketList([marketNode("jp", { enabled: true })]),
    marketShipping(),
  );
  expect(marketAccepted.status).toBe(303);
  expect(getGenerationJob(store.shop, marketRun)).toMatchObject({
    shippingLine: { title: "宅配便", amount: "1500", currencyCode: "JPY" },
  });

  // Leave only the next run queued, including none from earlier tests.
  for (let job; (job = claimGenerationJob());)
    finishGenerationJob(job, "failed");
  const runId = randomUUID();
  const accepted = await submit(
    runId,
    {
      shippingAddress: "generated",
      shippingMethodId: methodId(7),
      // Prices from the client are never used.
      amount: "0",
    },
    shippingModel(false),
    shippingSettings(),
  );
  expect(accepted.status).toBe(303);
  expect(getGenerationJob(store.shop, runId)).toMatchObject({
    shippingAddress: "generated",
    shippingLine: { title: "クール便", amount: "1200", currencyCode: "JPY" },
    customAttributes: null,
  });

  store.seedCustomer();
  store.graphql.mockClear();
  store.graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(input())
    .mockResolvedValueOnce(availableCustomer())
    .mockResolvedValueOnce(defaultAddress(originalAddressId))
    .mockResolvedValueOnce(created())
    .mockResolvedValueOnce(
      response({
        orderCreate: { order: { id: "gid://shopify/Order/2" }, userErrors: [] },
      }),
    )
    .mockResolvedValueOnce(restored(originalAddressId));
  await store.runWorker();
  expect(getGenerationJob(store.shop, runId)).toMatchObject({
    status: "completed",
    error: null,
    restoreAddress: [{ customerId, addressId: originalAddressId }],
  });
  // The customer's default address is set back once, after the last order.
  const [operation, options] = store.graphql.mock.lastCall!;
  expect(String(operation)).toContain("customerUpdateDefaultAddress");
  expect(options?.variables).toEqual({
    customerId,
    addressId: originalAddressId,
  });
  const orders = store.graphql.mock.calls
    .filter(([operation]) => String(operation).includes("GenerateTestOrder"))
    .map(([, options]) => options?.variables?.order);
  expect(orders).toHaveLength(2);
  for (const order of orders) {
    expect(order.lineItems).toEqual([
      { variantId, quantity: 1, requiresShipping: true },
    ]);
    expect(order.shippingLines).toEqual([
      {
        title: "クール便",
        priceSet: { shopMoney: { amount: "1200", currencyCode: "JPY" } },
      },
    ]);
    expect(order.shippingAddress).toMatchObject({
      address1: expect.stringMatching(/（テスト用・配送不可）$/),
      city: expect.any(String),
      provinceCode: expect.stringMatching(/^JP-\d{2}$/),
      zip: expect.stringMatching(/^\d{3}-\d{4}$/),
      countryCode: "JP",
    });
    expect(order).not.toHaveProperty("customAttributes");
  }
});

test("ships to the test customer's own address and stops without one", async () => {
  const store = setup("customer-address-orders");
  store.seedCustomer();
  const queue = () => {
    const runId = randomUUID();
    enqueueOrderJob(store.shop, runId, {
      mode: "generate",
      count: 1,
      shippingAddress: "customer",
    });
    return runId;
  };
  const customerAddress = (defaultAddress: object | null) =>
    response({
      nodes: [
        { id: customerId, firstName: "花子", lastName: "試験", defaultAddress },
      ],
    });

  for (let job; (job = claimGenerationJob());)
    finishGenerationJob(job, "failed");
  const runId = queue();
  store.graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(input())
    .mockResolvedValueOnce(
      customerAddress({
        address1: "西新宿（テスト用・配送不可）",
        address2: null,
        city: "新宿区",
        provinceCode: "JP-13",
        zip: "160-0023",
        countryCodeV2: "JP",
      }),
    )
    .mockResolvedValueOnce(created());
  await store.runWorker();
  expect(getGenerationJob(store.shop, runId)?.status).toBe("completed");
  expect(
    store.graphql.mock.lastCall?.[1]?.variables?.order.shippingAddress,
  ).toEqual({
    firstName: "花子",
    lastName: "試験",
    address1: "西新宿（テスト用・配送不可）",
    address2: null,
    city: "新宿区",
    provinceCode: "JP-13",
    zip: "160-0023",
    countryCode: "JP",
  });

  const missingRun = queue();
  store.graphql.mockClear();
  store.graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(input())
    .mockResolvedValueOnce(customerAddress(null));
  await store.runWorker();
  expect(getGenerationJob(store.shop, missingRun)).toMatchObject({
    status: "failed",
    error: "customer_address",
  });
  expect(store.graphql).toHaveBeenCalledTimes(3);
  expect(getOrderRun(store.shop, missingRun)[0].status).toBe("pending");
});

test("erases additional details, notes, copied tags and metafields at uninstall and refuses to resume", async () => {
  const store = setup("erased-attributes");
  const earlier = randomUUID();
  const noted = randomUUID();
  const withMetafields = randomUUID();
  const later = randomUUID();
  const plain = randomUUID();
  vi.setSystemTime(new Date("2026-12-05T00:00:00Z"));
  try {
    for (const runId of [earlier, plain])
      enqueueOrderJob(store.shop, runId, {
        mode: "generate",
        count: 1,
        ...(runId === earlier && {
          customAttributes: copiedAttributes,
          tags: ["VIP"],
          metafields: copiedMetafields,
        }),
      });
    enqueueOrderJob(store.shop, noted, {
      mode: "generate",
      count: 1,
      note: "メモ",
    });
    enqueueOrderJob(store.shop, withMetafields, {
      mode: "generate",
      count: 1,
      metafields: copiedMetafields,
    });
    vi.setSystemTime(new Date("2026-12-05T00:10:00Z"));
    // Queued after the reinstall, before a late redelivery of the webhook.
    enqueueOrderJob(store.shop, later, {
      mode: "generate",
      count: 1,
      customAttributes: copiedAttributes,
    });
    stopUninstalledShopJobs(store.shop, new Date("2026-12-05T00:05:00Z"));
  } finally {
    vi.useRealTimers();
  }

  expect(getGenerationJob(store.shop, earlier)).toMatchObject({
    status: "failed",
    error: "uninstalled",
    customAttributes: null,
    tags: null,
    metafields: null,
    customAttributesErased: true,
  });
  expect(getGenerationJob(store.shop, noted)).toMatchObject({
    note: null,
    customAttributesErased: true,
  });
  expect(getGenerationJob(store.shop, withMetafields)).toMatchObject({
    metafields: null,
    customAttributesErased: true,
  });
  expect(getGenerationJob(store.shop, plain)).toMatchObject({
    error: "uninstalled",
    customAttributesErased: false,
  });
  expect(getGenerationJob(store.shop, later)).toMatchObject({
    status: "pending",
    customAttributes: copiedAttributes,
    customAttributesErased: false,
  });

  enqueueOrderJob(store.shop, earlier, { mode: "resume" });
  expect(getGenerationJob(store.shop, earlier)?.status).toBe("failed");
  enqueueOrderJob(store.shop, noted, { mode: "resume" });
  expect(getGenerationJob(store.shop, noted)?.status).toBe("failed");
  enqueueOrderJob(store.shop, plain, { mode: "resume" });
  expect(getGenerationJob(store.shop, plain)?.status).toBe("pending");
});

test("restores the customer's default address again when resumed", async () => {
  const store = setup("address-restore");
  store.seedCustomer();
  for (let job; (job = claimGenerationJob());)
    finishGenerationJob(job, "failed");
  const runId = randomUUID();
  enqueueOrderJob(store.shop, runId, {
    mode: "generate",
    count: 1,
    shippingAddress: "generated",
  });
  store.graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(input())
    .mockResolvedValueOnce(availableCustomer())
    .mockResolvedValueOnce(defaultAddress(originalAddressId))
    .mockResolvedValueOnce(created())
    .mockResolvedValueOnce(
      response({
        customerUpdateDefaultAddress: {
          customer: null,
          userErrors: [{ field: ["addressId"], message: "not found" }],
        },
      }),
    );
  await store.runWorker();
  expect(getGenerationJob(store.shop, runId)).toMatchObject({
    status: "completed",
    error: "address_restore",
  });

  // Resuming creates nothing more and restores the address read before.
  enqueueOrderJob(store.shop, runId, { mode: "resume" });
  store.graphql.mockClear();
  store.graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(restored(originalAddressId));
  await store.runWorker();
  expect(store.graphql).toHaveBeenCalledTimes(2);
  expect(store.graphql.mock.lastCall?.[1]?.variables).toEqual({
    customerId,
    addressId: originalAddressId,
  });
  expect(getGenerationJob(store.shop, runId)).toMatchObject({
    status: "completed",
    error: null,
  });

  // A customer without a default address has nothing to restore.
  const bareRun = randomUUID();
  enqueueOrderJob(store.shop, bareRun, {
    mode: "generate",
    count: 1,
    shippingAddress: "generated",
  });
  store.graphql.mockClear();
  store.graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(input())
    .mockResolvedValueOnce(availableCustomer())
    .mockResolvedValueOnce(defaultAddress(null))
    .mockResolvedValueOnce(created());
  await store.runWorker();
  expect(store.graphql).toHaveBeenCalledTimes(5);
  expect(getGenerationJob(store.shop, bareRun)).toMatchObject({
    status: "completed",
    error: null,
    restoreAddress: [{ customerId, addressId: null }],
  });
});

test("restores the default address when the run ends with an exception", async () => {
  const store = setup("address-restore-error");
  store.seedCustomer();
  const queue = () => {
    const runId = randomUUID();
    enqueueOrderJob(store.shop, runId, {
      mode: "generate",
      count: 2,
      shippingAddress: "generated",
    });
    return runId;
  };
  const restoreCalls = () =>
    store.graphql.mock.calls.filter(([operation]) =>
      String(operation).includes("customerUpdateDefaultAddress"),
    );
  // The first order replaces the default address. The second one has an
  // unknown result, and checking it fails with an exception.
  const failingRun = (...restoreResults: (Response | Error)[]) => {
    store.graphql.mockClear();
    store.graphql
      .mockResolvedValueOnce(devStore())
      .mockResolvedValueOnce(input())
      .mockResolvedValueOnce(availableCustomer())
      .mockResolvedValueOnce(defaultAddress(originalAddressId))
      .mockResolvedValueOnce(created())
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockRejectedValueOnce(new Error("network"));
    for (const result of restoreResults) {
      if (result instanceof Error) store.graphql.mockRejectedValueOnce(result);
      else store.graphql.mockResolvedValueOnce(result);
    }
  };

  for (let job; (job = claimGenerationJob());)
    finishGenerationJob(job, "failed");
  const runId = queue();
  failingRun(restored(originalAddressId));
  await store.runWorker();
  expect(restoreCalls()).toHaveLength(1);
  // The original cause is kept and the address is back.
  expect(getGenerationJob(store.shop, runId)).toMatchObject({
    status: "partial_failed",
    error: "processing",
    restoreAddress: [
      { customerId, addressId: originalAddressId, restored: true },
    ],
  });

  const failedRun = queue();
  failingRun(new Error("network"));
  await store.runWorker();
  expect(restoreCalls()).toHaveLength(1);
  expect(getGenerationJob(store.shop, failedRun)).toMatchObject({
    status: "partial_failed",
    error: "processing",
    restoreAddress: [{ addressId: originalAddressId, restored: false }],
  });

  // The result page tells that the address is not set back yet.
  store.authenticateRead();
  const url = `https://test.example/app/orders?runId=${failedRun}`;
  const result = await loader({
    request: new Request(url),
  } as LoaderFunctionArgs);
  expect(result.data.job).toMatchObject({
    error: "processing",
    conditions: { addressRestorePending: true },
  });

  // Resuming checks the unknown order again and then sets the address back.
  enqueueOrderJob(store.shop, failedRun, { mode: "resume" });
  store.graphql.mockClear();
  store.graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(search())
    .mockResolvedValueOnce(restored(originalAddressId));
  await store.runWorker();
  expect(restoreCalls()).toHaveLength(1);
  expect(getGenerationJob(store.shop, failedRun)).toMatchObject({
    error: null,
    restoreAddress: [{ restored: true }],
  });
});

test("plans a different customer for each order and reuses them in turn", () => {
  const order = (customerId: string | null = null) => ({ customerId });
  expect(planOrderCustomers([order()], [], [])).toBeNull();
  expect(
    planOrderCustomers([order(), order(), order()], ["A", "B", "C"], []),
  ).toEqual(["A", "B", "C"]);
  // Fewer customers than orders: each one is used before any is reused.
  expect(
    planOrderCustomers([order(), order(), order()], ["A", "B"], []),
  ).toEqual(["A", "B", "A"]);
  // Assignments still eligible are kept; customers already used by the run
  // come last.
  expect(
    planOrderCustomers(
      [order("B"), order("X"), order()],
      ["A", "B", "C"],
      ["A"],
    ),
  ).toEqual(["B", "C", "A"]);

  expect(shuffle([1, 2, 3, 4]).sort()).toEqual([1, 2, 3, 4]);
  expect(shuffle([1, 2, 3], () => 0)).toEqual([2, 3, 1]);
});

const customerIds = [11, 12, 13].map((id) => `gid://shopify/Customer/${id}`);

/** Answers by operation, so the order of reads does not matter. */
function shopifyStub(
  store: ReturnType<typeof setup>,
  {
    missing = [] as string[],
    addresses = {} as Record<string, object | null>,
    defaults = {} as Record<string, string | null>,
  } = {},
) {
  let created = 0;
  store.graphql.mockReset();
  store.graphql.mockImplementation(async (operation, options) => {
    const query = String(operation);
    const variables = options?.variables ?? {};
    const nodes = (ids: string[], node: (id: string) => object) =>
      response({
        nodes: ids.map((id) => (missing.includes(id) ? null : node(id))),
      });
    if (query.includes("partnerDevelopment")) return devStore();
    if (query.includes("OrderGenerationInputs")) return input();
    if (query.includes("OrderGenerationCustomers"))
      return nodes(variables.ids, (id) => ({ id }));
    if (query.includes("OrderShippingCustomers"))
      return nodes(variables.ids, (id) => ({
        id,
        firstName: "花子",
        lastName: id.slice(-2),
        defaultAddress: addresses[id] ?? null,
      }));
    if (query.includes("OrderCustomerDefaultAddress"))
      return defaultAddress(defaults[variables.id] ?? null);
    if (query.includes("customerUpdateDefaultAddress"))
      return restored(variables.addressId);
    if (query.includes("GenerateTestOrder"))
      return response({
        orderCreate: {
          order: { id: `gid://shopify/Order/${++created}` },
          userErrors: [],
        },
      });
    throw new Error(`Unexpected operation: ${query}`);
  });
  const sent = (name: string) =>
    store.graphql.mock.calls
      .filter(([operation]) => String(operation).includes(name))
      .map(([, options]) => options?.variables ?? {});
  return {
    orderCustomers: () =>
      sent("GenerateTestOrder").map(
        ({ order }) => order.customer.toAssociate.id,
      ),
    sent,
  };
}

function seedCustomers(store: ReturnType<typeof setup>, ids: string[]) {
  const rows = reserveCustomerRun(store.shop, randomUUID(), ids.length);
  rows.forEach((row, index) =>
    transitionCustomer(row, "completed", ids[index]),
  );
}

function queueOrders(
  store: ReturnType<typeof setup>,
  count: number,
  options: Partial<Parameters<typeof enqueueOrderJob>[2]> = {},
) {
  for (let job; (job = claimGenerationJob());)
    finishGenerationJob(job, "failed");
  const runId = randomUUID();
  enqueueOrderJob(store.shop, runId, { mode: "generate", count, ...options });
  return runId;
}

test("gives each order its own random customer when none is chosen", async () => {
  const store = setup("random-customers");
  seedCustomers(store, customerIds);
  const stub = shopifyStub(store);

  const runId = queueOrders(store, 3);
  await store.runWorker();
  expect(getGenerationJob(store.shop, runId)?.status).toBe("completed");
  const first = stub.orderCustomers();
  expect([...first].sort()).toEqual(customerIds);
  // The customer of each order is recorded.
  expect(getOrderRun(store.shop, runId).map((row) => row.customerId)).toEqual(
    first,
  );

  // The order changes between runs.
  const random = vi.spyOn(Math, "random");
  try {
    const seen = new Set<string>();
    for (const value of [0, 0.99]) {
      random.mockReturnValue(value);
      store.graphql.mockClear();
      queueOrders(store, 1);
      await store.runWorker();
      seen.add(stub.orderCustomers()[0]);
    }
    expect(seen.size).toBe(2);
  } finally {
    random.mockRestore();
  }

  // With fewer customers than orders, each is used before any is reused.
  store.graphql.mockClear();
  const twoRun = queueOrders(store, 5);
  shopifyStub(store, { missing: [customerIds[2]] });
  await store.runWorker();
  const counts = new Map<string | null, number>();
  for (const { customerId } of getOrderRun(store.shop, twoRun))
    counts.set(customerId, (counts.get(customerId) ?? 0) + 1);
  expect([...counts.keys()].sort()).toEqual(customerIds.slice(0, 2));
  expect([...counts.values()].sort()).toEqual([2, 3]);
});

test("gives every order the chosen customer", async () => {
  const store = setup("chosen-for-all");
  seedCustomers(store, customerIds);
  const stub = shopifyStub(store);
  const runId = queueOrders(store, 3, { customerId: customerIds[1] });
  await store.runWorker();
  expect(getGenerationJob(store.shop, runId)?.status).toBe("completed");
  expect(stub.orderCustomers()).toEqual(Array(3).fill(customerIds[1]));
  expect(stub.sent("OrderGenerationCustomers")).toEqual([
    { ids: [customerIds[1]] },
  ]);
});

test("keeps the recorded customers when a run is resumed", async () => {
  const store = setup("resumed-customers");
  seedCustomers(store, customerIds);
  shopifyStub(store);
  const runId = queueOrders(store, 3);
  // The second order is throttled, so the run stops after the first one.
  let orders = 0;
  const stubbed = store.graphql.getMockImplementation()!;
  store.graphql.mockImplementation(async (operation, options) =>
    String(operation).includes("GenerateTestOrder") && ++orders === 2
      ? Response.json({ errors: [{ extensions: { code: "THROTTLED" } }] })
      : stubbed(operation, options),
  );
  await store.runWorker();
  expect(getGenerationJob(store.shop, runId)).toMatchObject({
    error: "throttled",
  });
  const assigned = getOrderRun(store.shop, runId).map((row) => row.customerId);
  expect(new Set(assigned).size).toBe(3);

  enqueueOrderJob(store.shop, runId, { mode: "resume" });
  const stub = shopifyStub(store);
  await store.runWorker();
  expect(getGenerationJob(store.shop, runId)?.status).toBe("completed");
  expect(stub.orderCustomers()).toEqual(assigned.slice(1));
  expect(getOrderRun(store.shop, runId).map((row) => row.customerId)).toEqual(
    assigned,
  );
});

test("keeps the confirmed metafields when a run is resumed", async () => {
  const store = setup("resumed-metafields");
  seedCustomers(store, customerIds);
  shopifyStub(store);
  const metafields = [
    {
      namespace: "custom",
      key: "gift_message",
      type: "multi_line_text_field",
      value: "編集した値",
    },
  ];
  const runId = queueOrders(store, 2, {
    lineItems: [{ variantId: "gid://shopify/ProductVariant/11", quantity: 1 }],
    metafields,
  });
  let orders = 0;
  const stubbed = store.graphql.getMockImplementation()!;
  store.graphql.mockImplementation(async (operation, options) =>
    String(operation).includes("GenerateTestOrder") && ++orders === 2
      ? Response.json({ errors: [{ extensions: { code: "THROTTLED" } }] })
      : stubbed(operation, options),
  );
  await store.runWorker();
  expect(getGenerationJob(store.shop, runId)).toMatchObject({
    error: "throttled",
  });

  enqueueOrderJob(store.shop, runId, { mode: "resume" });
  // The stub refuses any other operation, so the source is never read again.
  const stub = shopifyStub(store);
  await store.runWorker();
  expect(getGenerationJob(store.shop, runId)?.status).toBe("completed");
  expect(
    stub.sent("GenerateTestOrder").map(({ order }) => order.metafields),
  ).toEqual([metafields]);
});

test("ships only to customers with an address and restores every default address", async () => {
  const store = setup("customer-addresses");
  seedCustomers(store, customerIds);
  const address = {
    address1: "西新宿（テスト用・配送不可）",
    address2: null,
    city: "新宿区",
    provinceCode: "JP-13",
    zip: "160-0023",
    countryCodeV2: "JP",
  };
  const stub = shopifyStub(store, {
    addresses: { [customerIds[0]]: address, [customerIds[2]]: address },
  });
  const runId = queueOrders(store, 3, { shippingAddress: "customer" });
  await store.runWorker();
  expect(getGenerationJob(store.shop, runId)?.status).toBe("completed");
  const used = stub.orderCustomers();
  expect(new Set(used)).toEqual(new Set([customerIds[0], customerIds[2]]));
  for (const order of stub.sent("GenerateTestOrder").map(({ order }) => order))
    expect(order.shippingAddress).toMatchObject({
      lastName: order.customer.toAssociate.id.slice(-2),
      city: "新宿区",
    });

  // Generated addresses: each customer's default address is read before its
  // first order and set back at the end.
  const defaults = Object.fromEntries(
    customerIds.map((id) => [
      id,
      `gid://shopify/MailingAddress/${id.slice(-2)}`,
    ]),
  );
  const generated = shopifyStub(store, { defaults });
  const generatedRun = queueOrders(store, 3, { shippingAddress: "generated" });
  await store.runWorker();
  expect(getGenerationJob(store.shop, generatedRun)).toMatchObject({
    status: "completed",
    error: null,
  });
  expect(generated.sent("OrderCustomerDefaultAddress")).toHaveLength(3);
  expect(
    generated
      .sent("customerUpdateDefaultAddress")
      .map(({ customerId, addressId }) => [customerId, addressId])
      .sort(),
  ).toEqual(Object.entries(defaults));
  expect(getGenerationJob(store.shop, generatedRun)?.restoreAddress).toEqual(
    expect.arrayContaining(
      customerIds.map((customerId) => ({
        customerId,
        addressId: defaults[customerId],
        restored: true,
      })),
    ),
  );
});

test("sends no order once the job is stopped while reading the default address", async () => {
  const store = setup("uninstalled-restore");
  seedCustomers(store, customerIds.slice(0, 1));
  const stub = shopifyStub(store, {
    defaults: { [customerIds[0]]: originalAddressId },
  });
  const stubbed = store.graphql.getMockImplementation()!;
  store.graphql.mockImplementation(async (operation, options) => {
    // The webhook arrives while the default address is being read.
    if (String(operation).includes("OrderCustomerDefaultAddress"))
      stopUninstalledShopJobs(store.shop, new Date(Date.now() + 1000));
    return stubbed(operation, options);
  });
  const runId = queueOrders(store, 1, { shippingAddress: "generated" });
  await store.runWorker();

  expect(stub.sent("OrderCustomerDefaultAddress")).toHaveLength(1);
  expect(stub.sent("GenerateTestOrder")).toEqual([]);
  // A stopped job sends nothing more, not even the restore.
  expect(stub.sent("customerUpdateDefaultAddress")).toEqual([]);
  expect(getGenerationJob(store.shop, runId)).toMatchObject({
    status: "failed",
    error: "uninstalled",
  });
  expect(getOrderRun(store.shop, runId)).toMatchObject([
    { status: "pending", orderId: null },
  ]);
});

test("still restores a single address saved by an earlier version", () => {
  const entry = { customerId, addressId: originalAddressId, restored: false };
  expect(restoreAddressList(null)).toEqual([]);
  expect(restoreAddressList(entry)).toEqual([entry]);
  expect(restoreAddressList([entry])).toEqual([entry]);
});

function seedTestProduct(store: ReturnType<typeof setup>, id: string) {
  const runId = randomUUID();
  enqueueProductJob(store.shop, runId, {
    mode: "generate",
    title: "テスト商品",
    price: "1000",
    currencyCode: "JPY",
  });
  transitionProduct(getProductRun(store.shop, runId)!, "completed", id);
}

const variantPage = (nodes: object[], hasNextPage = false) =>
  response({
    shop: { currencyCode: "JPY" },
    productVariants: {
      nodes,
      pageInfo: { hasNextPage, endCursor: hasNextPage ? "next" : null },
    },
  });

test("lists variants of the signed-in store and tells test products apart by the app's records", async () => {
  const store = setup("product-search");
  const testProduct = "gid://shopify/Product/11";
  seedTestProduct(store, testProduct);
  // Another store's product is never a test product here.
  seedTestProduct(setup("other-product-search"), productId);
  const search = async (fields: Record<string, string>, target = store) => {
    target.authenticateRead();
    const request = new Request("https://test.example/app/orders/products", {
      method: "POST",
      body: new URLSearchParams(fields),
    });
    return (await searchProducts({ request } as ActionFunctionArgs)).data;
  };
  const testVariant = variantNode("gid://shopify/ProductVariant/11", {
    product: testProduct,
  });
  const normalVariant = {
    ...variantNode("gid://shopify/ProductVariant/12", {
      product: "gid://shopify/Product/12",
    }),
    title: "M",
    sku: "SKU-12",
    inventoryItem: { tracked: true, requiresShipping: true },
    product: {
      id: "gid://shopify/Product/12",
      title: "Tシャツ",
      isGiftCard: false,
      hasOnlyDefaultVariant: false,
    },
  };
  const giftCard = {
    ...variantNode("gid://shopify/ProductVariant/13"),
    product: { ...variantNode().product, isGiftCard: true },
  };

  store.graphql.mockResolvedValueOnce(variantPage([testVariant]));
  expect(await search({ term: "", filter: "test" })).toMatchObject({
    message: null,
    variants: [{ id: testVariant.id, testProduct: true, variantTitle: null }],
  });
  expect(store.graphql.mock.lastCall?.[1]?.variables).toEqual({
    query: "gift_card:false AND product_ids:11",
    after: null,
  });

  store.graphql.mockResolvedValueOnce(
    variantPage([testVariant, normalVariant, giftCard]),
  );
  const normal = await search({ term: "Tシャツ", filter: "normal" });
  expect(normal.variants).toEqual([
    {
      id: normalVariant.id,
      productId: "gid://shopify/Product/12",
      productTitle: "Tシャツ",
      variantTitle: "M",
      sku: "SKU-12",
      price: "1000.00",
      currencyCode: "JPY",
      tracked: true,
      requiresShipping: true,
      testProduct: false,
    },
  ]);
  expect(store.graphql.mock.lastCall?.[1]?.variables?.query).toBe(
    'gift_card:false AND ("Tシャツ" OR sku:"Tシャツ")',
  );

  // Pages are read until enough variants pass, and the next cursor is kept.
  store.graphql
    .mockResolvedValueOnce(variantPage([testVariant], true))
    .mockResolvedValueOnce(variantPage([normalVariant], true));
  store.graphql.mockResolvedValueOnce(variantPage([], true));
  store.graphql.mockResolvedValueOnce(variantPage([], true));
  const all = await search({ term: "", filter: "all", after: "cursor" });
  expect(all.variants.map(({ testProduct }) => testProduct)).toEqual([
    true,
    false,
  ]);
  expect(all.nextCursor).toBe("next");
  expect(store.graphql.mock.calls.at(-4)?.[1]?.variables?.after).toBe("cursor");

  // Without test products of its own, a store gets none and no request.
  const empty = setup("no-test-products");
  expect((await search({ term: "", filter: "test" }, empty)).variants).toEqual(
    [],
  );
  expect(empty.graphql).not.toHaveBeenCalled();
  expect((await search({ term: "", filter: "unknown" })).message).toBe(
    "検索条件を確認してください。",
  );
  store.graphql.mockRejectedValueOnce(new Error("network"));
  expect((await search({ term: "", filter: "all" })).message).toContain(
    "検索できませんでした",
  );
});

test("creates every order with the chosen variants and quantities", async () => {
  const store = setup("chosen-products");
  const testProduct = "gid://shopify/Product/21";
  seedTestProduct(store, testProduct);
  // Only the product record is needed, not its job.
  for (let job; (job = claimGenerationJob());)
    finishGenerationJob(job, "failed");
  const a = variantNode("gid://shopify/ProductVariant/21", {
    product: testProduct,
  });
  const b = variantNode("gid://shopify/ProductVariant/22", {
    price: "2500",
    product: "gid://shopify/Product/22",
  });
  const lines = [
    {
      variantId: a.id,
      quantity: 2,
      unitPrice: "1000.00",
      currencyCode: "JPY",
      testProduct: true,
      requiresShipping: false,
    },
    {
      variantId: b.id,
      quantity: 3,
      unitPrice: "2500",
      currencyCode: "JPY",
      testProduct: false,
      requiresShipping: false,
    },
  ];
  store.variants.mockImplementation(async () => variantsRead([a, b]));
  const submit = (runId: string, lineItems: string) => {
    store.authenticate();
    store.graphql.mockResolvedValueOnce(devStore());
    const url = new URL("https://test.example/app/orders");
    const request = new Request(url, {
      method: "POST",
      body: new URLSearchParams({
        intent: "generate",
        count: "2",
        runId,
        lineItems,
      }),
    });
    return action({ request, url } as ActionFunctionArgs);
  };

  // No line, a bad quantity or a duplicated variant is refused.
  for (const lineItems of [
    "",
    chosenLines([]),
    chosenLines([{ ...lines[0], quantity: 0 }]),
    chosenLines([{ ...lines[0], quantity: 1000 }]),
    chosenLines([lines[0], lines[0]]),
    // Prices in different currencies cannot make one order.
    chosenLines([lines[0], { ...lines[1], currencyCode: "USD" }]),
    chosenLines([{ ...lines[0], currencyCode: "yen" }]),
  ]) {
    const rejected = randomUUID();
    expect((await submit(rejected, lineItems)).status, lineItems).toBe(400);
    expect(getGenerationJob(store.shop, rejected)).toBeUndefined();
  }
  // What the dialog showed must still hold on the server.
  for (const lineItems of [
    chosenLines([{ ...lines[0], unitPrice: "900" }]),
    chosenLines([{ ...lines[0], testProduct: false }]),
    chosenLines([{ ...lines[0], requiresShipping: true }]),
    // The same amount shown in another currency before the store changed.
    chosenLines([{ ...lines[0], currencyCode: "USD" }]),
    chosenLines([
      { ...lines[0], variantId: "gid://shopify/ProductVariant/99" },
    ]),
  ]) {
    const rejected = randomUUID();
    expect((await submit(rejected, lineItems)).status, lineItems).toBe(409);
    expect(getGenerationJob(store.shop, rejected)).toBeUndefined();
  }

  const runId = randomUUID();
  expect((await submit(runId, chosenLines(lines))).status).toBe(303);
  expect(getGenerationJob(store.shop, runId)).toMatchObject({
    lineItemSource: "selected",
    currencyCode: "JPY",
    lineItems: [
      {
        variantId: a.id,
        quantity: 2,
        label: "テスト商品",
        unitPrice: "1000.00",
        testProduct: true,
        requiresShipping: false,
      },
      {
        variantId: b.id,
        quantity: 3,
        label: "テスト商品",
        unitPrice: "2500",
        testProduct: false,
        requiresShipping: false,
      },
    ],
  });

  store.seedCustomer();
  store.graphql.mockClear();
  store.graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(input())
    .mockResolvedValueOnce(availableCustomer())
    .mockResolvedValueOnce(created())
    .mockResolvedValueOnce(
      response({
        orderCreate: { order: { id: "gid://shopify/Order/2" }, userErrors: [] },
      }),
    );
  store.variants.mockClear();
  await store.runWorker();
  expect(getGenerationJob(store.shop, runId)?.status).toBe("completed");
  const sent = store.graphql.mock.calls
    .filter(([operation]) => String(operation).includes("GenerateTestOrder"))
    .map(([, options]) => options?.variables);
  expect(sent).toHaveLength(2);
  for (const variables of sent) {
    expect(variables?.order.lineItems).toEqual([
      { variantId: a.id, quantity: 2, requiresShipping: false },
      { variantId: b.id, quantity: 3, requiresShipping: false },
    ]);
    expect(variables?.options.inventoryBehaviour).toBe("BYPASS");
  }
  // Checked again before each order.
  expect(store.variants).toHaveBeenCalledTimes(2);

  const conditions = describeRunJob(getGenerationJob(store.shop, runId));
  expect(conditions).toMatchObject({
    lineItemSource: "selected",
    currencyCode: "JPY",
    chosenLines: [
      { quantity: 2, unitPrice: "1000.00", testProduct: true },
      { quantity: 3, unitPrice: "2500", testProduct: false },
    ],
  });
  expect(
    getGenerationHistory(store.shop).find((run) => run.runId === runId),
  ).toMatchObject({ duplicated: false, completed: 2 });
});

test.each([
  {
    error: "line_item_changed",
    read: () => variantsRead([variantNode(variantId, { price: "1200.00" })]),
  },
  {
    error: "line_item_changed",
    read: () =>
      variantsRead([variantNode(variantId, { requiresShipping: true })]),
  },
  { error: "line_item_unavailable", read: () => variantsRead([null]) },
])(
  "stops without substituting when a chosen variant changed ($error)",
  async ({ error, read }) => {
    const store = setup(
      `changed-${error.replaceAll("_", "-")}-${randomUUID()}`,
    );
    for (let job; (job = claimGenerationJob());)
      finishGenerationJob(job, "failed");
    const runId = randomUUID();
    enqueueOrderJob(store.shop, runId, {
      mode: "generate",
      count: 2,
      lineItemSource: "selected",
      currencyCode: "JPY",
      lineItems: [
        {
          variantId,
          quantity: 2,
          label: "テスト商品",
          unitPrice: "1000.00",
          testProduct: false,
          requiresShipping: false,
        },
      ],
    });
    store.seedCustomer();
    // The first order is made; the variant changes before the second.
    store.variants
      .mockResolvedValueOnce(variantsRead())
      .mockResolvedValueOnce(read());
    store.graphql
      .mockResolvedValueOnce(devStore())
      .mockResolvedValueOnce(input())
      .mockResolvedValueOnce(availableCustomer())
      .mockResolvedValueOnce(created());
    await store.runWorker();
    expect(getGenerationJob(store.shop, runId)).toMatchObject({
      status: "partial_failed",
      error,
    });
    expect(getOrderRun(store.shop, runId).map(({ status }) => status)).toEqual([
      "completed",
      "pending",
    ]);
    expect(
      store.graphql.mock.calls.filter(([operation]) =>
        String(operation).includes("GenerateTestOrder"),
      ),
    ).toHaveLength(1);

    // Resumed with the same change, it stops again and still sends nothing.
    store.authenticate();
    store.graphql.mockResolvedValueOnce(devStore());
    const url = new URL("https://test.example/app/orders");
    await action({
      request: new Request(url, {
        method: "POST",
        body: new URLSearchParams({ intent: "resume", runId }),
      }),
      url,
    } as unknown as ActionFunctionArgs);
    store.variants.mockResolvedValueOnce(read());
    store.graphql.mockClear();
    store.graphql
      .mockResolvedValueOnce(devStore())
      .mockResolvedValueOnce(input())
      .mockResolvedValueOnce(availableCustomer());
    await store.runWorker();
    expect(getGenerationJob(store.shop, runId)?.error).toBe(error);
    expect(
      store.graphql.mock.calls.map(([operation]) => String(operation)),
    ).not.toContainEqual(expect.stringContaining("GenerateTestOrder"));
  },
);

test("sends line items of runs recorded before #82 as before", async () => {
  const store = setup("legacy-shipping");
  for (let job; (job = claimGenerationJob());)
    finishGenerationJob(job, "failed");
  // Copied and chosen line items recorded without a shipping setting.
  const copiedRun = randomUUID();
  enqueueOrderJob(store.shop, copiedRun, {
    mode: "generate",
    count: 1,
    lineItemSource: "duplicate",
    lineItems: [{ variantId, quantity: 2 }],
  });
  const chosenRun = randomUUID();
  enqueueOrderJob(store.shop, chosenRun, {
    mode: "generate",
    count: 1,
    lineItemSource: "selected",
    currencyCode: "JPY",
    lineItems: [
      {
        variantId,
        quantity: 1,
        label: "テスト商品",
        unitPrice: "1000.00",
        testProduct: false,
      },
    ],
  });
  store.seedCustomer();
  // The variant needs shipping now; the recorded runs never compared it.
  store.variants.mockImplementation(async () =>
    variantsRead([variantNode(variantId, { requiresShipping: true })]),
  );
  // Both are queued at the same time, so either may run first.
  store.graphql.mockClear();
  for (let run = 0; run < 2; run++) {
    store.graphql
      .mockResolvedValueOnce(devStore())
      .mockResolvedValueOnce(input())
      .mockResolvedValueOnce(availableCustomer())
      .mockResolvedValueOnce(created());
    await store.runWorker();
  }
  for (const runId of [copiedRun, chosenRun])
    expect(getGenerationJob(store.shop, runId)).toMatchObject({
      status: "completed",
      error: null,
    });
  const orders = store.graphql.mock.calls
    .filter(([operation]) => String(operation).includes("GenerateTestOrder"))
    .map(([, options]) => options?.variables?.order);
  expect(orders).toHaveLength(2);
  for (const order of orders)
    for (const line of order.lineItems)
      expect(line).not.toHaveProperty("requiresShipping");
});

test("shows runs recorded before line items were chosen as before", () => {
  const store = setup("legacy-line-items");
  // A copied run and an automatic one, recorded without a line item source.
  const copiedRun = randomUUID();
  enqueueOrderJob(store.shop, copiedRun, {
    mode: "generate",
    count: 1,
    lineItems: [{ variantId, quantity: 3 }],
  });
  const autoRun = store.queue();
  expect(describeRunJob(getGenerationJob(store.shop, copiedRun))).toMatchObject(
    { lineItemSource: "duplicate", lineItemCount: 1, chosenLines: [] },
  );
  expect(describeRunJob(getGenerationJob(store.shop, autoRun))).toMatchObject({
    lineItemSource: "auto",
    chosenLines: [],
  });
  const history = getGenerationHistory(store.shop);
  expect(history.find((run) => run.runId === copiedRun)).toMatchObject({
    duplicated: true,
  });
  expect(history.find((run) => run.runId === autoRun)).toMatchObject({
    duplicated: false,
  });
});

const existingCustomer = "gid://shopify/Customer/900";

test("searches registered existing customers with generated ones and marks them", async () => {
  const store = setup("registered-search");
  seedCustomers(store, customerIds.slice(0, 1));
  registerTestCustomer(store.shop, existingCustomer);
  // Registered in another store: never searched here.
  registerTestCustomer("other-registered.myshopify.com", customerIds[2]);
  store.graphql.mockResolvedValueOnce(
    response({
      nodes: [existingCustomer, customerIds[0]].map((id) => ({
        id,
        firstName: "一郎",
        lastName: "鈴木",
        displayName: "一郎 鈴木",
        defaultEmailAddress: null,
      })),
    }),
  );
  store.authenticateRead();
  const request = new Request("https://test.example/app/orders/customers", {
    method: "POST",
    body: new URLSearchParams({ term: "", filter: "target" }),
  });
  const result = (await searchCustomers({ request } as ActionFunctionArgs))
    .data;
  expect(store.graphql.mock.calls[0][1]?.variables?.ids).toEqual([
    existingCustomer,
    customerIds[0],
  ]);
  expect(result.customers).toEqual([
    {
      id: existingCustomer,
      name: "鈴木 一郎",
      email: null,
      kind: "registered",
      selectable: true,
    },
    {
      id: customerIds[0],
      name: "鈴木 一郎",
      email: null,
      kind: "generated",
      selectable: true,
    },
  ]);
});

test("orders for a registered existing customer only when chosen, and stops once it is unregistered", async () => {
  const store = setup("registered-orders");
  seedCustomers(store, customerIds);
  const submit = (customer: string) => {
    store.authenticate();
    store.graphql.mockResolvedValueOnce(devStore());
    const url = new URL("https://test.example/app/orders");
    const runId = randomUUID();
    const request = new Request(url, {
      method: "POST",
      body: new URLSearchParams({
        intent: "generate",
        count: "1",
        runId,
        customerId: customer,
        lineItems: chosenLines(),
      }),
    });
    return action({ request, url } as ActionFunctionArgs);
  };
  // Unregistered existing customers are refused.
  store.graphql.mockReset();
  expect((await submit(existingCustomer)).status).toBe(400);
  registerTestCustomer(store.shop, existingCustomer);
  expect((await submit(existingCustomer)).status).toBe(303);
  for (let job; (job = claimGenerationJob());)
    finishGenerationJob(job, "failed");

  // Chosen: every order goes to the registered customer.
  let stub = shopifyStub(store);
  const chosenRun = queueOrders(store, 2, { customerId: existingCustomer });
  await store.runWorker();
  expect(getGenerationJob(store.shop, chosenRun)?.status).toBe("completed");
  expect(stub.orderCustomers()).toEqual([existingCustomer, existingCustomer]);

  // Not chosen: only generated customers are picked.
  stub = shopifyStub(store);
  const autoRun = queueOrders(store, 5);
  await store.runWorker();
  expect(getGenerationJob(store.shop, autoRun)?.status).toBe("completed");
  expect(stub.orderCustomers()).not.toContain(existingCustomer);
  expect(
    stub.sent("OrderGenerationCustomers").flatMap(({ ids }) => ids),
  ).not.toContain(existingCustomer);

  // Unregistered between two orders: the run stops without a substitute.
  stub = shopifyStub(store);
  const stubbed = store.graphql.getMockImplementation()!;
  store.graphql.mockImplementation(async (operation, options) => {
    const result = await stubbed(operation, options);
    if (String(operation).includes("GenerateTestOrder"))
      unregisterTestCustomer(store.shop, existingCustomer);
    return result;
  });
  const stoppedRun = queueOrders(store, 2, { customerId: existingCustomer });
  await store.runWorker();
  expect(stub.orderCustomers()).toEqual([existingCustomer]);
  expect(getGenerationJob(store.shop, stoppedRun)).toMatchObject({
    status: "partial_failed",
    error: "selected_customer",
  });
  expect(
    getOrderRun(store.shop, stoppedRun).map(({ status }) => status),
  ).toEqual(["completed", "pending"]);

  // Resumed after unregistering: checked again, and nothing is sent.
  stub = shopifyStub(store);
  enqueueOrderJob(store.shop, stoppedRun, { mode: "resume" });
  await store.runWorker();
  expect(stub.orderCustomers()).toEqual([]);
  expect(getGenerationJob(store.shop, stoppedRun)).toMatchObject({
    error: "selected_customer",
  });
});

test("tells when a customer without a default address keeps a generated one", async () => {
  const store = setup("no-default-address");
  registerTestCustomer(store.shop, existingCustomer);
  const stub = shopifyStub(store, { defaults: {} });
  const runId = queueOrders(store, 1, {
    customerId: existingCustomer,
    shippingAddress: "generated",
  });
  await store.runWorker();
  // Nothing to set back: the run completes and says so.
  expect(stub.sent("customerUpdateDefaultAddress")).toEqual([]);
  const job = getGenerationJob(store.shop, runId);
  expect(job).toMatchObject({ status: "completed", error: null });
  expect(describeRunJob(job)).toMatchObject({
    addressRestorePending: false,
    addressNotRestorable: true,
  });
});

test("stops without a substitute when a registered customer is deleted in Shopify", async () => {
  const store = setup("registered-deleted");
  seedCustomers(store, customerIds);
  registerTestCustomer(store.shop, existingCustomer);

  // Deleted before the run: nothing is sent and no other customer is used.
  let stub = shopifyStub(store, { missing: [existingCustomer] });
  const deletedRun = queueOrders(store, 2, { customerId: existingCustomer });
  await store.runWorker();
  expect(stub.orderCustomers()).toEqual([]);
  expect(getGenerationJob(store.shop, deletedRun)).toMatchObject({
    status: "failed",
    error: "selected_customer",
  });
  expect(
    getOrderRun(store.shop, deletedRun).map(({ status }) => status),
  ).toEqual(["pending", "pending"]);

  // Stopped after the first order, then deleted: the resume stops as well.
  stub = shopifyStub(store);
  let orders = 0;
  const stubbed = store.graphql.getMockImplementation()!;
  store.graphql.mockImplementation(async (operation, options) =>
    String(operation).includes("GenerateTestOrder") && ++orders === 2
      ? Response.json({ errors: [{ extensions: { code: "THROTTLED" } }] })
      : stubbed(operation, options),
  );
  const stoppedRun = queueOrders(store, 2, { customerId: existingCustomer });
  await store.runWorker();
  expect(getGenerationJob(store.shop, stoppedRun)).toMatchObject({
    error: "throttled",
  });
  stub = shopifyStub(store, { missing: [existingCustomer] });
  enqueueOrderJob(store.shop, stoppedRun, { mode: "resume" });
  await store.runWorker();
  expect(stub.orderCustomers()).toEqual([]);
  expect(getGenerationJob(store.shop, stoppedRun)).toMatchObject({
    status: "partial_failed",
    error: "selected_customer",
  });
  expect(
    getOrderRun(store.shop, stoppedRun).map(({ status }) => status),
  ).toEqual(["completed", "pending"]);
});

test("warns of a generated default address only when an order may exist", async () => {
  const store = setup("no-default-address-warning");
  registerTestCustomer(store.shop, existingCustomer);
  const queue = () =>
    queueOrders(store, 1, {
      customerId: existingCustomer,
      shippingAddress: "generated",
    });
  const answerOrders = (answer: () => Response) => {
    const stubbed = store.graphql.getMockImplementation()!;
    store.graphql.mockImplementation(async (operation, options) =>
      String(operation).includes("GenerateTestOrder")
        ? answer()
        : stubbed(operation, options),
    );
  };

  // Stopped after the default address was read, before any order.
  let stub = shopifyStub(store);
  const stubbed = store.graphql.getMockImplementation()!;
  store.graphql.mockImplementation(async (operation, options) => {
    if (String(operation).includes("OrderCustomerDefaultAddress"))
      unregisterTestCustomer(store.shop, existingCustomer);
    return stubbed(operation, options);
  });
  const stoppedRun = queue();
  await store.runWorker();
  expect(stub.orderCustomers()).toEqual([]);
  let job = getGenerationJob(store.shop, stoppedRun);
  expect(job).toMatchObject({ error: "selected_customer" });
  expect(restoreAddressList(job!.restoreAddress)).toMatchObject([
    { customerId: existingCustomer, addressId: null },
  ]);
  expect(describeRunJob(job)).toMatchObject({ addressNotRestorable: false });

  // Rejected by Shopify: no order was made.
  registerTestCustomer(store.shop, existingCustomer);
  shopifyStub(store);
  answerOrders(() =>
    response({
      orderCreate: {
        order: null,
        userErrors: [{ code: "INVALID", field: ["order"], message: "x" }],
      },
    }),
  );
  const rejectedRun = queue();
  await store.runWorker();
  job = getGenerationJob(store.shop, rejectedRun);
  expect(getOrderRun(store.shop, rejectedRun)[0].status).toBe("create_failed");
  expect(describeRunJob(job)).toMatchObject({ addressNotRestorable: false });

  // The result is unknown: the order may exist, so the warning stays.
  stub = shopifyStub(store);
  answerOrders(() => new Response(null, { status: 500 }));
  const unknownRun = queue();
  await store.runWorker();
  expect(stub.sent("GenerateTestOrder")).toHaveLength(1);
  expect(getOrderRun(store.shop, unknownRun)[0].status).toBe("creating");
  job = getGenerationJob(store.shop, unknownRun);
  expect(describeRunJob(job)).toMatchObject({ addressNotRestorable: true });
});
