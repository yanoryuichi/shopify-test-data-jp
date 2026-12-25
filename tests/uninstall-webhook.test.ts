import { randomUUID } from "node:crypto";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import { and, eq } from "drizzle-orm";
import type { ActionFunctionArgs } from "react-router";
import { afterAll, beforeEach, expect, test, vi } from "vitest";

import db from "../app/db.server";
import {
  getCustomerBaseEmail,
  getCustomerRun,
  transitionCustomer,
} from "../app/db/generated-customers.server";
import {
  enqueueCustomerJob,
  enqueueOrderJob,
  finishGenerationJob,
  getGenerationJob,
} from "../app/db/generation-jobs.server";
import {
  generatedCustomerTable as customers,
  generationJobTable as jobs,
} from "../app/db/schema";
import { action } from "../app/routes/webhooks.app.uninstalled";
import {
  generateCustomers,
  reconcileCustomerRun,
  summarizeCustomerRun,
} from "../app/services/customer-generation.server";
import { processNextGenerationJob } from "../app/services/generation-worker.server";
import {
  authenticateWebhookOnly,
  unauthenticated,
} from "../app/shopify.server";

const sqlite = vi.hoisted(() => ({ close: () => {} }));
vi.mock("../app/shopify.server", () => ({
  authenticateWebhookOnly: vi.fn(),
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
beforeEach(() => {
  // Each test starts without queued work from another test.
  db.update(jobs).set({ status: "completed" }).run();
});

const baseEmail = "foo@gmail.com";
const customerId = "gid://shopify/Customer/1";

function newShop() {
  return `${randomUUID()}.myshopify.com`;
}

async function uninstall(shop: string, triggeredAt?: string) {
  vi.mocked(authenticateWebhookOnly).mockResolvedValueOnce({
    shop,
    session: undefined,
    topic: "APP_UNINSTALLED",
    webhookId: randomUUID(),
    triggeredAt,
  } as unknown as Awaited<ReturnType<typeof authenticateWebhookOnly>>);
  const url = new URL("/webhooks/app/uninstalled", "https://app.example");
  const response = await action({
    request: new Request(url, { method: "POST" }),
    url,
    context: {},
    params: {},
  } as ActionFunctionArgs);
  expect(response.status).toBe(200);
}

function aliasRun(shop: string) {
  const runId = randomUUID();
  enqueueCustomerJob(shop, runId, { mode: "generate", count: 2, baseEmail });
  return runId;
}

function setJobStatus(
  shop: string,
  runId: string,
  status: "pending" | "running" | "failed",
) {
  db.update(jobs)
    .set({ status })
    .where(and(eq(jobs.shop, shop), eq(jobs.runId, runId)))
    .run();
}

function mockAdmin() {
  const graphql = vi.fn<AdminApiContext["graphql"]>();
  return { admin: { graphql } as AdminApiContext, graphql };
}

test("erases addresses and stops jobs of the uninstalled shop only", async () => {
  const shop = newShop();
  const otherShop = newShop();
  const runningRun = aliasRun(shop);
  setJobStatus(shop, runningRun, "running");
  const running = getGenerationJob(shop, runningRun)!;
  const orderRun = randomUUID();
  enqueueOrderJob(shop, orderRun, { mode: "generate", count: 1 });
  const otherRun = aliasRun(otherShop);

  await uninstall(shop, new Date().toISOString());

  expect(getCustomerBaseEmail(shop, runningRun)).toBeNull();
  expect(getGenerationJob(shop, runningRun)).toMatchObject({
    status: "failed",
    error: "uninstalled",
    baseEmailErased: true,
  });
  expect(getGenerationJob(shop, orderRun)).toMatchObject({
    status: "failed",
    error: "uninstalled",
  });
  expect(getGenerationJob(otherShop, otherRun)).toMatchObject({
    status: "pending",
    error: null,
    baseEmail,
    baseEmailErased: false,
  });

  // The worker that held the job cannot overwrite the stop.
  finishGenerationJob(running, "completed");
  expect(getGenerationJob(shop, runningRun)?.status).toBe("failed");

  // Redeliveries, also without the trigger time, change nothing more.
  await uninstall(shop);
  await uninstall(shop, "not a time");
  expect(getGenerationJob(shop, runningRun)).toMatchObject({
    status: "failed",
    error: "uninstalled",
    baseEmail: null,
    baseEmailErased: true,
  });
  expect(getGenerationJob(otherShop, otherRun)?.baseEmail).toBe(baseEmail);
});

test("leaves runs started after the uninstall to a late redelivery", async () => {
  const shop = newShop();
  const earlierRun = aliasRun(shop);
  const uninstalledAt = new Date(Date.now() - 60_000).toISOString();
  // Created after the reinstall: queuedAt and createdAt are later.
  const laterRun = aliasRun(shop);
  const before = new Date(Date.now() - 120_000);
  db.update(jobs)
    .set({ queuedAt: before })
    .where(and(eq(jobs.shop, shop), eq(jobs.runId, earlierRun)))
    .run();
  db.update(customers)
    .set({ createdAt: before })
    .where(and(eq(customers.shop, shop), eq(customers.runId, earlierRun)))
    .run();

  await uninstall(shop, uninstalledAt);

  expect(getGenerationJob(shop, laterRun)).toMatchObject({
    status: "pending",
    baseEmail,
    baseEmailErased: false,
  });
  expect(getGenerationJob(shop, earlierRun)).toMatchObject({
    status: "failed",
    error: "uninstalled",
    baseEmail: null,
    baseEmailErased: true,
  });
});

test("does not resume an erased run with the example.com address", async () => {
  const shop = newShop();
  const runId = aliasRun(shop);
  const [first] = getCustomerRun(shop, runId);
  transitionCustomer(first, "creating");

  await uninstall(shop, new Date().toISOString());

  enqueueCustomerJob(shop, runId, { mode: "resume" });
  enqueueCustomerJob(shop, runId, { mode: "reconcile" });
  expect(getGenerationJob(shop, runId)).toMatchObject({
    status: "failed",
    error: "uninstalled",
  });
  expect(summarizeCustomerRun(shop, runId)).toMatchObject({
    emailErased: true,
    reconcilable: false,
    pending: 1,
    createUnknown: 1,
  });

  const { admin, graphql } = mockAdmin();
  await generateCustomers(admin, shop, runId);
  await reconcileCustomerRun(admin, shop, runId);
  expect(graphql).not.toHaveBeenCalled();
});

test("still registers addresses of an erased run without searching by email", async () => {
  const shop = newShop();
  const runId = aliasRun(shop);
  const [first, second] = getCustomerRun(shop, runId);
  transitionCustomer(first, "address_failed", customerId);
  transitionCustomer(second, "creating");

  await uninstall(shop, new Date().toISOString());
  expect(summarizeCustomerRun(shop, runId)).toMatchObject({
    emailErased: true,
    retryableAddresses: true,
  });

  enqueueCustomerJob(shop, runId, { mode: "retry-addresses" });
  expect(getGenerationJob(shop, runId)?.status).toBe("pending");

  const { admin, graphql } = mockAdmin();
  vi.mocked(unauthenticated.admin).mockResolvedValueOnce({
    admin,
    session: { shop, isOnline: false },
  } as Awaited<ReturnType<typeof unauthenticated.admin>>);
  graphql
    .mockResolvedValueOnce(
      Response.json({
        data: { shop: { plan: { partnerDevelopment: true } } },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        data: { customers: { pageInfo: { hasNextPage: false } } },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        data: {
          customerAddressCreate: {
            address: { id: "address" },
            userErrors: [],
          },
        },
      }),
    );
  await processNextGenerationJob();

  expect(graphql).toHaveBeenCalledTimes(3);
  expect(String(graphql.mock.calls[2][0])).toContain("customerAddressCreate");
  expect(getGenerationJob(shop, runId)).toMatchObject({
    status: "partial_failed",
    error: "email_erased",
    baseEmail: null,
  });
  expect(getCustomerRun(shop, runId).map((row) => row.status)).toEqual([
    "completed",
    "creating",
  ]);
});

test("sends no further customer request once the job is stopped by an uninstall", async () => {
  const shop = newShop();
  const runId = aliasRun(shop);
  const { admin, graphql } = mockAdmin();
  vi.mocked(unauthenticated.admin).mockResolvedValueOnce({
    admin,
    session: { shop, isOnline: false },
  } as Awaited<ReturnType<typeof unauthenticated.admin>>);
  graphql
    .mockResolvedValueOnce(
      Response.json({
        data: { shop: { plan: { partnerDevelopment: true } } },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        data: { customers: { pageInfo: { hasNextPage: false } } },
      }),
    )
    .mockImplementationOnce(async () => {
      // The webhook arrives while the first customer is being created.
      await uninstall(shop, new Date().toISOString());
      return Response.json({
        data: {
          customerCreate: { customer: { id: customerId }, userErrors: [] },
        },
      });
    });
  await processNextGenerationJob();

  // Neither the address of the first customer nor the second customer.
  expect(graphql).toHaveBeenCalledTimes(3);
  expect(getGenerationJob(shop, runId)).toMatchObject({
    status: "failed",
    error: "uninstalled",
    baseEmail: null,
    baseEmailErased: true,
  });
  // The customer already sent keeps its recorded ID.
  expect(getCustomerRun(shop, runId)).toMatchObject([
    { status: "address_pending", customerId },
    { status: "pending", customerId: null },
  ]);
});
