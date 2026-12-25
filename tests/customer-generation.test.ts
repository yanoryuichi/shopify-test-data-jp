import { randomUUID } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createStaticHandler,
  createStaticRouter,
  StaticRouterProvider,
  type ActionFunctionArgs,
} from "react-router";
import { afterAll, expect, test, vi } from "vitest";
import * as v from "valibot";

import {
  customerBaseEmailSchema,
  customerCountSchema,
  customerRunEmail,
} from "../app/customer-generation";
import { recordDeletion } from "../app/db/generated-data-cleanup.server";
import {
  getCustomerBaseEmail,
  getCustomerRun,
  reserveCustomerRun,
  transitionCustomer,
} from "../app/db/generated-customers.server";
import {
  claimGenerationJob,
  enqueueCustomerJob,
  getGenerationJob,
  recoverRunningJobs,
} from "../app/db/generation-jobs.server";
import Customers, { action, loader } from "../app/routes/app.customers";
import {
  generateCustomers,
  retryCustomerAddresses,
  summarizeCustomerRun,
} from "../app/services/customer-generation.server";
import { processNextGenerationJob } from "../app/services/generation-worker.server";
import { describeRunJob } from "../app/services/run-details.server";
import { RunConditionRows } from "../app/components/run-conditions";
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

const shop = "test-shop.myshopify.com";
const customerId = "gid://shopify/Customer/1";
const devStore = () =>
  Response.json({ data: { shop: { plan: { partnerDevelopment: true } } } });
const customerAccess = () =>
  Response.json({ data: { customers: { pageInfo: { hasNextPage: false } } } });

function mockOfflineAdmin(admin: AdminApiContext, store = shop) {
  vi.mocked(unauthenticated.admin).mockResolvedValueOnce({
    admin,
    session: { shop: store, isOnline: false },
  } as Awaited<ReturnType<typeof unauthenticated.admin>>);
}

function result(mutation: string, payload: object) {
  return Response.json({ data: { [mutation]: payload } });
}

function createCustomer(id = customerId) {
  return result("customerCreate", { customer: { id }, userErrors: [] });
}

function createAddress() {
  return result("customerAddressCreate", {
    address: { id: "address" },
    userErrors: [],
  });
}

function mockAdmin() {
  const graphql = vi.fn<AdminApiContext["graphql"]>();
  return { admin: { graphql } as AdminApiContext, graphql };
}

test("validates the generation count on the server", () => {
  expect(v.parse(customerCountSchema, "1")).toBe(1);
  expect(v.parse(customerCountSchema, "10")).toBe(10);
  for (const input of [null, "", "0", "11", "1.5", "1e1", "9".repeat(32)]) {
    expect(v.safeParse(customerCountSchema, input).success).toBe(false);
  }
});

test("preserves existing sessions and generated IDs when adding the queue", () => {
  const connection = new Database(":memory:");
  try {
    const db = drizzle(connection);
    const journal = JSON.parse(
      readFileSync("drizzle/meta/_journal.json", "utf8"),
    );
    connection.exec(readFileSync("drizzle/0000_create_session.sql", "utf8"));
    connection.exec(
      readFileSync("drizzle/0001_generated_customers.sql", "utf8"),
    );
    connection.exec(`
      CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric);
      INSERT INTO session (id, shop, state, isOnline, accessToken)
        VALUES ('existing-session', 'test-shop.myshopify.com', '', 0, 'test');
      INSERT INTO generated_customer (shop, runId, position, createdAt, customerId, status)
        VALUES ('test-shop.myshopify.com', 'old-run', 1, 1, 'gid://shopify/Customer/1', 'completed');
    `);
    const markApplied = connection.prepare(
      "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
    );
    for (const migration of journal.entries.slice(0, 2)) {
      markApplied.run("previous", migration.when);
    }
    migrate(db, { migrationsFolder: "drizzle" });
    migrate(db, { migrationsFolder: "drizzle" });
    expect(connection.prepare("SELECT id FROM session").pluck().get()).toBe(
      "existing-session",
    );
    expect(
      connection
        .prepare("SELECT customerId FROM generated_customer")
        .pluck()
        .get(),
    ).toBe(customerId);
    expect(
      connection.prepare("SELECT count(*) FROM generation_job").pluck().get(),
    ).toBe(0);
  } finally {
    connection.close();
  }
});

