import { randomUUID } from "node:crypto";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import { and, eq } from "drizzle-orm";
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

import db from "../app/db.server";
import { getAuditLog } from "../app/db/audit-log.server";
import { redactCustomer } from "../app/db/data-requests.server";
import {
  getGeneratedCustomerIds,
  reserveCustomerRun,
  transitionCustomer,
} from "../app/db/generated-customers.server";
import {
  getCleanupRows,
  recordDeletion,
  type CleanupKind,
} from "../app/db/generated-data-cleanup.server";
import {
  getOrderRun,
  transitionOrder,
} from "../app/db/generated-orders.server";
import {
  getProductRun,
  transitionProduct,
} from "../app/db/generated-products.server";
import {
  claimGenerationJob,
  enqueueOrderJob,
  enqueueProductJob,
  finishGenerationJob,
} from "../app/db/generation-jobs.server";
import { generatedOrderTable } from "../app/db/schema";
import { action as bulkAction } from "../app/routes/app.history";
import Cleanup, { action, loader } from "../app/routes/app.history_.cleanup";
import {
  getCleanupPlan,
  getShopsInCleanup,
} from "../app/services/generated-data-cleanup.server";
import { getGenerationHistory } from "../app/services/generation-history.server";
import { authenticate } from "../app/shopify.server";
import { developmentStoreAdmin } from "./development-store";

const sqlite = vi.hoisted(() => ({ close: () => {} }));
vi.mock("../app/shopify.server", () => ({ authenticate: { admin: vi.fn() } }));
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
afterAll(() => sqlite.close());

const devStore = () =>
  Response.json({ data: { shop: { plan: { partnerDevelopment: true } } } });
const lookup = (kind: CleanupKind, nodes: unknown[]) =>
  Response.json({
    data: {
      nodes,
      currentAppInstallation: { accessScopes: [{ handle: `write_${kind}` }] },
    },
  });
const customerId = (number: number) => `gid://shopify/Customer/${number}`;
const orderId = (number: number) => `gid://shopify/Order/${number}`;

function setup(name: string, kind: CleanupKind, runId = randomUUID()) {
  const shop = `${name}.myshopify.com`;
  const graphql = vi.fn<AdminApiContext["graphql"]>();
  const admin = { graphql } as unknown as AdminApiContext;
  const setAuth = (signedIn = admin) =>
    vi.mocked(authenticate.admin).mockResolvedValueOnce({
      admin: signedIn,
      session: { shop },
    } as unknown as Awaited<ReturnType<typeof authenticate.admin>>);
  const url = new URL(
    `https://app.example/app/history/cleanup?host=example&runId=${runId}&kind=${kind}`,
  );
  return {
    shop,
    kind,
    graphql,
    runId,
    async render() {
      setAuth(developmentStoreAdmin(admin));
      const handler = createStaticHandler([
        { path: url.pathname, Component: Cleanup, loader },
      ]);
      const context = await handler.query(new Request(url));
      if (context instanceof Response)
        throw new Error("Expected the cleanup route to render");
      return renderToStaticMarkup(
        createElement(StaticRouterProvider, {
          router: createStaticRouter(handler.dataRoutes, context),
          context,
          hydrate: false,
        }),
      );
    },
    async load() {
      setAuth(developmentStoreAdmin(admin));
      return loader({ request: new Request(url) } as LoaderFunctionArgs);
    },
    async submit(
      confirmation = getCleanupPlan(shop, runId, kind)?.confirmation ??
        "0".repeat(64),
    ) {
      setAuth();
      graphql.mockResolvedValueOnce(devStore());
      const request = new Request(url, {
        method: "POST",
        body: new URLSearchParams({
          kind,
          runId,
          confirmation,
          shop: "untrusted.myshopify.com",
        }),
      });
      return action({ request } as ActionFunctionArgs);
    },
    statuses() {
      return getCleanupRows(shop, runId, kind).map(
        ({ deletionStatus }) => deletionStatus,
      );
    },
  };
}

