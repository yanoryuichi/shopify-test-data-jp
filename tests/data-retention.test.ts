import { randomUUID } from "node:crypto";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, expect, test, vi } from "vitest";

import db from "../app/db.server";
import {
  getAuditLog,
  recordAudit,
  recordUserAudit,
} from "../app/db/audit-log.server";
import { getOrderRun } from "../app/db/generated-orders.server";
import { reserveCustomerRun } from "../app/db/generated-customers.server";
import {
  claimGenerationJob,
  enqueueCustomerJob,
  enqueueOrderJob,
  enqueueProductJob,
  finishGenerationJob,
  getGenerationJob,
  inputRetentionMs,
} from "../app/db/generation-jobs.server";
import { eraseExpiredData } from "../app/db/retention.server";
import {
  auditLogTable as auditLog,
  generatedCustomerTable as customers,
  generatedOrderTable as orders,
  generatedProductTable as products,
  generationJobTable as jobs,
  sessionTable as sessions,
} from "../app/db/schema";
import { loader as customersPage } from "../app/routes/app.customers";
import {
  action as deleteHistory,
  loader as historyPage,
} from "../app/routes/app.history";
import { loader as cleanupPage } from "../app/routes/app.history_.cleanup";
import { loader as ordersPage } from "../app/routes/app.orders";
import { loader as historyDetails } from "../app/routes/app.history_.details";
import { action as searchOrderCustomers } from "../app/routes/app.orders_.customers";
import { action as searchSource } from "../app/routes/app.orders_.source";
import {
  action as changeRegistration,
  loader as testCustomers,
} from "../app/routes/app.test-customers";
import { action as searchTestCustomers } from "../app/routes/app.test-customers_.search";
import { logPathsOnly, logServerError } from "../app/server-log.server";
import { getCleanupPlan } from "../app/services/generated-data-cleanup.server";
import { processNextGenerationJob } from "../app/services/generation-worker.server";
import { describeRunJob } from "../app/services/run-details.server";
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
afterAll(() => sqlite.close());

const shop = "retention.myshopify.com";
const customerGid = "gid://shopify/Customer/4242";
const orderGid = "gid://shopify/Order/5151";
const graphql = vi.fn<AdminApiContext["graphql"]>();
const admin = developmentStoreAdmin({ graphql } as unknown as AdminApiContext);

beforeEach(() => {
  for (const table of [jobs, orders, customers, products, sessions, auditLog])
    db.delete(table).run();
  db.insert(sessions)
    .values({ id: shop, shop, state: "", accessToken: "token" })
    .run();
  vi.resetAllMocks();
  vi.mocked(unauthenticated.admin).mockResolvedValue({
    admin,
    session: { shop, isOnline: false },
  } as Awaited<ReturnType<typeof unauthenticated.admin>>);
  vi.mocked(authenticate.admin).mockResolvedValue({
    admin,
    session: { shop },
    sessionToken: { sub: "77" },
  } as unknown as Awaited<ReturnType<typeof authenticate.admin>>);
});

const longAgo = () => new Date(Date.now() - inputRetentionMs - 1000);
const setJob = (runId: string, values: Partial<typeof jobs.$inferInsert>) =>
  db.update(jobs).set(values).where(eq(jobs.runId, runId)).run();

/** An order run of two orders, the first of them made. */
function orderRun(values: Partial<typeof jobs.$inferInsert> = {}) {
  const runId = randomUUID();
  enqueueOrderJob(shop, runId, {
    mode: "generate",
    count: 2,
    sourceOrderId: "gid://shopify/Order/1",
    sourceCustomerId: "gid://shopify/Customer/1",
    lineItems: [{ variantId: "gid://shopify/ProductVariant/1", quantity: 1 }],
    lineItemSource: "duplicate",
    note: "secret memo",
    customAttributes: [{ key: "k", value: "secret attribute" }],
    tags: ["secret tag"],
    metafields: [
      {
        namespace: "n",
        key: "k",
        type: "single_line_text_field",
        value: "secret field",
      },
    ],
  });
  const [first] = getOrderRun(shop, runId);
  db.update(orders)
    .set({ status: "completed", orderId: orderGid, customerId: customerGid })
    .where(eq(orders.position, first.position))
    .run();
  setJob(runId, { status: "failed", error: "throttled", ...values });
  return runId;
}