test("uses only the authenticated shop and rejects out-of-range counts at the route", async () => {
  const { admin, graphql } = mockAdmin();
  const runId = randomUUID();
  vi.mocked(authenticate.admin).mockResolvedValue({
    admin,
    session: { shop },
  } as Awaited<ReturnType<typeof authenticate.admin>>);

  function submit(count: string) {
    const url = new URL(
      "/app/customers?shop=other-shop.myshopify.com",
      "https://app.example",
    );
    const request = new Request(url, {
      method: "POST",
      body: new URLSearchParams({ intent: "generate", runId, count }),
    });
    return action({
      request,
      url,
      context: {},
      params: {},
    } as ActionFunctionArgs);
  }

  graphql.mockResolvedValueOnce(devStore());
  expect((await submit("11")).status).toBe(400);
  expect(graphql).toHaveBeenCalledTimes(1);
  expect(getCustomerRun(shop, runId)).toEqual([]);

  graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(customerAccess());
  const response = await submit("1");
  expect(response.status).toBe(303);
  expect(response.headers.get("Location")).toContain(`runId=${runId}`);
  expect(graphql).toHaveBeenCalledTimes(3);
  expect(getGenerationJob(shop, runId)?.status).toBe("pending");
  expect(getGenerationJob("other-shop.myshopify.com", runId)).toBeUndefined();
  expect(getCustomerRun(shop, runId)).toHaveLength(1);
  expect(getCustomerRun("other-shop.myshopify.com", runId)).toEqual([]);

  // Reading the page checks the store too.
  vi.mocked(authenticate.admin).mockResolvedValue({
    admin: developmentStoreAdmin(admin),
    session: { shop },
  } as Awaited<ReturnType<typeof authenticate.admin>>);
  const poll = (url: string) =>
    loader({ request: new Request(url) } as Parameters<typeof loader>[0]);
  const location = new URL(
    response.headers.get("Location")!,
    "https://app.example",
  ).href;
  const polled = (await poll(location)).data;
  expect(polled.result).toMatchObject({
    completed: 0,
    pending: 1,
  });
  // The confirmed method is shown with the result.
  expect(polled.conditions).toEqual({
    kind: "customers",
    emailSource: "example",
  });
  vi.mocked(authenticate.admin).mockResolvedValueOnce({
    admin: developmentStoreAdmin(admin),
    session: { shop: "other-shop.myshopify.com" },
  } as Awaited<ReturnType<typeof authenticate.admin>>);
  expect((await poll(location)).data.result).toBeNull();

  mockOfflineAdmin(admin);
  graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(customerAccess())
    .mockResolvedValueOnce(createCustomer())
    .mockResolvedValueOnce(createAddress());
  expect(await processNextGenerationJob()).toBe(true);
  expect(getGenerationJob(shop, runId)?.status).toBe("completed");
  expect((await poll(location)).data.result).toMatchObject({
    completed: 1,
    total: 1,
  });

  // The accepted run replaces the form with its result.
  const handler = createStaticHandler([
    { path: "/app/customers", Component: Customers, loader },
  ]);
  const render = async (url: string) => {
    const context = await handler.query(new Request(url));
    if (context instanceof Response)
      throw new Error("Expected the customers route to render");
    return renderToStaticMarkup(
      createElement(StaticRouterProvider, {
        router: createStaticRouter(handler.dataRoutes, context),
        context,
        hydrate: false,
      }),
    );
  };
  const resultMarkup = await render(location);
  expect(resultMarkup).toContain("顧客の生成が完了しました");
  expect(resultMarkup).toContain("住所登録済み");
  expect(resultMarkup).not.toContain("内容を確認");
  const formMarkup = await render("https://app.example/app/customers");
  expect(formMarkup).toContain("内容を確認");
  expect(formMarkup).not.toContain("顧客の生成が完了しました");
});