test("rejects another shop's run and a changed confirmation before Shopify data access", async () => {
  const owned = setup("owned-cleanup", "customers");
  const foreign = setup("foreign-cleanup", "customers", owned.runId);
  const [row] = reserveCustomerRun(owned.shop, owned.runId, 1);
  transitionCustomer(row, "completed", customerId(1));
  const confirmed = (await owned.load()).data.details?.confirmation;
  expect(confirmed).toBeTruthy();
  const markup = await owned.render();
  expect(markup).toContain(owned.shop);
  expect(markup).toContain("1件目 ID 1");
  expect(markup).toContain("1件の削除を実行");
  expect((await foreign.load()).data.details).toBeNull();
  expect((await foreign.submit(confirmed)).status).toBe(409);
  expect(foreign.graphql).toHaveBeenCalledTimes(1);
  // Showing the page reads labels; count only the rejected submission.
  owned.graphql.mockClear();
  expect((await owned.submit("0".repeat(64))).status).toBe(409);
  expect(owned.graphql).toHaveBeenCalledTimes(1);
});

test("checks Shopify customer eligibility, records partial results, and reconciles an interrupted delete", async () => {
  const store = setup("customer-cleanup", "customers");
  const rows = reserveCustomerRun(store.shop, store.runId, 4);
  for (const row of rows)
    transitionCustomer(row, "completed", customerId(row.position));
  const pending = store.submit();
  store.graphql
    .mockResolvedValueOnce(
      lookup("customers", [
        { id: customerId(1), canDelete: true },
        { id: customerId(2), canDelete: false },
        null,
        { id: customerId(4), canDelete: true },
      ]),
    )
    .mockResolvedValueOnce(
      Response.json({
        data: {
          customerDelete: { deletedCustomerId: customerId(1), userErrors: [] },
        },
      }),
    )
    .mockRejectedValueOnce(new Error("Connection lost"));
  expect((await pending).status).toBe(303);
  expect(store.statuses()).toEqual(["deleted", "blocked", "absent", "unknown"]);
  expect(getGeneratedCustomerIds(store.shop)).toEqual([customerId(2)]);
  expect(getGenerationHistory(store.shop)[0]).toMatchObject({
    completed: 4,
    cleanup: { total: 4, removed: 2, unresolved: 2 },
  });
  const mutations = store.graphql.mock.calls.filter(([query]) =>
    String(query).includes("mutation"),
  );
  expect(mutations.map(([, options]) => options?.variables?.id)).toEqual([
    customerId(1),
    customerId(4),
  ]);

  const retry = store.submit();
  store.graphql.mockResolvedValueOnce(
    lookup("customers", [{ id: customerId(2), canDelete: false }, null]),
  );
  expect((await retry).status).toBe(303);
  expect(store.statuses()).toEqual(["deleted", "blocked", "absent", "absent"]);
  expect(store.graphql).toHaveBeenCalledTimes(6);
});

test("deletes only recorded test orders and keeps orders outside the lookup window unresolved", async () => {
  const store = setup("order-cleanup", "orders");
  enqueueOrderJob(store.shop, store.runId, { mode: "generate", count: 3 });
  const job = claimGenerationJob()!;
  const [first, second, third] = getOrderRun(store.shop, store.runId);
  transitionOrder(transitionOrder(first, "creating")!, "completed", orderId(1));
  transitionOrder(
    transitionOrder(second, "creating")!,
    "completed",
    orderId(2),
  );
  transitionOrder(third, "completed", orderId(3));
  const blocked = store.submit();
  expect((await blocked).status).toBe(409);
  finishGenerationJob(job, "completed");

  const pending = store.submit();
  store.graphql
    .mockResolvedValueOnce(
      lookup("orders", [
        { id: orderId(1), test: true },
        { id: orderId(2), test: false },
        null,
      ]),
    )
    .mockResolvedValueOnce(
      Response.json({
        data: { orderDelete: { deletedId: orderId(1), userErrors: [] } },
      }),
    );
  expect((await pending).status).toBe(303);
  expect(store.statuses()).toEqual(["deleted", "blocked", "unknown"]);
  expect(store.graphql).toHaveBeenCalledTimes(4);
});

