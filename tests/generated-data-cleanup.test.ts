import { randomUUID } from "node:crypto";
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
  getGeneratedCustomerIds,
  reserveCustomerRun,
  transitionCustomer,
} from "../app/db/generated-customers.server";
import {
  getCleanupRows,
  type CleanupKind,
} from "../app/db/generated-data-cleanup.server";
import {
  getOrderRun,
  transitionOrder,
} from "../app/db/generated-orders.server";
import {
  claimGenerationJob,
  enqueueOrderJob,
  finishGenerationJob,
} from "../app/db/generation-jobs.server";
import Cleanup, { action, loader } from "../app/routes/app.history_.cleanup";
import {
  getCleanupPlan,
  getShopsInCleanup,
} from "../app/services/generated-data-cleanup.server";
import { getGenerationHistory } from "../app/services/generation-history.server";
import { authenticate } from "../app/shopify.server";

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
  const setAuth = () =>
    vi.mocked(authenticate.admin).mockResolvedValueOnce({
      admin: { graphql },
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
      setAuth();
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
      setAuth();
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