test("blocks customer creation before writing when the SDK reports missing protected customer data access", async () => {
  const { admin, graphql } = mockAdmin();
  const runId = randomUUID();
  vi.mocked(authenticate.admin).mockResolvedValue({
    admin,
    session: { shop },
  } as Awaited<ReturnType<typeof authenticate.admin>>);
  graphql
    .mockResolvedValueOnce(
      Response.json({ data: { shop: { plan: { partnerDevelopment: true } } } }),
    )
    .mockRejectedValueOnce(
      Object.assign(
        new Error("This app is not approved to access the Customer object."),
        {
          body: {
            errors: {
              graphQLErrors: [{ extensions: { code: "ACCESS_DENIED" } }],
            },
          },
        },
      ),
    );

  const url = new URL("/app/customers", "https://app.example");
  const request = new Request(url, {
    method: "POST",
    body: new URLSearchParams({ intent: "generate", runId, count: "1" }),
  });
  const response = await action({
    request,
    url,
    context: {},
    params: {},
  } as ActionFunctionArgs);

  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({
    message: expect.stringContaining("保護対象顧客データ"),
  });
  expect(graphql).toHaveBeenCalledTimes(2);
  expect(graphql).toHaveBeenLastCalledWith(
    expect.stringContaining("query CustomerGenerationAccess"),
    { tries: 1, signal: expect.any(AbortSignal) },
  );
  expect(getCustomerRun(shop, runId)).toEqual([]);
});

test("generates ten distinct customers and records their IDs without double submitting", async () => {
  const { admin, graphql } = mockAdmin();
  const runId = randomUUID();
  let nextId = 0;
  graphql.mockImplementation(async (query) =>
    String(query).includes("GenerateTestCustomer")
      ? createCustomer(`gid://shopify/Customer/${++nextId}`)
      : createAddress(),
  );

  enqueueCustomerJob(shop, runId, { mode: "generate", count: 10 });
  enqueueCustomerJob(shop, runId, { mode: "generate", count: 1 });
  await Promise.all([
    generateCustomers(admin, shop, runId),
    generateCustomers(admin, shop, runId),
  ]);
  await generateCustomers(admin, shop, runId);
  // Drain this job before the other worker tests.
  mockOfflineAdmin(admin);
  graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(customerAccess());
  await processNextGenerationJob();

  expect(graphql).toHaveBeenCalledTimes(22);
  const inputs = graphql.mock.calls
    .filter(([query]) => String(query).includes("GenerateTestCustomer"))
    .map(([, options]) => options?.variables?.input);
  expect(inputs.map((input) => input?.email)).toEqual(
    Array.from(
      { length: 10 },
      (_, index) => `tdjp-${runId}-${index + 1}@example.com`,
    ),
  );
  for (const input of inputs) {
    expect(input).toMatchObject({
      firstName: expect.any(String),
      lastName: expect.any(String),
      tags: expect.arrayContaining(["testdata-jp"]),
    });
    expect(input).not.toHaveProperty("phone");
    expect(input).not.toHaveProperty("emailMarketingConsent");
  }
  expect(summarizeCustomerRun(shop, runId)).toMatchObject({
    total: 10,
    completed: 10,
  });
  expect(getCustomerRun(shop, runId).at(-1)?.customerId).toBe(
    "gid://shopify/Customer/10",
  );
});