test("erases the inputs of a run 30 days after it last ran", () => {
  const runId = orderRun();
  const { queuedAt } = getGenerationJob(shop, runId)!;
  // Ran again after it was queued.
  const lastRunAt = new Date(queuedAt.getTime() + 60_000);
  setJob(runId, { lastRunAt });
  const expiry = lastRunAt.getTime() + inputRetentionMs;

  eraseExpiredData(new Date(expiry - 1));
  expect(getGenerationJob(shop, runId)).toMatchObject({
    note: "secret memo",
    customAttributesErased: false,
  });

  const plan = getCleanupPlan(shop, runId, "orders");
  eraseExpiredData(new Date(expiry));
  const job = getGenerationJob(shop, runId)!;
  expect(JSON.stringify(job)).not.toMatch(/secret|Order\/1"|Customer\/1"/);
  expect(job).toMatchObject({
    customAttributesErased: true,
    error: "throttled",
    lineItems: [{ quantity: 1 }],
  });
  // The history and the deletion of what was made stay.
  expect(getOrderRun(shop, runId)).toHaveLength(2);
  expect(getCleanupPlan(shop, runId, "orders")).toEqual(plan);
  expect(describeRunJob(job)).toMatchObject({ customAttributesErased: true });
});

test("counts from the queueing for runs recorded before the last run was", () => {
  const expired = orderRun({ queuedAt: longAgo(), lastRunAt: null });
  const recent = orderRun({ lastRunAt: null });
  const requeued = orderRun({ lastRunAt: longAgo() });
  eraseExpiredData();
  expect(getGenerationJob(shop, expired)?.note).toBeNull();
  expect(getGenerationJob(shop, recent)?.note).toBe("secret memo");
  expect(getGenerationJob(shop, requeued)?.note).toBe("secret memo");
});

test("records when a run starts and ends", () => {
  const runId = orderRun({ status: "pending", queuedAt: longAgo() });
  const job = claimGenerationJob()!;
  expect(job.lastRunAt!.getTime()).toBeGreaterThan(Date.now() - 5000);
  // A run in progress keeps the inputs it works with.
  eraseExpiredData();
  expect(getGenerationJob(shop, runId)?.note).toBe("secret memo");
  setJob(runId, { lastRunAt: longAgo() });
  finishGenerationJob(job, "partial_failed");
  expect(getGenerationJob(shop, runId)!.lastRunAt!.getTime()).toBeGreaterThan(
    Date.now() - 5000,
  );
});

test("does not restart a run, or its period, once its inputs expired", () => {
  // Not yet erased: the server was stopped until now.
  const runId = orderRun({ queuedAt: longAgo() });
  enqueueOrderJob(shop, runId, { mode: "resume" });
  expect(getGenerationJob(shop, runId)).toMatchObject({
    status: "failed",
    note: null,
    customAttributesErased: true,
  });

  const customerRun = randomUUID();
  enqueueCustomerJob(shop, customerRun, {
    mode: "generate",
    count: 1,
    baseEmail: "foo@gmail.com",
  });
  setJob(customerRun, {
    status: "failed",
    error: "throttled",
    queuedAt: longAgo(),
  });
  enqueueCustomerJob(shop, customerRun, { mode: "resume" });
  expect(getGenerationJob(shop, customerRun)).toMatchObject({
    status: "failed",
    baseEmail: null,
    baseEmailErased: true,
    // How the emails were made stays for display.
    emailSource: "alias",
  });
});

test("resumes a run without copied inputs after the period", () => {
  const runId = orderRun({
    queuedAt: longAgo(),
    note: null,
    tags: null,
    metafields: null,
    customAttributes: null,
  });
  enqueueOrderJob(shop, runId, { mode: "resume" });
  expect(getGenerationJob(shop, runId)).toMatchObject({
    status: "pending",
    sourceOrderId: null,
    sourceCustomerId: null,
    customAttributesErased: false,
  });
});

const pendingRestore = {
  customerId: customerGid,
  addressId: "gid://shopify/MailingAddress/1",
  restored: false,
};