test("does not delete when Shopify returns incomplete lookup data", async () => {
  const store = setup("indeterminate-cleanup", "customers");
  const [row] = reserveCustomerRun(store.shop, store.runId, 1);
  transitionCustomer(row, "address_failed", customerId(1));
  const pending = store.submit();
  store.graphql.mockResolvedValueOnce(
    Response.json({
      data: { nodes: [null] },
      errors: [{ message: "Access denied" }],
    }),
  );
  expect((await pending).status).toBe(303);
  expect(store.statuses()).toEqual(["unknown"]);
  expect(store.graphql).toHaveBeenCalledTimes(2);
});

test("prevents a simultaneous delete or generation job in the same shop", async () => {
  const store = setup("concurrent-cleanup", "customers");
  const [row] = reserveCustomerRun(store.shop, store.runId, 1);
  transitionCustomer(row, "completed", customerId(1));
  const first = store.submit();
  let start!: () => void;
  let complete!: (result: Response) => void;
  const lookupStarted = new Promise<void>((resolve) => {
    start = resolve;
  });
  store.graphql.mockImplementationOnce(() => {
    start();
    return new Promise((resolve) => {
      complete = resolve;
    });
  });
  await lookupStarted;
  expect((await store.submit()).status).toBe(409);
  expect(store.graphql).toHaveBeenCalledTimes(3);
  const queuedRun = randomUUID();
  enqueueOrderJob(store.shop, queuedRun, { mode: "generate", count: 1 });
  expect(claimGenerationJob(getShopsInCleanup())).toBeUndefined();
  complete(lookup("customers", [null]));
  expect((await first).status).toBe(303);
  expect(store.statuses()).toEqual(["absent"]);
  expect(claimGenerationJob(getShopsInCleanup())?.runId).toBe(queuedRun);
});

const productId = (number: number) => `gid://shopify/Product/${number}`;

function bulkStore(name: string) {
  const shop = `${name}.myshopify.com`;
  const graphql = vi.fn<AdminApiContext["graphql"]>();
  const operations = () =>
    graphql.mock.calls.map(([query, options]) => {
      const name = /(?:query|mutation) (\w+)/.exec(String(query))?.[1];
      const id = options?.variables?.id;
      return id ? `${name} ${id}` : name;
    });
  return {
    shop,
    graphql,
    operations,
    customers(count: number) {
      const runId = randomUUID();
      for (const row of reserveCustomerRun(shop, runId, count))
        transitionCustomer(row, "completed", customerId(row.position));
      return { runId, kind: "customers" as const };
    },
    orders(ids: number[]) {
      const runId = randomUUID();
      enqueueOrderJob(shop, runId, { mode: "generate", count: ids.length });
      const job = claimGenerationJob()!;
      expect(job.runId).toBe(runId);
      for (const [index, row] of getOrderRun(shop, runId).entries())
        transitionOrder(
          transitionOrder(row, "creating")!,
          "completed",
          orderId(ids[index]),
        );
      finishGenerationJob(job, "completed");
      return { runId, kind: "orders" as const };
    },
    product(id: number) {
      const runId = randomUUID();
      enqueueProductJob(shop, runId, {
        mode: "generate",
        title: "テスト商品",
        price: "1000",
        currencyCode: "JPY",
      });
      const job = claimGenerationJob()!;
      expect(job.runId).toBe(runId);
      transitionProduct(
        getProductRun(shop, runId)!,
        "completed",
        productId(id),
      );
      finishGenerationJob(job, "completed");
      return { runId, kind: "products" as const };
    },
    target(
      { runId, kind }: { runId: string; kind: CleanupKind },
      confirmation = getCleanupPlan(shop, runId, kind)?.confirmation,
    ) {
      return `${kind}:${runId}:${confirmation}`;
    },
    async submit(targets: string[]) {
      vi.mocked(authenticate.admin).mockResolvedValueOnce({
        admin: { graphql },
        session: { shop },
      } as unknown as Awaited<ReturnType<typeof authenticate.admin>>);
      graphql.mockResolvedValueOnce(devStore());
      const body = new URLSearchParams();
      for (const target of targets) body.append("target", target);
      body.append("shop", "untrusted.myshopify.com");
      const request = new Request(
        "https://app.example/app/history?host=example",
        {
          method: "POST",
          body,
        },
      );
      return (await bulkAction({ request } as ActionFunctionArgs)) as Response;
    },
    statuses({ runId, kind }: { runId: string; kind: CleanupKind }) {
      return getCleanupRows(shop, runId, kind).map(
        ({ deletionStatus }) => deletionStatus,
      );
    },
  };
}

