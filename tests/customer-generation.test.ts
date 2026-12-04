import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import type { ActionFunctionArgs } from "react-router";
import { afterAll, expect, test, vi } from "vitest";
import * as v from "valibot";

import { customerCountSchema } from "../app/customer-generation";
import { getCustomerRun } from "../app/db/generated-customers.server";
import { action } from "../app/routes/app.customers";
import {
  generateCustomers,
  retryCustomerAddresses,
  summarizeCustomerRun,
} from "../app/services/customer-generation.server";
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

const shop = "test-shop.myshopify.com";
const customerId = "gid://shopify/Customer/1";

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

test("migrates existing sessions and can apply the migrations again", () => {
  const connection = new Database(":memory:");
  try {
    const db = drizzle(connection);
    const journal = JSON.parse(
      readFileSync("drizzle/meta/_journal.json", "utf8"),
    );
    connection.exec(readFileSync("drizzle/0000_create_session.sql", "utf8"));
    connection.exec(`
      CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric);
      INSERT INTO session (id, shop, state, isOnline, accessToken)
        VALUES ('existing-session', 'test-shop.myshopify.com', '', 0, 'test');
    `);
    connection
      .prepare(
        "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
      )
      .run("previous", journal.entries[0].when);
    migrate(db, { migrationsFolder: "drizzle" });
    migrate(db, { migrationsFolder: "drizzle" });
    expect(connection.prepare("SELECT id FROM session").pluck().get()).toBe(
      "existing-session",
    );
    expect(
      connection
        .prepare("SELECT count(*) FROM generated_customer")
        .pluck()
        .get(),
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

  const devStore = () =>
    Response.json({ data: { shop: { plan: { partnerDevelopment: true } } } });
  graphql.mockResolvedValueOnce(devStore());
  expect((await submit("11")).status).toBe(400);
  expect(graphql).toHaveBeenCalledTimes(1);
  expect(getCustomerRun(shop, runId)).toEqual([]);

  graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(
      Response.json({
        data: { customers: { pageInfo: { hasNextPage: false } } },
      }),
    )
    .mockResolvedValueOnce(createCustomer())
    .mockResolvedValueOnce(createAddress());
  const response = await submit("1");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    result: { completed: 1, total: 1 },
  });
  expect(getCustomerRun(shop, runId)).toHaveLength(1);
  expect(getCustomerRun("other-shop.myshopify.com", runId)).toEqual([]);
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
    { tries: 1 },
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

  await Promise.all([
    generateCustomers(admin, shop, runId, 10),
    generateCustomers(admin, shop, runId, 10),
  ]);
  await generateCustomers(admin, shop, runId, 1);

  expect(graphql).toHaveBeenCalledTimes(20);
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

  await generateCustomers(admin, shop, runId, 1);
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

  await generateCustomers(admin, shop, runId, 3);
  await generateCustomers(admin, shop, runId, 3);
  await retryCustomerAddresses(admin, shop, runId);
  expect(graphql).toHaveBeenCalledTimes(4);
  expect(summarizeCustomerRun(shop, runId)).toMatchObject({
    addressFailed: 0,
    addressUnknown: 1,
    createFailed: 1,
    createUnknown: 1,
  });
});