test.each(["interrupted", "resumed"])(
  "still puts addresses back without the inputs (%s)",
  async (how) => {
    const runId = orderRun({
      status: how === "interrupted" ? "pending" : "failed",
      queuedAt: longAgo(),
      shippingAddress: "generated",
      restoreAddress: [
        pendingRestore,
        { ...pendingRestore, customerId: "done", restored: true },
      ],
    });
    eraseExpiredData();
    expect(getGenerationJob(shop, runId)?.restoreAddress).toEqual([
      pendingRestore,
    ]);
    if (how === "resumed") enqueueOrderJob(shop, runId, { mode: "resume" });

    graphql.mockImplementation(async (query) => {
      expect(String(query)).toContain("customerUpdateDefaultAddress");
      return Response.json({
        data: {
          customerUpdateDefaultAddress: {
            customer: { defaultAddress: { id: pendingRestore.addressId } },
            userErrors: [],
          },
        },
      });
    });
    expect(await processNextGenerationJob()).toBe(true);

    expect(graphql).toHaveBeenCalledTimes(1);
    expect(getGenerationJob(shop, runId)).toMatchObject({
      status: "partial_failed",
      error: "inputs_erased",
      restoreAddress: [{ ...pendingRestore, restored: true }],
    });
    // Nothing is left to do, so it cannot be resumed again.
    enqueueOrderJob(shop, runId, { mode: "resume" });
    expect(getGenerationJob(shop, runId)?.status).toBe("partial_failed");
    expect(getAuditLog(new Date(0))).toMatchObject([
      { actor: "system", action: "generate", result: "partial" },
      { actor: "system", action: "erase", dataType: "run_input" },
    ]);
  },
);

test("keeps the audit log for 90 days", () => {
  const at = new Date();
  recordAudit({
    shop,
    at,
    actor: "operator",
    action: "disclose",
    dataType: "data_request",
  });
  const expiry = at.getTime() + 90 * 24 * 60 * 60_000;
  eraseExpiredData(new Date(expiry - 1));
  expect(getAuditLog(new Date(0))).toHaveLength(1);
  eraseExpiredData(new Date(expiry));
  expect(getAuditLog(new Date(0))).toEqual([]);
});

test("filters the audit log by time and store", () => {
  for (const name of [shop, "other.myshopify.com"])
    recordUserAudit({ session: { shop: name } }, "view", "order");
  expect(getAuditLog(new Date(0))).toHaveLength(2);
  expect(getAuditLog(new Date(0), shop)).toMatchObject([
    { shop, actorId: null },
  ]);
  expect(getAuditLog(new Date(Date.now() + 1000))).toEqual([]);
});

type Handler = (args: { request: Request; url: URL }) => Promise<unknown>;
/** Calls a route with input that claims another store and user. */
function call(handler: unknown, input: Record<string, string>, query = "") {
  const url = new URL(
    `https://test.example/app?shop=claimed.myshopify.com&sub=1${query}`,
  );
  const request = new Request(
    url,
    query
      ? {}
      : {
          method: "POST",
          body: new URLSearchParams({
            shop: "claimed",
            actorId: "1",
            ...input,
          }),
        },
  );
  return (handler as Handler)({ request, url });
}