const deleted = (key: string, idKey: string, id: string) =>
  Response.json({ data: { [key]: { [idKey]: id, userErrors: [] } } });

test("deletes the selected runs in the order orders, customers, products and looks up customers after their orders", async () => {
  const store = bulkStore("bulk-cleanup");
  const product = store.product(1);
  const customers = store.customers(2);
  const orders = store.orders([1, 2]);
  const untouched = store.customers(1);
  // Selected in display order; deletion follows the dependency order.
  const pending = store.submit([
    store.target(product),
    store.target(customers),
    store.target(orders),
  ]);
  store.graphql
    .mockResolvedValueOnce(
      lookup("orders", [
        { id: orderId(1), test: true },
        { id: orderId(2), test: true },
      ]),
    )
    .mockResolvedValueOnce(deleted("orderDelete", "deletedId", orderId(1)))
    .mockResolvedValueOnce(
      Response.json({
        data: { orderDelete: { deletedId: null, userErrors: [{ code: "x" }] } },
      }),
    )
    .mockResolvedValueOnce(
      lookup("customers", [
        { id: customerId(1), canDelete: true },
        { id: customerId(2), canDelete: false },
      ]),
    )
    .mockResolvedValueOnce(
      deleted("customerDelete", "deletedCustomerId", customerId(1)),
    )
    .mockResolvedValueOnce(lookup("products", [{ id: productId(1) }]))
    .mockResolvedValueOnce(
      deleted("productDelete", "deletedProductId", productId(1)),
    );
  const response = await pending;
  expect(response.status).toBe(200);
  expect(store.operations()).toEqual([
    "DevelopmentStorePlan",
    "CleanupOrders",
    `DeleteGeneratedOrder ${orderId(1)}`,
    `DeleteGeneratedOrder ${orderId(2)}`,
    "CleanupCustomers",
    `DeleteGeneratedCustomer ${customerId(1)}`,
    "CleanupProducts",
    `DeleteGeneratedProduct ${productId(1)}`,
  ]);
  expect(store.statuses(orders)).toEqual(["deleted", "rejected"]);
  expect(store.statuses(customers)).toEqual(["deleted", "blocked"]);
  expect(store.statuses(product)).toEqual(["deleted"]);
  expect(store.statuses(untouched)).toEqual([null]);
  expect(getCleanupPlan(store.shop, product.runId, "products")).toBeUndefined();
});

// Shopify may send customers/redact as soon as a customer is deleted.
test.each(["during", "after"] as const)(
  "drops the runs of a customer redacted %s the deletion and keeps its audit result",
  async (timing) => {
    const store = bulkStore(`redacted-${timing}`);
    const product = store.product(1);
    const customers = store.customers(2);
    const orders = store.orders([1]);
    const redact = (number: number) =>
      redactCustomer(store.shop, {
        customerId: customerId(number),
        email: null,
        orderIds: number === 1 ? [orderId(1)] : [],
      });
    const deleteCustomer = (number: number) => () => {
      if (timing === "during") redact(number);
      return Promise.resolve(
        deleted("customerDelete", "deletedCustomerId", customerId(number)),
      );
    };
    const pending = store.submit(
      [product, customers, orders].map((run) => store.target(run)),
    );
    store.graphql
      .mockResolvedValueOnce(lookup("orders", [{ id: orderId(1), test: true }]))
      .mockResolvedValueOnce(deleted("orderDelete", "deletedId", orderId(1)))
      .mockResolvedValueOnce(
        lookup("customers", [
          { id: customerId(1), canDelete: true },
          { id: customerId(2), canDelete: true },
        ]),
      )
      .mockImplementationOnce(deleteCustomer(1))
      .mockImplementationOnce(deleteCustomer(2))
      .mockResolvedValueOnce(lookup("products", [{ id: productId(1) }]))
      .mockResolvedValueOnce(
        deleted("productDelete", "deletedProductId", productId(1)),
      );
    expect((await pending).status).toBe(200);
    if (timing === "after") [1, 2].forEach(redact);

    expect(getGenerationHistory(store.shop).map(({ runId }) => runId)).toEqual([
      product.runId,
    ]);
    expect(store.statuses(product)).toEqual(["deleted"]);
    expect(
      getAuditLog(new Date(0), store.shop)
        .filter(({ actor, action }) => actor === "user" && action === "delete")
        .map(({ dataType, result }) => [dataType, result])
        .sort(),
    ).toEqual([
      ["customer", "succeeded"],
      ["order", "succeeded"],
    ]);
  },
);