test("retries only rejected addresses using the recorded customer in the same store", async () => {
  const { admin, graphql } = mockAdmin();
  const runId = randomUUID();
  graphql
    .mockResolvedValueOnce(createCustomer())
    .mockResolvedValueOnce(
      result("customerAddressCreate", {
        address: null,
        userErrors: [{ field: ["address"] }],
      }),
    )
    .mockResolvedValueOnce(createAddress());

  reserveCustomerRun(shop, runId, 1);
  await generateCustomers(admin, shop, runId);
  expect(summarizeCustomerRun(shop, runId)).toMatchObject({ addressFailed: 1 });
  expect(getCustomerRun(shop, runId)[0].customerId).toBe(customerId);

  await retryCustomerAddresses(admin, "other-shop.myshopify.com", runId);
  expect(graphql).toHaveBeenCalledTimes(2);

  await retryCustomerAddresses(admin, shop, runId);
  await retryCustomerAddresses(admin, shop, runId);
  expect(graphql).toHaveBeenCalledTimes(3);
  expect(graphql).toHaveBeenLastCalledWith(
    expect.stringContaining("customerAddressCreate"),
    {
      tries: 1,
      signal: expect.any(AbortSignal),
      variables: {
        customerId,
        address: {
          countryCode: "JP",
          province: "東京都",
          city: "新宿区",
          zip: "160-0023",
          address1: "西新宿（テスト用・配送不可）",
        },
      },
    },
  );
  expect(summarizeCustomerRun(shop, runId)).toMatchObject({ completed: 1 });
});

test("records unknown writes separately and does not repeat them", async () => {
  const { admin, graphql } = mockAdmin();
  const runId = randomUUID();
  graphql
    .mockRejectedValueOnce(new Error("connection closed before the response"))
    .mockResolvedValueOnce(
      result("customerCreate", {
        customer: null,
        userErrors: [{ field: ["email"] }],
      }),
    )
    .mockResolvedValueOnce(createCustomer())
    .mockRejectedValueOnce(new Error("connection closed before the response"));

  reserveCustomerRun(shop, runId, 3);
  await generateCustomers(admin, shop, runId);
  await generateCustomers(admin, shop, runId);
  await retryCustomerAddresses(admin, shop, runId);
  expect(graphql).toHaveBeenCalledTimes(4);
  expect(summarizeCustomerRun(shop, runId)).toMatchObject({
    addressFailed: 0,
    addressUnknown: 1,
    createFailed: 1,
    createUnknown: 1,
  });
});

test("recovers a claimed job and reconciles an interrupted write without creating it twice", async () => {
  const { admin, graphql } = mockAdmin();
  const runId = randomUUID();
  enqueueCustomerJob(shop, runId, { mode: "generate", count: 2 });
  expect(claimGenerationJob()?.runId).toBe(runId);
  expect(claimGenerationJob()).toBeUndefined();
  const [interrupted] = getCustomerRun(shop, runId);
  transitionCustomer(interrupted, "creating");
  recoverRunningJobs();
  expect(getGenerationJob(shop, runId)?.status).toBe("pending");

  mockOfflineAdmin(admin);
  const tag = `testdata-jp-${runId}-1`;
  graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(customerAccess())
    .mockResolvedValueOnce(
      Response.json({
        data: {
          customers: {
            nodes: [
              {
                id: customerId,
                tags: [tag],
                defaultEmailAddress: {
                  emailAddress: `tdjp-${runId}-1@example.com`,
                },
                defaultAddress: null,
              },
            ],
            pageInfo: { hasNextPage: false },
          },
        },
      }),
    )
    .mockResolvedValueOnce(createAddress())
    .mockResolvedValueOnce(createCustomer("gid://shopify/Customer/2"))
    .mockResolvedValueOnce(createAddress());
  await processNextGenerationJob();
  const creates = graphql.mock.calls.filter(([query]) =>
    String(query).includes("GenerateTestCustomer"),
  );
  expect(creates).toHaveLength(1);
  expect(creates[0][1]?.variables?.input?.tags).toContain(
    `testdata-jp-${runId}-2`,
  );
  expect(getGenerationJob(shop, runId)?.status).toBe("completed");
  expect(getCustomerRun(shop, runId)[0].customerId).toBe(customerId);
});