test("records who searched, viewed and changed what, but none of the data", async () => {
  const [row] = reserveCustomerRun(shop, randomUUID(), 1);
  db.update(customers)
    .set({ status: "completed", customerId: customerGid })
    .run();
  const customer = {
    id: customerGid,
    firstName: "花子",
    lastName: "山田",
    displayName: "花子 山田",
    defaultEmailAddress: { emailAddress: "hanako@example.com" },
  };
  graphql.mockImplementation(async (query) => {
    const operation = String(query);
    if (operation.includes("DuplicateSourceSearch"))
      throw new Error("hanako@example.com");
    if (operation.includes("query StoreCustomer("))
      return Response.json({ data: { customer: { id: customerGid } } });
    if (operation.includes("customers("))
      return Response.json({
        data: {
          customers: {
            nodes: [customer],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      });
    return Response.json({ data: { nodes: [customer] } });
  });

  await call(searchTestCustomers, { term: "hanako" });
  await call(searchOrderCustomers, { term: "hanako", filter: "target" });
  await call(searchSource, { orderNumber: "#1001" });
  await call(historyDetails, {}, `&runId=${row.runId}&kind=customers&labels=1`);
  // The IDs are sent without names too, as when polling.
  await call(historyDetails, {}, `&runId=${row.runId}&kind=customers`);
  const id = "gid://shopify/Customer/4343";
  graphql.mockResolvedValueOnce(Response.json({ data: { customer: { id } } }));
  await call(changeRegistration, {
    intent: "register",
    confirmed: "true",
    customerId: id,
  });
  await call(testCustomers, {}, "&page=1");
  await call(changeRegistration, { intent: "unregister", customerId: id });
  await call(deleteHistory, {
    target: `customers:${row.runId}:${"0".repeat(64)}`,
  });

  const entries = getAuditLog(new Date(0)).reverse();
  expect(
    entries.map(({ action, dataType, result }) =>
      [action, dataType, result].join(" "),
    ),
  ).toEqual([
    "search customer succeeded",
    "search customer succeeded",
    "search order failed",
    "view customer succeeded",
    "view customer succeeded",
    "register customer succeeded",
    "view customer succeeded",
    "unregister customer succeeded",
    // The confirmation did not match, so nothing was deleted.
    "delete customer failed",
  ]);
  for (const entry of entries)
    expect(entry).toMatchObject({ shop, actor: "user", actorId: "77" });
  expect(JSON.stringify(entries)).not.toMatch(
    /hanako|花子|山田|1001|gid:|4242|4343|claimed|token/,
  );
});

test("records views of the app's own records, but not of counts alone", async () => {
  const audited = () => {
    const entries = getAuditLog(new Date(0));
    db.delete(auditLog).run();
    expect(JSON.stringify(entries)).not.toMatch(/secret|gid:/);
    return entries.map(({ action, dataType }) => `${action} ${dataType}`);
  };
  const details = (runId: string, kind: string) =>
    call(historyDetails, {}, `&runId=${runId}&kind=${kind}&labels=0`);

  // A run in progress reads no names: its orders and inputs are recorded here.
  const order = orderRun({ status: "running" });
  expect(JSON.stringify(await details(order, "orders"))).toMatch(
    /secret memo.*/,
  );
  expect(audited()).toEqual(["view order"]);
  await call(ordersPage, {}, `&runId=${order}`);
  expect(audited()).toEqual(["view order"]);
  await call(cleanupPage, {}, `&runId=${order}&kind=orders`);
  expect(audited()).toEqual(["view order"]);
  // Only inputs, before the first order is made.
  db.update(orders).set({ orderId: null }).run();
  await details(order, "orders");
  expect(audited()).toEqual(["view order"]);
  // Neither IDs nor inputs are left.
  setJob(order, {
    note: null,
    customAttributes: null,
    tags: null,
    metafields: null,
  });
  await details(order, "orders");
  await call(ordersPage, {}, `&runId=${order}`);
  expect(audited()).toEqual([]);

  const customer = randomUUID();
  enqueueCustomerJob(shop, customer, { mode: "generate", count: 1 });
  await details(customer, "customers");
  await call(customersPage, {}, `&runId=${customer}`);
  expect(audited()).toEqual([]);
  db.update(customers).set({ customerId: customerGid }).run();
  await details(customer, "customers");
  await call(customersPage, {}, `&runId=${customer}`);
  await call(cleanupPage, {}, `&runId=${customer}&kind=customers`);
  expect(audited()).toEqual(Array(3).fill("view customer"));

  // The list of the history shows counts, and products are no customer data.
  await call(historyPage, {}, "&page=1");
  const product = randomUUID();
  setJob(customer, { status: "completed" });
  enqueueProductJob(shop, product, {
    mode: "generate",
    title: "t",
    price: "1",
    currencyCode: "JPY",
  });
  db.update(products).set({ productId: "gid://shopify/Product/1" }).run();
  await details(product, "products");
  await call(cleanupPage, {}, `&runId=${product}&kind=products`);
  expect(audited()).toEqual([]);
});

test("logs the place of an error without its message", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  logServerError(new TypeError("hanako@example.com\nsecond line"));
  logServerError("hanako@example.com");
  const logged = error.mock.calls.flat().join("\n");
  expect(logged).toContain("TypeError");
  expect(logged).toContain("data-retention.test");
  expect(logged).not.toMatch(/hanako|second line/);
});

test("logs requests without their query, which may hold a session token", async () => {
  const { createRequire } = await import("node:module");
  const morgan = createRequire(import.meta.url)("morgan") as {
    url: (request: { originalUrl: string }) => string;
  };
  logPathsOnly();
  expect(morgan.url({ originalUrl: "/app?id_token=secret&shop=a" })).toBe(
    "/app",
  );
});