test("keeps a customer that was not deleted in the history when another one is redacted", async () => {
  const store = bulkStore("redacted-partly");
  const customers = store.customers(2);
  const pending = store.submit([store.target(customers)]);
  store.graphql
    .mockResolvedValueOnce(
      lookup("customers", [
        { id: customerId(1), canDelete: true },
        { id: customerId(2), canDelete: false },
      ]),
    )
    .mockImplementationOnce(() => {
      redactCustomer(store.shop, {
        customerId: customerId(1),
        email: null,
        orderIds: [],
      });
      return Promise.resolve(
        deleted("customerDelete", "deletedCustomerId", customerId(1)),
      );
    });
  expect((await pending).status).toBe(200);
  expect(store.statuses(customers)).toEqual(["blocked"]);
  expect(getAuditLog(new Date(0), store.shop)).toContainEqual(
    expect.objectContaining({
      actor: "user",
      action: "delete",
      dataType: "customer",
      result: "partial",
    }),
  );
});

test.each([
  { canDelete: false, status: "blocked", result: "failed" },
  { canDelete: true, status: "deleted", result: "succeeded" },
])(
  "audits only this deletion when a customer was deleted before: $result",
  async ({ canDelete, status, result }) => {
    const store = bulkStore(`audit-again-${result}`);
    const customers = store.customers(2);
    recordDeletion(
      store.shop,
      customers.runId,
      "customers",
      { position: 1, id: customerId(1) },
      "deleted",
    );
    const pending = store.submit([store.target(customers)]);
    store.graphql.mockResolvedValueOnce(
      lookup("customers", [{ id: customerId(2), canDelete }]),
    );
    if (canDelete)
      store.graphql.mockResolvedValueOnce(
        deleted("customerDelete", "deletedCustomerId", customerId(2)),
      );
    expect((await pending).status).toBe(200);
    expect(store.statuses(customers)).toEqual(["deleted", status]);
    expect(
      getAuditLog(new Date(0), store.shop)
        .filter(({ action }) => action === "delete")
        .map(({ dataType, result }) => [dataType, result]),
    ).toEqual([["customer", result]]);
  },
);

test("rejects the whole selection before Shopify data access when any run changed", async () => {
  const store = bulkStore("bulk-stale");
  const customers = store.customers(2);
  const orders = store.orders([3]);
  const confirmed = store.target(customers);
  const [first] = getCleanupRows(store.shop, customers.runId, "customers");
  recordDeletion(store.shop, customers.runId, "customers", first, "absent");
  expect((await store.submit([store.target(orders), confirmed])).status).toBe(
    409,
  );
  expect(
    (
      await store.submit([
        store.target(orders),
        store.target(customers, "0".repeat(64)),
      ])
    ).status,
  ).toBe(409);
  const duplicate = store.target(orders);
  expect((await store.submit([duplicate, duplicate])).status).toBe(409);
  expect((await store.submit([])).status).toBe(400);
  expect((await store.submit(["orders:not-a-run:x"])).status).toBe(400);
  expect(
    (await store.submit(Array.from({ length: 21 }, () => duplicate))).status,
  ).toBe(400);
  const foreign = bulkStore("bulk-foreign");
  expect((await foreign.submit([store.target(orders)])).status).toBe(409);
  expect(
    store.operations().every((name) => name === "DevelopmentStorePlan"),
  ).toBe(true);
  expect(foreign.operations()).toEqual(["DevelopmentStorePlan"]);
  expect(store.statuses(orders)).toEqual([null]);
  expect(store.statuses(customers)).toEqual(["absent", null]);
});