test("a failed offline session leaves pending items untouched and supports an authenticated resume", async () => {
  const { admin, graphql } = mockAdmin();
  const runId = randomUUID();
  enqueueCustomerJob(shop, runId, { mode: "generate", count: 1 });
  mockOfflineAdmin(admin, "different-shop.myshopify.com");
  await processNextGenerationJob();
  expect(getGenerationJob(shop, runId)).toMatchObject({
    status: "failed",
    error: "session",
  });
  expect(getCustomerRun(shop, runId)[0].status).toBe("pending");
  expect(graphql).not.toHaveBeenCalled();

  enqueueCustomerJob(shop, runId, { mode: "resume" });
  mockOfflineAdmin(admin);
  graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(customerAccess())
    .mockResolvedValueOnce(createCustomer())
    .mockResolvedValueOnce(createAddress());
  await processNextGenerationJob();
  expect(getGenerationJob(shop, runId)).toMatchObject({
    status: "completed",
    error: null,
  });
});

test("a missing search result leaves an ambiguous write untouched on retry", async () => {
  const { admin, graphql } = mockAdmin();
  const runId = randomUUID();
  const emptySearch = () =>
    Response.json({
      data: { customers: { nodes: [], pageInfo: { hasNextPage: false } } },
    });
  enqueueCustomerJob(shop, runId, { mode: "generate", count: 1 });
  mockOfflineAdmin(admin);
  graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(customerAccess())
    .mockRejectedValueOnce(new Error("disconnected"))
    .mockResolvedValueOnce(emptySearch());
  await processNextGenerationJob();
  expect(getGenerationJob(shop, runId)?.status).toBe("failed");

  enqueueCustomerJob(shop, runId, { mode: "reconcile" });
  mockOfflineAdmin(admin);
  graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(customerAccess())
    .mockResolvedValueOnce(emptySearch());
  await processNextGenerationJob();
  expect(summarizeCustomerRun(shop, runId).createUnknown).toBe(1);
  expect(
    graphql.mock.calls.filter(([query]) =>
      String(query).includes("GenerateTestCustomer"),
    ),
  ).toHaveLength(1);
});

test("resumes a throttled operation from its last confirmed checkpoint", async () => {
  const { admin, graphql } = mockAdmin();
  const runId = randomUUID();
  enqueueCustomerJob(shop, runId, { mode: "generate", count: 1 });
  mockOfflineAdmin(admin);
  graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(customerAccess())
    .mockResolvedValueOnce(createCustomer())
    .mockRejectedValueOnce({
      body: {
        errors: { graphQLErrors: [{ extensions: { code: "THROTTLED" } }] },
      },
    });
  await processNextGenerationJob();
  expect(getGenerationJob(shop, runId)).toMatchObject({
    status: "failed",
    error: "throttled",
  });
  expect(getCustomerRun(shop, runId)[0]).toMatchObject({
    status: "address_pending",
    customerId,
  });

  enqueueCustomerJob(shop, runId, { mode: "resume" });
  mockOfflineAdmin(admin);
  graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(customerAccess())
    .mockResolvedValueOnce(createAddress());
  await processNextGenerationJob();
  expect(getGenerationJob(shop, runId)?.status).toBe("completed");
  expect(
    graphql.mock.calls.filter(([query]) =>
      String(query).includes("GenerateTestCustomer"),
    ),
  ).toHaveLength(1);
});

test("the worker rechecks the development store before any mutations", async () => {
  const { admin, graphql } = mockAdmin();
  const runId = randomUUID();
  enqueueCustomerJob(shop, runId, { mode: "generate", count: 1 });
  mockOfflineAdmin(admin);
  graphql.mockResolvedValueOnce(
    Response.json({
      data: { shop: { plan: { partnerDevelopment: false } } },
    }),
  );
  await processNextGenerationJob();
  expect(getGenerationJob(shop, runId)).toMatchObject({
    status: "failed",
    error: "store_access",
  });
  expect(graphql).toHaveBeenCalledTimes(1);
  expect(getCustomerRun(shop, runId)[0].status).toBe("pending");
});