test("does not delete selected runs while a generation job is in progress", async () => {
  const store = bulkStore("bulk-busy");
  const customers = store.customers(1);
  const target = store.target(customers);
  const queued = randomUUID();
  enqueueOrderJob(store.shop, queued, { mode: "generate", count: 1 });
  const job = claimGenerationJob()!;
  expect(job.runId).toBe(queued);
  expect((await store.submit([target])).status).toBe(409);
  expect(getCleanupPlan(store.shop, queued, "orders")).toBeUndefined();
  finishGenerationJob(job, "completed");
  expect(store.operations()).toEqual(["DevelopmentStorePlan"]);
});

test("rejects a stale confirmation when a target's deletion status changed, before any Shopify lookup", async () => {
  const single = setup("status-change-cleanup", "customers");
  const [row] = reserveCustomerRun(single.shop, single.runId, 1);
  transitionCustomer(row, "completed", customerId(1));
  const before = getCleanupPlan(single.shop, single.runId, "customers")!;
  const [target] = getCleanupRows(single.shop, single.runId, "customers");
  recordDeletion(single.shop, single.runId, "customers", target, "unknown");
  const after = getCleanupPlan(single.shop, single.runId, "customers")!;
  // Same target IDs, different deletion status.
  expect(after.ids).toEqual(before.ids);
  expect(after.confirmation).not.toBe(before.confirmation);
  expect((await single.submit(before.confirmation)).status).toBe(409);
  expect(single.graphql).toHaveBeenCalledTimes(1);
  expect(single.statuses()).toEqual(["unknown"]);

  const store = bulkStore("bulk-status-change");
  const orders = store.orders([7]);
  const customers = store.customers(1);
  const confirmedOrders = store.target(orders);
  const confirmedCustomers = store.target(customers);
  const [order] = getCleanupRows(store.shop, orders.runId, "orders");
  recordDeletion(store.shop, orders.runId, "orders", order, "blocked");
  expect(
    (await store.submit([confirmedOrders, confirmedCustomers])).status,
  ).toBe(409);
  expect(store.operations()).toEqual(["DevelopmentStorePlan"]);
  expect(store.statuses(orders)).toEqual(["blocked"]);
  expect(store.statuses(customers)).toEqual([null]);
});

type OrderState = Partial<typeof generatedOrderTable.$inferInsert>;

/** Records orders of the customers with these numbers, in any state. */
function recordOrders(
  shop: string,
  orders: (OrderState & { customer: number })[],
) {
  const runId = randomUUID();
  db.insert(generatedOrderTable)
    .values(
      orders.map(({ customer, ...state }, index) => ({
        shop,
        runId,
        position: index + 1,
        customerId: customerId(customer),
        status: "completed" as const,
        ...state,
      })),
    )
    .run();
  return runId;
}

// Shopify may accept the deletion of a customer that still has test orders.
// The redaction that follows would erase the records needed to delete them.
test.each<[string, OrderState, boolean]>([
  ["created", { orderId: orderId(1) }, true],
  [
    "failed but with an ID",
    { status: "create_failed", orderId: orderId(1) },
    true,
  ],
  ["maybe created", { status: "creating" }, true],
  ["maybe deleted", { orderId: orderId(1), deletionStatus: "unknown" }, true],
  ["not deletable", { orderId: orderId(1), deletionStatus: "blocked" }, true],
  ["refused", { orderId: orderId(1), deletionStatus: "rejected" }, true],
  ["not attempted", { status: "pending" }, false],
  ["not created", { status: "create_failed" }, false],
  ["deleted", { orderId: orderId(1), deletionStatus: "deleted" }, false],
  ["absent", { orderId: orderId(1), deletionStatus: "absent" }, false],
])(
  "keeps a customer from deletion only while an order may remain: %s",
  async (name, state, kept) => {
    const store = bulkStore(`remaining-${name.replaceAll(" ", "-")}`);
    const customers = store.customers(2);
    recordOrders(store.shop, [{ customer: 1, ...state }]);
    const pending = store.submit([store.target(customers)]);
    store.graphql.mockResolvedValueOnce(
      lookup("customers", [
        { id: customerId(1), canDelete: true },
        { id: customerId(2), canDelete: true },
      ]),
    );
    for (const number of kept ? [2] : [1, 2])
      store.graphql.mockResolvedValueOnce(
        deleted("customerDelete", "deletedCustomerId", customerId(number)),
      );
    expect((await pending).status).toBe(200);
    // The other customer is deleted either way.
    expect(store.operations().slice(2)).toEqual(
      (kept ? [2] : [1, 2]).map(
        (number) => `DeleteGeneratedCustomer ${customerId(number)}`,
      ),
    );
    expect(store.statuses(customers)).toEqual([
      kept ? "blocked" : "deleted",
      "deleted",
    ]);
  },
);