test("accepts only plain base addresses on supported domains", () => {
  expect(v.parse(customerBaseEmailSchema, " Foo.Bar@Gmail.com ")).toBe(
    "foo.bar@gmail.com",
  );
  for (const domain of [
    "outlook.com",
    "outlook.jp",
    "hotmail.com",
    "hotmail.co.jp",
    "live.jp",
    "live.com",
    "msn.com",
  ]) {
    const email = `foo_bar@${domain}`;
    expect(v.parse(customerBaseEmailSchema, email)).toBe(email);
  }
  for (const input of [
    null,
    "",
    "foo",
    "foo+bar@gmail.com",
    "foo@example.com",
    "foo@outlook.co.jp",
    "foo@gmail.com.example",
    '"foo"@gmail.com',
    ".foo@gmail.com",
    "foo..bar@gmail.com",
    "foo@bar@gmail.com",
    `${"a".repeat(49)}@gmail.com`,
  ]) {
    expect(v.safeParse(customerBaseEmailSchema, input).success).toBe(false);
  }
});

test("builds distinct aliases per run within the local part limit", () => {
  const first = customerRunEmail(randomUUID(), 1, "foo@gmail.com");
  expect(first).toMatch(/^foo\+tdjp[0-9a-f]{8}-1@gmail\.com$/);
  expect(customerRunEmail(randomUUID(), 1, "foo@gmail.com")).not.toBe(first);
  const longest = customerRunEmail(
    randomUUID(),
    10,
    `${"a".repeat(48)}@gmail.com`,
  );
  expect(longest.split("@")[0]).toHaveLength(64);
});

test("rejects an invalid alias address at the route without reserving a run", async () => {
  const { admin, graphql } = mockAdmin();
  const runId = randomUUID();
  vi.mocked(authenticate.admin).mockResolvedValue({
    admin,
    session: { shop },
  } as Awaited<ReturnType<typeof authenticate.admin>>);
  graphql.mockResolvedValueOnce(devStore());
  const url = new URL("/app/customers", "https://app.example");
  const request = new Request(url, {
    method: "POST",
    body: new URLSearchParams({
      intent: "generate",
      runId,
      count: "1",
      emailSource: "alias",
      baseEmail: "foo@example.com",
    }),
  });
  const response = await action({
    request,
    url,
    context: {},
    params: {},
  } as ActionFunctionArgs);
  expect(response.status).toBe(400);
  expect(getCustomerRun(shop, runId)).toEqual([]);
});

test("keeps the base address only while a retry or reconciliation can need it", async () => {
  const { admin, graphql } = mockAdmin();
  const runId = randomUUID();
  const baseEmail = "foo@gmail.com";
  vi.mocked(authenticate.admin).mockResolvedValue({
    admin,
    session: { shop },
  } as Awaited<ReturnType<typeof authenticate.admin>>);
  graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(customerAccess());
  const url = new URL("/app/customers", "https://app.example");
  const response = await action({
    request: new Request(url, {
      method: "POST",
      body: new URLSearchParams({
        intent: "generate",
        runId,
        count: "1",
        emailSource: "alias",
        baseEmail,
      }),
    }),
    url,
    context: {},
    params: {},
  } as ActionFunctionArgs);
  expect(response.status).toBe(303);
  expect(response.headers.get("Location")).not.toContain("foo");

  const email = customerRunEmail(runId, 1, baseEmail);
  mockOfflineAdmin(admin);
  graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(customerAccess())
    .mockRejectedValueOnce(new Error("disconnected"))
    .mockResolvedValueOnce(
      Response.json({
        data: { customers: { nodes: [], pageInfo: { hasNextPage: false } } },
      }),
    );
  await processNextGenerationJob();
  expect(getCustomerBaseEmail(shop, runId)).toBe(baseEmail);

  enqueueCustomerJob(shop, runId, { mode: "reconcile" });
  mockOfflineAdmin(admin);
  graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(customerAccess())
    .mockResolvedValueOnce(
      Response.json({
        data: {
          customers: {
            nodes: [
              {
                id: customerId,
                tags: [`testdata-jp-${runId}-1`],
                defaultEmailAddress: { emailAddress: email },
                defaultAddress: null,
              },
            ],
            pageInfo: { hasNextPage: false },
          },
        },
      }),
    );
  await processNextGenerationJob();
  const create = graphql.mock.calls.find(([query]) =>
    String(query).includes("GenerateTestCustomer"),
  );
  expect(create?.[1]?.variables?.input?.email).toBe(email);
  // The address registration is still outstanding.
  expect(getCustomerBaseEmail(shop, runId)).toBe(baseEmail);

  enqueueCustomerJob(shop, runId, { mode: "retry-addresses" });
  mockOfflineAdmin(admin);
  graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(customerAccess())
    .mockResolvedValueOnce(createAddress());
  await processNextGenerationJob();
  expect(getGenerationJob(shop, runId)?.status).toBe("completed");
  expect(getCustomerBaseEmail(shop, runId)).toBeNull();
  // The method stays shown after the address is cleared, without it.
  const conditions = describeRunJob(getGenerationJob(shop, runId));
  expect(conditions).toEqual({ kind: "customers", emailSource: "alias" });
  expect(JSON.stringify(conditions)).not.toContain("foo");
});