test("ignores orders of other stores and customers, and still follows Shopify's refusal", async () => {
  const store = bulkStore("remaining-elsewhere");
  const customers = store.customers(2);
  recordOrders("another-store.myshopify.com", [
    { customer: 1, orderId: orderId(1) },
  ]);
  recordOrders(store.shop, [
    { customer: 3, orderId: orderId(2) },
    // Recorded before the customers of orders were.
    { customer: 1, customerId: null, orderId: orderId(3) },
  ]);
  const pending = store.submit([store.target(customers)]);
  store.graphql
    .mockResolvedValueOnce(
      lookup("customers", [
        { id: customerId(1), canDelete: true },
        { id: customerId(2), canDelete: false },
      ]),
    )
    .mockResolvedValueOnce(
      deleted("customerDelete", "deletedCustomerId", customerId(1)),
    );
  expect((await pending).status).toBe(200);
  expect(store.statuses(customers)).toEqual(["deleted", "blocked"]);
});

test("deletes customers with their orders except those whose order remained, which can be deleted later", async () => {
  const store = bulkStore("remaining-partly");
  const customers = store.customers(2);
  const orders = store.orders([1, 2]);
  for (const number of [1, 2])
    db.update(generatedOrderTable)
      .set({ customerId: customerId(number) })
      .where(
        and(
          eq(generatedOrderTable.shop, store.shop),
          eq(generatedOrderTable.position, number),
        ),
      )
      .run();
  let pending = store.submit([store.target(customers), store.target(orders)]);
  store.graphql
    .mockResolvedValueOnce(
      lookup("orders", [
        { id: orderId(1), test: true },
        { id: orderId(2), test: true },
      ]),
    )
    .mockResolvedValueOnce(deleted("orderDelete", "deletedId", orderId(1)))
    .mockResolvedValueOnce(
      Response.json({
        data: { orderDelete: { deletedId: null, userErrors: [{ code: "x" }] } },
      }),
    )
    .mockResolvedValueOnce(
      lookup("customers", [
        { id: customerId(1), canDelete: true },
        { id: customerId(2), canDelete: true },
      ]),
    )
    .mockResolvedValueOnce(
      deleted("customerDelete", "deletedCustomerId", customerId(1)),
    );
  expect((await pending).status).toBe(200);
  expect(store.statuses(orders)).toEqual(["deleted", "rejected"]);
  expect(store.statuses(customers)).toEqual(["deleted", "blocked"]);

  pending = store.submit([store.target(customers), store.target(orders)]);
  store.graphql
    .mockResolvedValueOnce(lookup("orders", [{ id: orderId(2), test: true }]))
    .mockResolvedValueOnce(deleted("orderDelete", "deletedId", orderId(2)))
    .mockResolvedValueOnce(
      lookup("customers", [{ id: customerId(2), canDelete: true }]),
    )
    .mockResolvedValueOnce(
      deleted("customerDelete", "deletedCustomerId", customerId(2)),
    );
  expect((await pending).status).toBe(200);
  expect(store.statuses(orders)).toEqual(["deleted", "deleted"]);
  expect(store.statuses(customers)).toEqual(["deleted", "deleted"]);
});