test("records the email method of earlier runs only where it is certain", () => {
  // Migrations up to the one adding the method, then the rest.
  const folder = mkdtempSync(join(tmpdir(), "tdjp-migrations-"));
  const connection = new Database(":memory:");
  try {
    cpSync("drizzle", folder, { recursive: true });
    const journalPath = join(folder, "meta/_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8"));
    const added = journal.entries.findIndex(
      ({ tag }: { tag: string }) => tag === "0017_job_email_source",
    );
    writeFileSync(
      journalPath,
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, added) }),
    );
    const db = drizzle(connection);
    migrate(db, { migrationsFolder: folder });
    const insert = connection.prepare(`
      INSERT INTO generation_job (shop, runId, kind, mode, status, queuedAt, baseEmail, baseEmailErased)
        VALUES ('test-shop.myshopify.com', ?, ?, 'generate', 'completed', 1, ?, ?)`);
    insert.run("held", "customers", "foo@gmail.com", 0);
    insert.run("erased", "customers", null, 1);
    insert.run("cleared-or-example", "customers", null, 0);
    insert.run("order", "orders", null, 0);
    migrate(db, { migrationsFolder: "drizzle" });
    expect(
      connection
        .prepare("SELECT runId, emailSource FROM generation_job ORDER BY runId")
        .all(),
    ).toEqual([
      { runId: "cleared-or-example", emailSource: null },
      { runId: "erased", emailSource: "alias" },
      { runId: "held", emailSource: "alias" },
      { runId: "order", emailSource: null },
    ]);
  } finally {
    connection.close();
    rmSync(folder, { recursive: true, force: true });
  }

  const html = renderToStaticMarkup(
    createElement(RunConditionRows, {
      conditions: { kind: "customers", emailSource: null },
      total: 1,
    }),
  );
  expect(html).toContain("メール生成方法");
  expect(html).toContain("不明");
});

test("clears the base address when the unfinished customer is deleted", () => {
  const runId = randomUUID();
  enqueueCustomerJob(shop, runId, {
    mode: "generate",
    count: 1,
    baseEmail: "foo@outlook.com",
  });
  const [row] = getCustomerRun(shop, runId);
  transitionCustomer(row, "address_failed", customerId);
  recordDeletion(
    shop,
    runId,
    "customers",
    { position: 1, id: customerId },
    "rejected",
  );
  expect(getCustomerBaseEmail(shop, runId)).toBe("foo@outlook.com");
  recordDeletion(
    shop,
    runId,
    "customers",
    { position: 1, id: customerId },
    "deleted",
  );
  expect(getCustomerBaseEmail(shop, runId)).toBeNull();
});
