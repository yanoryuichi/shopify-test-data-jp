import { execFile } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import { DrizzleSessionStorageSQLite } from "@shopify/shopify-app-session-storage-drizzle";
import Database from "better-sqlite3";
import { and, eq, sql } from "drizzle-orm";
import type { ActionFunctionArgs } from "react-router";
import { afterAll, beforeEach, expect, test, vi } from "vitest";

import { customerRunEmail } from "../app/customer-generation";
import db from "../app/db.server";
import { recordUserAudit } from "../app/db/audit-log.server";
import {
  completeDataRequest,
  eraseExpiredDataRequests,
  getDataRequestAnswer,
  getDataRequests,
} from "../app/db/data-requests.server";
import { getCustomerRun } from "../app/db/generated-customers.server";
import { getOrderRun } from "../app/db/generated-orders.server";
import {
  enqueueCustomerJob,
  enqueueOrderJob,
  enqueueProductJob,
  getGenerationJob,
  saveRestoreAddress,
} from "../app/db/generation-jobs.server";
import { eraseExpiredData } from "../app/db/retention.server";
import {
  auditLogTable as auditLog,
  customerDataRequestTable as requests,
  generatedCustomerTable as customers,
  generatedOrderTable as orders,
  generatedProductTable as products,
  generationJobTable as jobs,
  sessionTable as sessions,
  shopUninstallTable as uninstalls,
  testCustomerTable as testCustomers,
  webhookDeliveryTable as deliveries,
} from "../app/db/schema";
import { hasShopSession } from "../app/db/sessions.server";
import {
  getTestCustomerIds,
  registerTestCustomer,
} from "../app/db/test-customers.server";
import { action as uninstalled } from "../app/routes/webhooks.app.uninstalled";
import { action as dataRequest } from "../app/routes/webhooks.customers.data_request";
import { action as customerRedact } from "../app/routes/webhooks.customers.redact";
import { action as shopRedact } from "../app/routes/webhooks.shop.redact";
import { authenticate, unauthenticated } from "../app/shopify.server";
import { processOrderJob } from "../app/services/order-generation.server";

// Deliveries are signed and verified by the SDK as in production.
const secret = vi.hoisted(() => {
  process.env.SHOPIFY_API_KEY = "test-key";
  process.env.SHOPIFY_API_SECRET = "test-secret";
  process.env.SHOPIFY_APP_URL = "https://app.example";
  process.env.SCOPES = "write_orders";
  return "test-secret";
});
// Before the SDK is loaded, which keeps the function it finds. Nothing in these
// tests may reach Shopify.
const network = vi.hoisted(() => {
  const refuse = async (): Promise<Response> => {
    throw new Error("No network in tests");
  };
  const fetch = vi.fn(refuse);
  globalThis.fetch = fetch;
  return { fetch, refuse };
});
const sqlite = vi.hoisted(() => ({ close: () => {} }));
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
const tables = [
  requests,
  customers,
  orders,
  products,
  jobs,
  sessions,
  uninstalls,
  testCustomers,
];
beforeEach(() => {
  for (const table of [...tables, auditLog, deliveries]) db.delete(table).run();
  network.fetch.mockReset().mockImplementation(network.refuse);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const shop = "store.myshopify.com";
const otherShop = "other.myshopify.com";
const customerGid = (id: number) => `gid://shopify/Customer/${id}`;
const orderGid = (id: number) => `gid://shopify/Order/${id}`;
const hour = 60 * 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);

const topics = {
  "customers/data_request": dataRequest,
  "customers/redact": customerRedact,
  "shop/redact": shopRedact,
  "app/uninstalled": uninstalled,
};

async function deliver(
  topic: keyof typeof topics,
  payload: object = {},
  {
    from = shop,
    at = new Date(),
    signature,
    header = from,
    webhookId = randomUUID(),
  }: {
    from?: string;
    at?: Date;
    signature?: string;
    header?: string;
    webhookId?: string;
  } = {},
) {
  const body = JSON.stringify({ shop_id: 1, shop_domain: from, ...payload });
  const request = new Request(`https://app.example/webhooks/${topic}`, {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Topic": topic,
      "X-Shopify-Shop-Domain": header,
      "X-Shopify-API-Version": "2027-01",
      "X-Shopify-Webhook-Id": webhookId,
      "X-Shopify-Triggered-At": at.toISOString(),
      "X-Shopify-Hmac-Sha256":
        signature ?? createHmac("sha256", secret).update(body).digest("base64"),
    },
  });
  const response = await topics[topic]({
    request,
  } as ActionFunctionArgs).catch((thrown: unknown) => {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  });
  expect(await response.text()).toBe("");
  return response.status;
}

const person = (id: number) => ({
  id,
  email: `person${id}@example.com`,
  phone: "000",
});
const redact = (id: number, orderIds: number[] = [], options = {}) =>
  deliver(
    "customers/redact",
    { customer: person(id), orders_to_redact: orderIds },
    options,
  );
const requestData = (
  id: number,
  orderIds: number[] = [],
  requestId: unknown = 9999,
  options = {},
) =>
  deliver(
    "customers/data_request",
    {
      customer: person(id),
      orders_requested: orderIds,
      data_request: { id: requestId },
    },
    options,
  );

function customerRun(
  ids: (number | null)[],
  { inShop = shop, baseEmail }: { inShop?: string; baseEmail?: string } = {},
) {
  const runId = randomUUID();
  enqueueCustomerJob(inShop, runId, {
    mode: "generate",
    count: ids.length,
    baseEmail,
  });
  ids.forEach((id, index) => {
    if (id === null) return;
    db.update(customers)
      .set({ customerId: customerGid(id), status: "completed" })
      .where(and(eq(customers.runId, runId), eq(customers.position, index + 1)))
      .run();
  });
  setJob(runId, { status: "completed" });
  return runId;
}

type OrderInput = Omit<
  Extract<Parameters<typeof enqueueOrderJob>[2], { mode: "generate" }>,
  "mode" | "count"
>;
function orderRun(
  rows: { customer?: number; order?: number }[],
  input: OrderInput = {},
  inShop = shop,
) {
  const runId = randomUUID();
  enqueueOrderJob(inShop, runId, {
    mode: "generate",
    count: rows.length,
    ...input,
  });
  rows.forEach(({ customer, order }, index) =>
    db
      .update(orders)
      .set({
        customerId: customer ? customerGid(customer) : null,
        orderId: order ? orderGid(order) : null,
        status: order ? "completed" : "pending",
      })
      .where(and(eq(orders.runId, runId), eq(orders.position, index + 1)))
      .run(),
  );
  setJob(runId, { status: "completed" });
  return runId;
}

function setJob(runId: string, values: Partial<typeof jobs.$inferInsert>) {
  db.update(jobs).set(values).where(eq(jobs.runId, runId)).run();
}

function addSession(inShop: string, updatedAt: Date | null, expired = false) {
  db.insert(sessions)
    .values({
      id: `offline_${inShop}`,
      shop: inShop,
      state: "",
      accessToken: "token",
      expires: ago(expired ? hour : -hour).toISOString(),
      refreshToken: "refresh",
      updatedAt,
    })
    .run();
}
/** Dates a run and its customers back. */
function recordedAt(runId: string, at: Date) {
  db.update(customers)
    .set({ createdAt: at })
    .where(eq(customers.runId, runId))
    .run();
  setJob(runId, { queuedAt: at });
  return runId;
}
const sessionCount = (inShop: string) =>
  db.select().from(sessions).where(eq(sessions.shop, inShop)).all().length;
const positions = (rows: { position: number }[]) =>
  rows.map(({ position }) => position);

test("all app configurations subscribe to the compliance topics", () => {
  // What must not differ between the environments.
  const shared = (config: string) =>
    /\[access_scopes\][^]*?(?=\n\[auth\])/
      .exec(config)?.[0]
      .replace(/#.*|\s/g, "");
  const development = readFileSync("shopify.app.development.toml", "utf8");
  for (const file of [
    "shopify.app.local.toml",
    "shopify.app.development.toml",
    "shopify.app.production.toml.example",
  ]) {
    const config = readFileSync(file, "utf8");
    expect(shared(config)).toBeTruthy();
    expect(shared(config)).toBe(shared(development));
    for (const topic of [
      "customers/data_request",
      "customers/redact",
      "shop/redact",
    ])
      expect(config).toMatch(
        new RegExp(
          `uri = "/webhooks/${topic}"\\s+compliance_topics = \\[ ?"${topic}" ?\\]`,
        ),
      );
  }
});

test("rejects invalid signatures and payloads of another store", async () => {
  const runId = customerRun([1]);
  addSession(shop, ago(hour));
  for (const topic of Object.keys(topics) as (keyof typeof topics)[])
    expect(await deliver(topic, {}, { signature: "aW52YWxpZA==" })).toBe(401);
  // The signed body names another store than the header.
  expect(await redact(1, [], { from: otherShop, header: shop })).toBe(400);
  expect(
    await deliver("shop/redact", {}, { from: otherShop, header: shop }),
  ).toBe(400);
  expect(await deliver("customers/data_request", { data_request: {} })).toBe(
    400,
  );
  expect(getCustomerRun(shop, runId)).toHaveLength(1);
  expect(sessionCount(shop)).toBe(1);
  expect(getDataRequests()).toEqual([]);
});

test("accepts numbers and other plain identifiers as the ID of a data request", async () => {
  const ids = [
    9999,
    Number.MAX_SAFE_INTEGER,
    "0123",
    "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    "3F2504E0-4F89-41D3-9A0C-0305E82C3301",
    "gid://shopify/CustomerDataRequest/1",
    "bWFkZS11cA+/==",
    "a".repeat(255),
  ];
  for (const id of ids) {
    expect(await requestData(1, [101], id)).toBe(200);
    // Sent again as another delivery.
    expect(await requestData(1, [101], id)).toBe(200);
  }
  // As received: neither trimmed nor in another case.
  expect(
    getDataRequests()
      .map(({ requestId }) => requestId)
      .sort(),
  ).toEqual(ids.map(String).sort());
  for (const id of ids.map(String)) {
    expect(getDataRequestAnswer(shop, id)).toBeTruthy();
    expect(completeDataRequest(shop, id)).toBeTruthy();
  }
});

test("rejects other IDs of a data request", async () => {
  for (const id of [
    null,
    true,
    {},
    [1],
    0,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    "",
    " 1",
    "1 ",
    "1\n",
    "-1",
    "--help",
    "a b",
    "a;b",
    "$(a)",
    "a'b",
    "要求",
    "a".repeat(256),
  ])
    expect(await requestData(1, [], id), String(id)).toBe(400);
  expect(getDataRequests()).toEqual([]);
});

test("names a data request without an ID after its delivery", async () => {
  addSession(shop, ago(hour));
  customerRun([1]);
  orderRun([{ customer: 1, order: 101 }]);
  const webhookId = randomUUID();
  const send = (options = {}) =>
    deliver(
      "customers/data_request",
      { customer: person(1), orders_requested: [101] },
      { webhookId, ...options },
    );
  expect(await send()).toBe(200);
  expect(await send()).toBe(200);
  // Also when the delivery itself is forgotten.
  db.delete(deliveries).run();
  expect(await send()).toBe(200);
  // An ID in a payload that looks the same is another request.
  expect(await requestData(1, [101], webhookId)).toBe(200);
  expect(await requestData(1, [101], `_webhook:${webhookId}`)).toBe(400);

  const requestId = `_webhook:${webhookId}`;
  expect(
    getDataRequests()
      .map((request) => request.requestId)
      .sort(),
  ).toEqual([requestId, webhookId].sort());
  expect(getDataRequestAnswer(shop, requestId)).toMatchObject({
    customer: { customerId: customerGid(1), orderIds: [orderGid(101)] },
    data: {
      generatedCustomers: [{ customerId: customerGid(1) }],
      generatedOrders: [{ orderId: orderGid(101) }],
    },
  });
  expect(completeDataRequest(shop, requestId)).toBe(true);
  expect(await send({ webhookId: randomUUID() })).toBe(200);
  expect(getDataRequests()).toHaveLength(3);
});

test("does not name a data request after an unusable delivery ID", async () => {
  const errors = vi.mocked(console.error).mock.calls;
  for (const webhookId of ["a b", "--help", "$(a)", "a".repeat(256)]) {
    errors.length = 0;
    expect(
      await deliver(
        "customers/data_request",
        { customer: person(1) },
        { webhookId },
      ),
      webhookId,
    ).toBe(400);
    expect(errors).toEqual([
      ["The CUSTOMERS_DATA_REQUEST webhook has no usable ID"],
    ]);
  }
  // Nor when the payload has an ID that is missing or invalid.
  for (const data_request of [null, {}, { id: null }, { id: "" }, "1"])
    expect(
      await deliver("customers/data_request", {
        customer: person(1),
        data_request,
      }),
    ).toBe(400);
  expect(getDataRequests()).toEqual([]);
  expect(db.select().from(deliveries).all()).toEqual([]);
});

test("rejects a data request that names nobody", async () => {
  const errors = vi.mocked(console.error).mock.calls;
  for (const payload of [
    {},
    { customer: null, orders_requested: null },
    { customer: { id: null, email: " " }, orders_requested: [] },
    { customer: { phone: "000" } },
    { data_request: { id: 1 } },
  ]) {
    errors.length = 0;
    expect(await deliver("customers/data_request", payload)).toBe(400);
    expect(errors).toEqual([
      [
        "The CUSTOMERS_DATA_REQUEST payload names neither a customer nor an order",
      ],
    ]);
  }
  expect(getDataRequests()).toEqual([]);
  // One of them is enough, also when the app knows nothing about it.
  for (const payload of [
    { customer: { id: 7 } },
    { customer: { email: "person7@example.com" } },
    { orders_requested: [107] },
  ])
    expect(await deliver("customers/data_request", payload)).toBe(200);
  expect(getDataRequests()).toHaveLength(3);
  // An erasure without a subject stays valid.
  expect(await deliver("customers/redact")).toBe(200);
});

test("logs the documented fields of a payload and only counts the others", async () => {
  const logs = vi.mocked(console.log).mock.calls;
  const log = async (...args: Parameters<typeof deliver>) => {
    logs.length = 0;
    await deliver(...args);
    return logs.flat().join("\n");
  };
  expect(
    await log("customers/data_request", {
      customer: { id: 1, email: null, taro_yamada: 1 },
      orders_requested: [101],
      data_request: "secret",
      hanako: { sato: 1 },
    }),
  ).toBe(
    "Received CUSTOMERS_DATA_REQUEST webhook: shop_id number, " +
      "shop_domain string, customer object, customer.id number, " +
      "customer.email null, orders_requested array, data_request string, 2 other",
  );
  expect(await log("customers/redact", { customer: [1] })).toBe(
    "Received CUSTOMERS_REDACT webhook: shop_id number, shop_domain string, " +
      "customer array, 0 other",
  );
});

test("the IDs of customers and orders stay numeric", async () => {
  for (const id of ["abc", customerGid(1), 0, 1.5])
    for (const [topic, orderIds, rest] of [
      [
        "customers/data_request",
        "orders_requested",
        { data_request: { id: 1 } },
      ],
      ["customers/redact", "orders_to_redact", {}],
    ] as const) {
      expect(await deliver(topic, { customer: { id }, ...rest })).toBe(400);
      expect(await deliver(topic, { [orderIds]: [id], ...rest })).toBe(400);
    }
});

test("logs why a payload was rejected without its values", async () => {
  const errors = vi.mocked(console.error).mock.calls;
  const rejected = async (...args: Parameters<typeof deliver>) => {
    errors.length = 0;
    expect(await deliver(...args)).toBe(400);
    return errors.flat().join("\n");
  };
  const values = {
    name: "SECRET-NAME",
    email: "secret@example.com",
    id: "secret/customer id",
  };
  const received: unknown[] = [];
  const log = async (...args: Parameters<typeof deliver>) => {
    const text = await rejected(...args);
    received.push(text);
    return text;
  };

  expect(
    await log("customers/data_request", {
      customer: { ...values, secretKey: 1 },
      orders_requested: [101, "secret order"],
      data_request: { id: "secret request" },
    }),
  ).toBe(
    "Unexpected CUSTOMERS_DATA_REQUEST payload: " +
      "customer.id: regex, received string; " +
      "orders_requested.1: regex, received string; " +
      "data_request.id: regex, received string",
  );
  expect(
    await log("customers/data_request", { customer: values.email }),
  ).toContain("customer: object, expected Object, received string");
  for (const [id, reason] of [
    [undefined, 'object, expected "id", received undefined'],
    [null, "union, expected (number | string), received null"],
    [["secret"], "union, expected (number | string), received array"],
    [{ secret: 1 }, "union, expected (number | string), received object"],
    [Number.MAX_SAFE_INTEGER + 1, "safe_integer, received number"],
    [-7654321, "min_value, received number"],
    [`secret${"a".repeat(255)}`, "max_length, received string"],
  ] as const)
    expect(await log("customers/data_request", { data_request: { id } })).toBe(
      `Unexpected CUSTOMERS_DATA_REQUEST payload: data_request.id: ${reason}`,
    );
  expect(
    await log("customers/redact", {
      customer: { ...values, email: { secret: values.email } },
      orders_to_redact: "secret order",
    }),
  ).toContain("customer.email: string, expected string, received object");
  expect(await log("shop/redact", { shop_domain: 7654321 })).toBe(
    "Unexpected SHOP_REDACT payload: " +
      "shop_domain: string, expected string, received number",
  );
  // Not one line for each of many orders.
  expect(
    (
      await log("customers/redact", {
        orders_to_redact: Array(500).fill("secret"),
      })
    ).length,
  ).toBeLessThan(1000);

  // Another store in the body is not an error of its form.
  for (const topic of [
    "customers/data_request",
    "customers/redact",
    "shop/redact",
  ] as const)
    expect(
      await log(
        topic,
        { data_request: { id: 1 } },
        { from: otherShop, header: shop },
      ),
    ).toMatch(/^The store in the [A-Z_]+ payload is not that of its header$/);

  const logged = [
    ...received,
    ...vi.mocked(console.log).mock.calls.flat(),
  ].join("\n");
  expect(logged).not.toMatch(/secret|7654321|900719925|myshopify/i);
});

test("processes deliveries without a usable session and without data", async () => {
  // Refreshing the expired token would call Shopify and fail.
  addSession(shop, ago(hour), true);
  expect(await requestData(1)).toBe(200);
  expect(await redact(1)).toBe(200);
  expect(await deliver("app/uninstalled")).toBe(200);
  expect(await deliver("shop/redact")).toBe(200);
  expect(await deliver("shop/redact")).toBe(200);
  expect(network.fetch).not.toHaveBeenCalled();
  expect(sessionCount(shop)).toBe(0);
});

test("erases one customer and leaves the others and other stores", async () => {
  const run = customerRun([1, 12]);
  const single = customerRun([1]);
  const other = customerRun([1], { inShop: otherShop });
  registerTestCustomer(shop, customerGid(1));
  registerTestCustomer(shop, customerGid(12));
  registerTestCustomer(otherShop, customerGid(1));
  const mixed = orderRun(
    [{ customer: 1, order: 101 }, { customer: 12, order: 102 }, { order: 103 }],
    { note: "memo" },
  );
  setJob(mixed, {
    restoreAddress: [
      { customerId: customerGid(1), addressId: "a" },
      { customerId: customerGid(12), addressId: "b" },
    ],
  });
  const unrelated = orderRun([{ customer: 12, order: 104 }], { note: "kept" });

  // 103 has no recorded customer, but the request names it.
  expect(await redact(1, [103])).toBe(200);
  expect(await redact(1, [103])).toBe(200);

  expect(positions(getCustomerRun(shop, run))).toEqual([2]);
  expect(getGenerationJob(shop, single)).toBeUndefined();
  expect(getTestCustomerIds(shop)).toEqual([customerGid(12)]);
  expect(positions(getOrderRun(shop, mixed))).toEqual([2]);
  expect(getGenerationJob(shop, mixed)).toMatchObject({
    status: "completed",
    note: null,
    customAttributesErased: true,
    restoreAddress: [{ customerId: customerGid(12), addressId: "b" }],
  });
  expect(getGenerationJob(shop, unrelated)).toMatchObject({
    note: "kept",
    customAttributesErased: false,
  });
  expect(getCustomerRun(otherShop, other)).toHaveLength(1);
  expect(getTestCustomerIds(otherShop)).toEqual([customerGid(1)]);
  for (const table of tables)
    expect(
      JSON.stringify(db.select().from(table).where(eq(table.shop, shop)).all()),
    ).not.toContain(`"${customerGid(1)}"`);
});

test("finds inputs copied from an order of the customer", async () => {
  const input = { note: "source memo", lineItems: [] };
  const byCustomer = orderRun([{ customer: 2, order: 201 }], {
    ...input,
    sourceCustomerId: customerGid(1),
    sourceOrderId: orderGid(900),
  });
  const byOrder = orderRun([{ customer: 2, order: 202 }], {
    ...input,
    sourceOrderId: orderGid(901),
  });
  await requestData(1, [901]);
  expect(
    getDataRequestAnswer(shop, "9999")?.data.runs.map(({ note }) => note),
  ).toEqual(["source memo", "source memo"]);

  await redact(1, [901]);
  for (const runId of [byCustomer, byOrder]) {
    expect(getGenerationJob(shop, runId)).toMatchObject({
      note: null,
      sourceOrderId: null,
      sourceCustomerId: null,
    });
    // The orders themselves belong to another customer.
    expect(getOrderRun(shop, runId)).toHaveLength(1);
  }
});

test("finds generated customers by email when no ID is given", async () => {
  const baseEmail = "foo@gmail.com";
  const example = customerRun([1, 2]);
  const alias = customerRun([3, 4], { baseEmail });
  const cleared = customerRun([5, 6], { baseEmail });
  setJob(cleared, { baseEmail: null });
  const redactEmail = (email: string) =>
    deliver("customers/redact", { customer: { email }, orders_to_redact: [] });

  expect(await redactEmail("nobody@example.com")).toBe(200);
  expect(getCustomerRun(shop, example)).toHaveLength(2);
  await redactEmail(customerRunEmail(example, 1).toUpperCase());
  await redactEmail(customerRunEmail(alias, 2, baseEmail));
  await redactEmail(customerRunEmail(cleared, 1, baseEmail));
  expect(positions(getCustomerRun(shop, example))).toEqual([2]);
  expect(positions(getCustomerRun(shop, alias))).toEqual([1]);
  expect(positions(getCustomerRun(shop, cleared))).toEqual([2]);
  expect(getGenerationJob(shop, alias)).toMatchObject({
    baseEmail: null,
    baseEmailErased: true,
  });

  // The owner of the address aliases are made from.
  const own = customerRun([null], { baseEmail });
  await redactEmail(baseEmail);
  expect(getGenerationJob(shop, own)?.baseEmail).toBeNull();
});

test("stops a running order job and saves nothing about the customer again", async () => {
  customerRun([1]);
  const runId = orderRun([{}, {}], {
    customerId: customerGid(1),
    lineItems: [{ variantId: "gid://shopify/ProductVariant/1", quantity: 1 }],
  });
  setJob(runId, { status: "running" });
  const job = getGenerationJob(shop, runId)!;
  const graphql = vi.fn<AdminApiContext["graphql"]>(async (query) => {
    if (String(query).includes("orderCreate(")) {
      // The erasure arrives while Shopify creates the first order.
      await redact(1);
      return Response.json({
        data: { orderCreate: { order: { id: orderGid(1) }, userErrors: [] } },
      });
    }
    if (String(query).includes("nodes(ids"))
      return Response.json({
        data: {
          nodes: [{ id: customerGid(1), displayName: "a", email: null }],
        },
      });
    return Response.json({
      data: {
        currentAppInstallation: {
          accessScopes: [
            "write_orders",
            "write_customers",
            "write_products",
          ].map((handle) => ({ handle })),
        },
        productVariants: { nodes: [] },
        orders: { nodes: [], pageInfo: { hasNextPage: false } },
        customers: { nodes: [], pageInfo: { hasNextPage: false } },
      },
    });
  });
  await processOrderJob({ graphql } as AdminApiContext, job);
  expect(
    graphql.mock.calls.filter(([query]) =>
      String(query).includes("orderCreate("),
    ),
  ).toHaveLength(1);
  saveRestoreAddress(job, [{ customerId: customerGid(1), addressId: "a" }]);

  const stored = JSON.stringify(
    [jobs, orders, customers].map((table) => db.select().from(table).all()),
  );
  expect(stored).not.toContain(customerGid(1));
  expect(stored).not.toContain(orderGid(1));
  // Every order of the run was the customer's, so nothing is left of it.
  expect(getGenerationJob(shop, runId)).toBeUndefined();
});

test("does not resume a run without its chosen customer", async () => {
  const runId = orderRun([{ customer: 1 }, {}], { customerId: customerGid(1) });
  setJob(runId, { status: "running" });
  await redact(1);
  enqueueOrderJob(shop, runId, { mode: "resume" });
  expect(getGenerationJob(shop, runId)).toMatchObject({
    status: "failed",
    error: "customer_redacted",
    customerId: null,
    customAttributesErased: true,
  });
});

test("records a data request once and keeps only a trace after the answer", async () => {
  customerRun([1, 2]);
  orderRun([
    { customer: 1, order: 101 },
    { customer: 2, order: 102 },
  ]);
  await requestData(1, [101]);
  await requestData(1, [101]);
  expect(getDataRequests()).toMatchObject([
    { requestId: "9999", customerId: customerGid(1), email: null },
  ]);
  const answer = getDataRequestAnswer(shop, "9999");
  expect(answer?.data).toMatchObject({
    generatedCustomers: [{ position: 1 }],
    generatedOrders: [{ orderId: orderGid(101) }],
  });
  expect(JSON.stringify(answer)).not.toContain(customerGid(2));
  expect(getDataRequestAnswer(otherShop, "9999")).toBeUndefined();

  expect(completeDataRequest(shop, "9999")).toBe(true);
  expect(completeDataRequest(shop, "9999")).toBe(false);
  await requestData(1, [101]);
  expect(getDataRequests()).toMatchObject([
    {
      customerId: null,
      orderIds: null,
      emailMatches: null,
      heldData: null,
      completedAt: expect.any(Date),
    },
  ]);
});

test("sets data of an open request aside until the answer or the deadline", async () => {
  registerTestCustomer(shop, customerGid(1));
  registerTestCustomer(shop, customerGid(2));
  await requestData(1, [], 1);
  await requestData(2, [], 2);
  await redact(1);
  await redact(1);

  // Gone from the app at once, kept for the answer only.
  expect(getTestCustomerIds(shop)).toEqual([customerGid(2)]);
  expect(getDataRequestAnswer(shop, "1")).toMatchObject({
    data: { registrations: [] },
    heldData: [{ registrations: [{ customerId: customerGid(1) }] }],
  });
  const [first, second] = getDataRequests();
  expect(second).toMatchObject({ heldData: null, eraseBy: null });
  const eraseBy = first.eraseBy!;
  expect(eraseBy.getTime()).toBeLessThan(Date.now() + 30 * 24 * hour);

  expect(eraseExpiredDataRequests()).toBe(0);
  expect(eraseExpiredDataRequests(eraseBy)).toBe(1);
  expect(getDataRequests()[0]).toMatchObject({
    customerId: null,
    heldData: null,
    completedAt: null,
    erasedAt: eraseBy,
  });
  expect(completeDataRequest(shop, "1")).toBe(false);
});

test("erases a whole store and only sets aside what an open request needs", async () => {
  customerRun([1, 2]);
  orderRun([{ customer: 1, order: 101 }], { note: "memo" });
  enqueueProductJob(shop, randomUUID(), {
    mode: "generate",
    title: "t",
    price: "1",
    currencyCode: "JPY",
  });
  registerTestCustomer(shop, customerGid(2));
  registerTestCustomer(otherShop, customerGid(1));
  await requestData(9, [], 1);
  completeDataRequest(shop, "1");
  await requestData(1, [101], 2);
  await deliver("app/uninstalled");
  expect(await deliver("shop/redact")).toBe(200);
  expect(await deliver("shop/redact")).toBe(200);

  for (const table of tables)
    if (table !== requests)
      expect(db.select().from(table).where(eq(table.shop, shop)).all()).toEqual(
        [],
      );
  expect(getTestCustomerIds(otherShop)).toEqual([customerGid(1)]);
  expect(getDataRequests().map(({ requestId }) => requestId)).toEqual(["2"]);
  expect(getDataRequestAnswer(shop, "2")?.heldData).toMatchObject([
    // Erased by the uninstall, then by shop/redact.
    { generatedOrders: [], runs: [{ note: "memo" }] },
    { generatedOrders: [{ orderId: orderGid(101) }] },
  ]);
  completeDataRequest(shop, "2");
  expect(getDataRequests()).toEqual([]);
});

test.each([true, false])(
  "spares what was recorded after a reinstall (uninstall received: %s)",
  async (received) => {
    const uninstalledAt = ago(48 * hour);
    const old = customerRun([1]);
    db.update(customers)
      .set({ createdAt: ago(72 * hour) })
      .run();
    // Retried after the reinstall: still an earlier run.
    setJob(old, { queuedAt: ago(hour) });
    const oldOrders = orderRun([{ customer: 1, order: 101 }]);
    setJob(oldOrders, { queuedAt: ago(72 * hour) });
    addSession(shop, ago(72 * hour));
    if (received) {
      await deliver("app/uninstalled", {}, { at: uninstalledAt });
      expect(sessionCount(shop)).toBe(0);
    } else db.delete(sessions).run();

    addSession(shop, ago(47 * hour));
    const recent = customerRun([2]);
    registerTestCustomer(shop, customerGid(3));
    if (received) {
      // A late redelivery leaves the new session alone.
      await deliver("app/uninstalled", {}, { at: uninstalledAt });
      expect(sessionCount(shop)).toBe(1);
    }
    await deliver("shop/redact");
    await deliver("shop/redact");

    expect(getGenerationJob(shop, old)).toBeUndefined();
    expect(getCustomerRun(shop, old)).toEqual([]);
    expect(getGenerationJob(shop, oldOrders)).toBeUndefined();
    expect(getCustomerRun(shop, recent)).toHaveLength(1);
    expect(getTestCustomerIds(shop)).toEqual([customerGid(3)]);
    expect(sessionCount(shop)).toBe(1);
  },
);

const day = 24 * hour;
const limit = 28 * day;
const requestOf = (requestId: string, inShop = shop) =>
  getDataRequests().find(
    (request) => request.shop === inShop && request.requestId === requestId,
  );

test("sets aside what an uninstall erases until the answer", async () => {
  const source = { sourceCustomerId: customerGid(1), note: "memo" };
  for (const inShop of [shop, otherShop]) {
    addSession(inShop, ago(hour));
    registerTestCustomer(inShop, customerGid(1));
    orderRun([{ customer: 2, order: 201 }], source, inShop);
    await requestData(1, [], 1, { from: inShop });
  }
  await requestData(3, [], 3);
  customerRun([1]);

  const at = new Date();
  await deliver("app/uninstalled", {}, { at });
  await deliver("app/uninstalled", {}, { at });

  expect(getTestCustomerIds(shop)).toEqual([]);
  expect(
    JSON.stringify(db.select().from(jobs).where(eq(jobs.shop, shop)).all()),
  ).not.toContain("memo");
  // Once, and only what was erased: the generated customer is still recorded.
  expect(requestOf("1")?.heldData).toMatchObject([
    {
      registrations: [{ customerId: customerGid(1) }],
      generatedCustomers: [],
      runs: [{ note: "memo", sourceCustomerId: customerGid(1) }],
    },
  ]);
  expect(requestOf("1")?.eraseBy).toEqual(new Date(at.getTime() + limit));
  expect(getDataRequestAnswer(shop, "1")?.data.generatedCustomers).toHaveLength(
    1,
  );
  expect(requestOf("3")).toMatchObject({ heldData: null, eraseBy: null });
  expect(requestOf("1", otherShop)).toMatchObject({ heldData: null });
  expect(getTestCustomerIds(otherShop)).toEqual([customerGid(1)]);

  const redactAt = { at: new Date() };
  await deliver("shop/redact", {}, redactAt);
  await deliver("shop/redact", {}, redactAt);
  expect(requestOf("1")?.heldData).toMatchObject([
    { runs: [{ note: "memo" }] },
    { registrations: [], generatedCustomers: [{ position: 1 }] },
  ]);
  expect(completeDataRequest(shop, "1")).toBe(true);
  expect(requestOf("1")).toBeUndefined();
  // The unanswered request is erased at its deadline.
  expect(eraseExpiredDataRequests(requestOf("3")!.eraseBy!)).toBe(1);
  expect(requestOf("3")).toBeUndefined();
  expect(requestOf("1", otherShop)).toBeDefined();
});

test("erases data an uninstall set aside at the deadline without shop/redact", async () => {
  registerTestCustomer(shop, customerGid(1));
  await requestData(1);
  const at = new Date();
  await deliver("app/uninstalled", {}, { at });
  expect(eraseExpiredDataRequests(new Date(at.getTime() + limit - 1))).toBe(0);
  expect(eraseExpiredDataRequests(new Date(at.getTime() + limit))).toBe(1);
  expect(requestOf("9999")).toMatchObject({ customerId: null, heldData: null });
});

test.each([
  ["recorded", 50 * hour, 50 * hour],
  ["not received", null, 48 * hour],
  ["of an earlier uninstall only", 5 * day, 48 * hour],
])(
  "counts the store's deadline from the uninstall (notice %s)",
  async (_, recordedAgo, expectedAgo) => {
    if (recordedAgo)
      await deliver("app/uninstalled", {}, { at: ago(recordedAgo) });
    recordedAt(customerRun([1]), ago(4 * day));
    await requestData(1, [], 9999, { at: ago(3 * day) });
    const at = new Date();
    await deliver("shop/redact", {}, { at });
    const { eraseBy, heldData } = requestOf("9999")!;
    expect(heldData).toHaveLength(1);
    expect(
      Math.abs(eraseBy!.getTime() - (at.getTime() - expectedAgo + limit)),
    ).toBeLessThan(5_000);
  },
);

test("keeps the earliest deadline when erasures overlap", async () => {
  registerTestCustomer(shop, customerGid(1));
  await requestData(1);
  const start = Date.now();
  await redact(1);
  const byCustomer = requestOf("9999")!.eraseBy!.getTime();
  expect(byCustomer).toBeGreaterThanOrEqual(start + limit);

  // Data held already also gets the earlier deadline of the store.
  const at = new Date();
  await deliver("shop/redact", {}, { at });
  const byShop = new Date(at.getTime() - 2 * day + limit);
  expect(requestOf("9999")).toMatchObject({ eraseBy: byShop });
  expect(requestOf("9999")?.heldData).toHaveLength(1);

  // A later one never extends it.
  await redact(1);
  await deliver("app/uninstalled");
  expect(requestOf("9999")).toMatchObject({ eraseBy: byShop });
});

test("erases data up to a repeated uninstall whose notice was missed", async () => {
  // Uninstalled on day 0 (recorded) and day 3 (missed), used again on day 4;
  // shop/redact for the second uninstall arrives on day 5.
  await deliver("app/uninstalled", {}, { at: ago(5 * day) });
  const between = customerRun([1]);
  db.update(customers)
    .set({ createdAt: ago(3 * day) })
    .run();
  setJob(between, { queuedAt: ago(3 * day) });
  const recent = customerRun([2]);
  db.update(customers)
    .set({ createdAt: ago(day) })
    .where(eq(customers.runId, recent))
    .run();
  setJob(recent, { queuedAt: ago(day) });
  addSession(shop, ago(day));

  await deliver("shop/redact");
  expect(getGenerationJob(shop, between)).toBeUndefined();
  expect(getCustomerRun(shop, between)).toEqual([]);
  expect(getCustomerRun(shop, recent)).toHaveLength(1);
  expect(sessionCount(shop)).toBe(1);
});

test("spares a reinstall when shop/redact is triggered late or for an earlier uninstall", async () => {
  // Triggered 5 hours late: the recorded time still counts.
  await deliver("app/uninstalled", {}, { at: ago(53 * hour) });
  addSession(shop, ago(52 * hour));
  registerTestCustomer(shop, customerGid(1));
  db.update(testCustomers)
    .set({ registeredAt: ago(51 * hour) })
    .run();
  await deliver("shop/redact");
  expect(getTestCustomerIds(shop)).toEqual([customerGid(1)]);
  expect(sessionCount(shop)).toBe(1);

  // Uninstalled and reinstalled again before the first shop/redact.
  await deliver("app/uninstalled", {}, { at: ago(24 * hour) });
  addSession(shop, ago(23 * hour));
  registerTestCustomer(shop, customerGid(2));
  await deliver("shop/redact");
  expect(getTestCustomerIds(shop)).toEqual([customerGid(2)]);
  expect(sessionCount(shop)).toBe(1);
});

test(
  "the operator's commands run from source",
  { timeout: 30_000 },
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "tdjp-"));
    const run = async (...args: string[]) =>
      // From the PATH: execPath is not always Node.js itself.
      (
        await promisify(execFile)("node", args, {
          env: {
            ...process.env,
            SQLITE_DB_PATH: join(directory, "app.sqlite"),
          },
        })
      ).stdout;
    try {
      await run("scripts/migrate.mjs");
      expect(await run("scripts/data-requests.ts", "list")).toContain("index");
      expect(await run("scripts/audit-log.ts", "30")).toContain("index");
      await expect(run("scripts/audit-log.ts", "91")).rejects.toThrow();

      const file = new Database(join(directory, "app.sqlite"));

      const requestIds = [
        "gid://shopify/CustomerDataRequest/aB-1",
        `_webhook:${randomUUID()}`,
      ];
      for (const requestId of requestIds)
        file
          .prepare(
            "insert into customer_data_request (shop, requestId, receivedAt, customerId, orderIds) values (?, ?, ?, ?, '[]')",
          )
          .run(shop, requestId, Date.now(), customerGid(1));
      const listed = await run("scripts/data-requests.ts", "list");
      // Together: starting Node.js is slow in CI.
      await Promise.all(
        requestIds.map(async (requestId) => {
          const answer = (command: string) =>
            run("scripts/data-requests.ts", command, shop, requestId);
          expect(listed).toContain(requestId);
          expect(await answer("show")).toContain(customerGid(1));
          expect(await answer("complete")).toContain("Completed.");
        }),
      );
      expect(
        (await run("scripts/data-requests.ts", "list")).match(/completed/g),
      ).toHaveLength(2);

      const replay = (...args: string[]) =>
        run("scripts/replay-erasure.ts", ...args);
      const at = ago(hour).toISOString();
      const insert = file.prepare(
        "insert into test_customer (shop, customerId, registeredAt) values (?, ?, ?)",
      );
      for (const name of [shop, otherShop])
        insert.run(name, customerGid(1), ago(day).getTime());
      const registered = () =>
        file.prepare("select shop from test_customer").pluck().all();
      // Without a time zone, in the future, or for something else.
      const rejected = [
        ["app/uninstalled", shop, at.slice(0, -1)],
        ["shop/redact", shop, new Date(Date.now() + hour).toISOString()],
        ["customers/redact", shop, at],
        ["app/uninstalled", "example.com", at],
        [],
      ];
      await Promise.all(
        rejected.map((args) =>
          expect(replay(...args)).rejects.toThrow("Usage:"),
        ),
      );
      expect(registered()).toHaveLength(2);
      await replay("app/uninstalled", shop, at);
      expect(registered()).toEqual([otherShop]);
      await replay("shop/redact", shop, at);
      expect(registered()).toEqual([otherShop]);
      expect(
        file.prepare("select actor, action, dataType from audit_log").all(),
      ).toContainEqual({
        actor: "operator",
        action: "erase",
        dataType: "shop",
      });

      // Uninstalled so long ago that everything is to be erased at once: no
      // worker may be running.
      const expired = "expired.myshopify.com";
      const generated = file.prepare(
        "insert into generated_product (shop, runId, createdAt, status) values (?, 'run', ?, 'completed')",
      );
      for (const name of [expired, otherShop])
        generated.run(name, ago(40 * day).getTime());
      await replay("app/uninstalled", expired, ago(29 * day).toISOString());
      expect(
        file.prepare("select shop from generated_product").pluck().all(),
      ).toEqual([otherShop]);
      expect(
        file.prepare("select shop from shop_uninstall").pluck().all(),
      ).not.toContain(expired);
      // The record of the command stays, without the name of the store.
      expect(
        file
          .prepare(
            "select shop, dataType from audit_log where actor = 'operator'",
          )
          .all(),
      ).toContainEqual({ shop: null, dataType: "run_input" });
      file.close();
    } finally {
      rmSync(directory, { recursive: true });
    }
  },
);

const audited = () =>
  db
    .select()
    .from(auditLog)
    .orderBy(auditLog.id)
    .all()
    .map(({ shop, actor, action, dataType }) =>
      [shop, actor, action, dataType].join(" "),
    );

test("processes a delivery once and keeps only its ID for a day", async () => {
  addSession(shop, ago(hour));
  registerTestCustomer(shop, customerGid(1));
  const webhookId = randomUUID();
  await redact(1, [101], { webhookId });
  expect(getTestCustomerIds(shop)).toEqual([]);

  // Registered again since: the redelivery is not processed.
  registerTestCustomer(shop, customerGid(1));
  expect(await redact(1, [101], { webhookId })).toBe(200);
  expect(getTestCustomerIds(shop)).toEqual([customerGid(1)]);
  expect(audited()).toEqual([`${shop} shopify erase customer`]);

  const [stored] = db.select().from(deliveries).all();
  expect(stored).toEqual({ webhookId, processedAt: expect.any(Date) });
  const kept = () => db.select().from(deliveries).all().length;
  const expiry = stored.processedAt.getTime() + day;
  eraseExpiredData(new Date(expiry - 1));
  expect(kept()).toBe(1);
  eraseExpiredData(new Date(expiry));
  expect(kept()).toBe(0);

  // Another delivery is a request of its own.
  await redact(1, [101]);
  expect(getTestCustomerIds(shop)).toEqual([]);
});

test("does not take a rejected or failed delivery for processed", async () => {
  addSession(shop, ago(hour));
  registerTestCustomer(shop, customerGid(1));
  const webhookId = randomUUID();
  expect(await redact(1, [], { webhookId, signature: "aW52YWxpZA==" })).toBe(
    401,
  );
  expect(
    await deliver("customers/redact", { customer: 1 }, { webhookId }),
  ).toBe(400);
  db.run(
    sql`create trigger fail before delete on test_customer begin select raise(abort, 'failed'); end`,
  );
  await expect(redact(1, [], { webhookId })).rejects.toThrow();
  db.run(sql`drop trigger fail`);
  expect(db.select().from(deliveries).all()).toEqual([]);
  expect(audited()).toEqual([]);

  expect(await redact(1, [], { webhookId })).toBe(200);
  expect(getTestCustomerIds(shop)).toEqual([]);
});

test("late requests of before an uninstall spare the data of a reinstall", async () => {
  addSession(shop, ago(30 * hour));
  await deliver("app/uninstalled", {}, { at: ago(20 * hour) });
  addSession(shop, ago(10 * hour));
  registerTestCustomer(shop, customerGid(1));
  const recent = orderRun([{ customer: 1, order: 101 }], { note: "new" });

  const late = { at: ago(25 * hour) };
  await redact(1, [101], late);
  expect(getTestCustomerIds(shop)).toEqual([customerGid(1)]);
  expect(getGenerationJob(shop, recent)?.note).toBe("new");
  // Nothing of its time is left, so the customer is not recorded again.
  await requestData(1, [101], 1, late);
  expect(requestOf("1")).toMatchObject({
    customerId: null,
    email: null,
    orderIds: null,
    emailMatches: null,
  });
  expect(JSON.stringify(getDataRequestAnswer(shop, "1"))).not.toContain("gid:");

  // Requests made after the reinstall concern the new data.
  await requestData(1, [101], 2);
  expect(getDataRequestAnswer(shop, "2")?.data.registrations).toHaveLength(1);
  await redact(1, [101]);
  expect(getTestCustomerIds(shop)).toEqual([]);
});

test("an open request does not disclose what a reinstall recorded later", async () => {
  addSession(shop, ago(72 * hour));
  registerTestCustomer(shop, customerGid(1));
  const old = customerRun([1]);
  db.update(testCustomers)
    .set({ registeredAt: ago(60 * hour) })
    .run();
  db.update(customers)
    .set({ createdAt: ago(60 * hour) })
    .run();
  setJob(old, { queuedAt: ago(60 * hour) });
  await requestData(1, [], 1, { at: ago(55 * hour) });
  await deliver("app/uninstalled", {}, { at: ago(48 * hour) });
  addSession(shop, ago(40 * hour));
  registerTestCustomer(shop, customerGid(1));
  orderRun([{ customer: 1, order: 101 }], { note: "new" });

  const answer = () => getDataRequestAnswer(shop, "1");
  // Those of before the uninstall are still recorded until shop/redact.
  expect(answer()?.data).toMatchObject({
    registrations: [],
    generatedCustomers: [{ runId: old }],
    generatedOrders: [],
    runs: [{ runId: old }],
  });
  await deliver("shop/redact");
  // A second uninstall sets aside nothing of the reinstall either.
  await deliver("app/uninstalled");
  expect(answer()?.data).toEqual({
    registrations: [],
    generatedCustomers: [],
    generatedOrders: [],
    runs: [],
  });
  expect(answer()?.heldData).toMatchObject([
    { registrations: [{ customerId: customerGid(1) }] },
    { generatedCustomers: [{ runId: old }] },
  ]);
  expect(JSON.stringify(answer())).not.toMatch(/new|101/);
});

test("saves nothing about the customer again once the store is erased", async () => {
  addSession(shop, ago(72 * hour));
  registerTestCustomer(shop, customerGid(1));
  await deliver("app/uninstalled", {}, { at: ago(48 * hour) });
  await deliver("shop/redact");
  await requestData(1, [101], 1, { at: ago(50 * hour) });
  expect(requestOf("1")).toMatchObject({
    customerId: null,
    orderIds: null,
    completedAt: null,
  });
  // Still answered, but no trace is left after it.
  expect(completeDataRequest(shop, "1")).toBe(true);
  expect(getDataRequests()).toEqual([]);
  await redact(1);
  expect(JSON.stringify(db.select().from(auditLog).all())).not.toContain(shop);
});

test.each([false, true])(
  "erases an uninstalled store in time without shop/redact (reinstalled: %s)",
  async (reinstalled) => {
    const at = ago(hour);
    const old = customerRun([1]);
    db.update(customers)
      .set({ createdAt: ago(2 * hour) })
      .run();
    setJob(old, { queuedAt: ago(2 * hour) });
    const other = customerRun([1], { inShop: otherShop });
    await requestData(1, [], 1, { at: ago(2 * hour) });
    addSession(shop, ago(2 * hour));
    await deliver("app/uninstalled", {}, { at });
    if (reinstalled) {
      addSession(shop, new Date());
      customerRun([2]);
    }
    const deadline = at.getTime() + limit;
    eraseExpiredData(new Date(deadline - 1));
    expect(getCustomerRun(shop, old)).toHaveLength(1);
    expect(requestOf("1")).toBeDefined();

    eraseExpiredData(new Date(deadline));
    expect(getCustomerRun(shop, old)).toEqual([]);
    expect(requestOf("1")).toBeUndefined();
    expect(db.select().from(uninstalls).all()).toEqual([]);
    expect(getCustomerRun(otherShop, other)).toHaveLength(1);
    const left = [...tables, auditLog].flatMap((table) =>
      db.select().from(table).where(eq(table.shop, shop)).all(),
    );
    if (reinstalled) {
      expect(sessionCount(shop)).toBe(1);
      expect(
        db.select().from(customers).where(eq(customers.shop, shop)).all(),
      ).toMatchObject([{ customerId: customerGid(2) }]);
    } else expect(left).toEqual([]);
  },
);

test("forgets a closed request after 90 days and keeps an open one", async () => {
  addSession(shop, ago(hour));
  customerRun([1, 2]);
  await requestData(1, [], 1);
  await requestData(2, [], 2);
  completeDataRequest(shop, "1");
  const expiry = requestOf("1")!.completedAt!.getTime() + 90 * day;
  eraseExpiredData(new Date(expiry - 1));
  expect(requestOf("1")).toBeDefined();
  eraseExpiredData(new Date(expiry));
  expect(getDataRequests()).toMatchObject([
    { requestId: "2", customerId: customerGid(2) },
  ]);
});

test("erases the audit log of a store but not that of a reinstall", async () => {
  const user = (inShop: string) =>
    recordUserAudit(
      { session: { shop: inShop }, sessionToken: { sub: "7" } },
      "view",
      "customer",
    );
  addSession(shop, ago(120 * hour));
  user(shop);
  user(otherShop);
  db.update(auditLog)
    .set({ at: ago(110 * hour) })
    .run();
  await deliver("app/uninstalled", {}, { at: ago(100 * hour) });
  addSession(shop, ago(90 * hour));
  user(shop);
  await deliver("shop/redact", {}, { at: ago(52 * hour) });
  expect(audited()).toEqual([
    `${otherShop} user view customer`,
    `${shop} user view customer`,
    `${shop} shopify erase shop`,
  ]);

  // Not used again: the erasure is recorded without naming the store.
  await deliver("app/uninstalled", {}, { at: ago(48 * hour) });
  await deliver("shop/redact");
  expect(audited()).toEqual([
    `${otherShop} user view customer`,
    " shopify erase shop",
  ]);
});

test("writes neither the store nor the payload to the server's log", async () => {
  addSession(shop, ago(hour));
  await requestData(1, [101]);
  await redact(1, [101]);
  await deliver("customers/data_request", { customer: person(1) });
  await deliver("app/uninstalled");
  await deliver("shop/redact");
  const logged = JSON.stringify([
    vi.mocked(console.log).mock.calls,
    vi.mocked(console.error).mock.calls,
  ]);
  expect(logged).toContain("webhook");
  expect(logged).not.toMatch(/myshopify|person1|101|9999/);
});

test("late requests spare a reinstall when the uninstall is no longer recorded", async () => {
  registerTestCustomer(shop, customerGid(1));
  await deliver("app/uninstalled", {}, { at: ago(50 * hour) });
  await deliver("shop/redact", {}, { at: ago(2 * hour) });
  expect(db.select().from(uninstalls).all()).toEqual([]);
  addSession(shop, ago(hour));
  registerTestCustomer(shop, customerGid(1));
  const recent = orderRun([{ customer: 1, order: 101 }], { note: "new" });

  const late = { at: ago(51 * hour) };
  await redact(1, [101], late);
  expect(getTestCustomerIds(shop)).toEqual([customerGid(1)]);
  expect(getGenerationJob(shop, recent)?.note).toBe("new");
  await requestData(1, [101], 1, late);
  expect(requestOf("1")).toMatchObject({
    customerId: null,
    email: null,
    orderIds: null,
    emailMatches: null,
  });
  expect(JSON.stringify(getDataRequestAnswer(shop, "1"))).not.toMatch(
    /gid:|new/,
  );

  // A new request that only succeeds at Shopify's last retry is complete.
  const retried = { at: ago(4 * hour) };
  await requestData(1, [101], 2, retried);
  expect(getDataRequestAnswer(shop, "2")?.data).toMatchObject({
    registrations: [{ customerId: customerGid(1) }],
    generatedOrders: [{ orderId: orderGid(101) }],
    runs: [{ note: "new" }],
  });
  await redact(1, [101], retried);
  expect(getTestCustomerIds(shop)).toEqual([]);
  expect(getOrderRun(shop, recent)).toEqual([]);
});

test("a late request covers what was recorded until it was made", async () => {
  addSession(shop, ago(10 * day));
  const old = recordedAt(customerRun([1]), ago(5 * day));
  const recent = customerRun([1]);
  const late = { at: ago(2 * day) };
  await requestData(1, [], 1, late);
  expect(
    getDataRequestAnswer(shop, "1")?.data.generatedCustomers,
  ).toMatchObject([{ runId: old }]);
  await redact(1, [], late);
  expect(getCustomerRun(shop, old)).toEqual([]);
  expect(getCustomerRun(shop, recent)).toHaveLength(1);
});

/** Used until day 0, from 1 to 20 and from 21: one run of each time. */
function reinstalledTwice(start: number, inUse: boolean) {
  const at = (days: number) => new Date(start + days * day);
  const runs = [-1, 10, 22]
    .slice(0, inUse ? 3 : 2)
    .map((days, index) => recordedAt(customerRun([index + 1]), at(days)));
  if (inUse) addSession(shop, at(21));
  return {
    at,
    left: () => runs.map((runId) => getCustomerRun(shop, runId).length),
  };
}
const uninstallCount = () => db.select().from(uninstalls).all().length;

test.each([
  ["in use", true, false],
  ["in use, notices out of order", true, true],
  ["not in use", false, false],
  ["not in use, notices out of order", false, true],
])(
  "every uninstall keeps its own deadline without shop/redact (%s)",
  async (_, inUse, reversed) => {
    const { at, left } = reinstalledTwice(Date.now() - 23 * day, inUse);
    const kept = inUse ? [1] : [];
    for (const days of reversed ? [20, 0] : [0, 20])
      await deliver("app/uninstalled", {}, { at: at(days) });
    eraseExpiredData(new Date(at(28).getTime() - 1));
    expect(left()).toEqual([1, 1, ...kept]);
    eraseExpiredData(at(28));
    expect(left()).toEqual([0, 1, ...kept]);
    eraseExpiredData(new Date(at(48).getTime() - 1));
    expect(left()).toEqual([0, 1, ...kept]);
    eraseExpiredData(at(48));
    expect(left()).toEqual([0, 0, ...kept]);
    expect(sessionCount(shop)).toBe(kept.length);
    expect(uninstallCount()).toBe(0);
  },
);

test.each([true, false])(
  "shop/redact of an earlier uninstall leaves the later one its deadline (in use: %s)",
  async (inUse) => {
    const { at, left } = reinstalledTwice(Date.now() - 23 * day, inUse);
    const kept = inUse ? [1] : [];
    await deliver("app/uninstalled", {}, { at: at(20) });
    await deliver("app/uninstalled", {}, { at: at(0) });
    // Made while the app was in use for the second time.
    await requestData(2, [], 2, { at: at(15) });
    await deliver("shop/redact", {}, { at: at(2) });
    await deliver("shop/redact", {}, { at: at(2) });
    expect(left()).toEqual([0, 1, ...kept]);
    expect(requestOf("2")).toMatchObject({ heldData: null, eraseBy: null });

    eraseExpiredData(at(28));
    expect(left()).toEqual([0, 1, ...kept]);
    eraseExpiredData(at(48));
    expect(left()).toEqual([0, 0, ...kept]);
    expect(uninstallCount()).toBe(0);
  },
);

test.each([true, false])(
  "shop/redact of a later uninstall can arrive first (in use: %s)",
  async (inUse) => {
    const { at, left } = reinstalledTwice(Date.now() - 23 * day, inUse);
    const kept = inUse ? [1] : [];
    await deliver("app/uninstalled", {}, { at: at(0) });
    await deliver("app/uninstalled", {}, { at: at(20) });
    await deliver("shop/redact", {}, { at: at(22) });
    expect(left()).toEqual([0, 0, ...kept]);
    await deliver("shop/redact", {}, { at: at(2) });
    eraseExpiredData(at(48));
    expect(left()).toEqual([0, 0, ...kept]);
    expect(sessionCount(shop)).toBe(kept.length);
    expect(uninstallCount()).toBe(0);
  },
);

test("shop/redact without its uninstall notice spares the next use", async () => {
  const { at, left } = reinstalledTwice(Date.now() - 23 * day, false);
  await deliver("app/uninstalled", {}, { at: at(20) });
  await deliver("shop/redact", {}, { at: at(2) });
  expect(left()).toEqual([0, 1]);
  eraseExpiredData(at(48));
  expect(left()).toEqual([0, 0]);
});

test("the first uninstall after a request limits it, whatever the order", async () => {
  recordedAt(customerRun([1]), ago(12 * hour));
  const between = recordedAt(customerRun([1]), ago(4 * hour));
  await requestData(1, [], 1, { at: ago(10 * hour) });
  await deliver("app/uninstalled", {}, { at: ago(2 * hour) });
  await deliver("app/uninstalled", {}, { at: ago(6 * hour) });
  addSession(shop, ago(hour));
  await requestData(1, [], 2, { at: ago(10 * hour) });
  await requestData(1, [], 3, { at: ago(5 * hour) });

  const runsOf = (id: string) =>
    getDataRequestAnswer(shop, id)?.data.generatedCustomers.map(
      ({ runId }) => runId,
    );
  expect(runsOf("1")).toHaveLength(1);
  expect(runsOf("1")).not.toContain(between);
  expect(runsOf("2")).toEqual(runsOf("1"));
  expect(runsOf("3")).toContain(between);
  await redact(1, [], { at: ago(10 * hour) });
  expect(getCustomerRun(shop, between)).toHaveLength(1);
});

test("a late request ends at its own time, not at a later uninstall", async () => {
  // Uninstalled 100 hours ago and erased; no record of it is left.
  await deliver("app/uninstalled", {}, { at: ago(100 * hour) });
  await deliver("shop/redact", {}, { at: ago(52 * hour) });
  expect(uninstallCount()).toBe(0);
  // Used again, uninstalled 10 hours ago and in use once more.
  const between = orderRun([{ customer: 1, order: 101 }]);
  setJob(between, { queuedAt: ago(20 * hour) });
  db.update(orders)
    .set({ attemptedAt: ago(20 * hour) })
    .run();
  const generated = recordedAt(customerRun([1]), ago(20 * hour));
  await deliver("app/uninstalled", {}, { at: ago(10 * hour) });
  addSession(shop, ago(9 * hour));
  registerTestCustomer(shop, customerGid(1));
  const recent = customerRun([1]);
  expect(uninstallCount()).toBe(1);

  const late = { at: ago(101 * hour) };
  await requestData(1, [101], 1, late);
  expect(requestOf("1")).toMatchObject({ customerId: null, orderIds: null });
  expect(JSON.stringify(getDataRequestAnswer(shop, "1"))).not.toContain("gid:");
  await redact(1, [101], late);
  expect(getOrderRun(shop, between)).toHaveLength(1);
  expect(getCustomerRun(shop, generated)).toHaveLength(1);
  expect(getCustomerRun(shop, recent)).toHaveLength(1);
  expect(getTestCustomerIds(shop)).toEqual([customerGid(1)]);

  // Within a day the uninstall still limits a request made before it.
  const before = { at: ago(11 * hour) };
  await requestData(1, [101], 2, before);
  expect(getDataRequestAnswer(shop, "2")?.data).toMatchObject({
    registrations: [],
    generatedCustomers: [{ runId: generated }],
    generatedOrders: [{ runId: between }],
  });
  await redact(1, [101], before);
  expect(getOrderRun(shop, between)).toEqual([]);
  expect(getCustomerRun(shop, generated)).toEqual([]);
  expect(getCustomerRun(shop, recent)).toHaveLength(1);
  // A new request concerns everything.
  await redact(1);
  expect(getCustomerRun(shop, recent)).toEqual([]);
  expect(getTestCustomerIds(shop)).toEqual([]);
});

/** A request from the app's page, with a session token as Shopify signs it. */
function pageRequest() {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const content = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    iss: `https://${shop}/admin`,
    dest: `https://${shop}`,
    aud: "test-key",
    sub: "7",
    exp: now + 60,
    nbf: now - 1,
    iat: now - 1,
    jti: randomUUID(),
    sid: randomUUID(),
  })}`;
  const signature = createHmac("sha256", secret)
    .update(content)
    .digest("base64url");
  return new Request("https://app.example/app", {
    headers: { Authorization: `Bearer ${content}.${signature}` },
  });
}
const shopifyAnswers = (status: number, body: object) =>
  network.fetch
    .mockClear()
    .mockImplementation(async () => Response.json(body, { status }));
const issuedToken = (token: string, refreshToken: string) => ({
  access_token: token,
  scope: "write_orders",
  expires_in: 3600,
  refresh_token: refreshToken,
  refresh_token_expires_in: 7200,
});
/** Shopify issues the next token, but its answer waits until released. */
function delayedToken() {
  let release = () => {};
  const asked = new Promise<void>((resolve) => {
    network.fetch.mockImplementationOnce(() => {
      resolve();
      return new Promise((answer) => {
        release = () =>
          answer(Response.json(issuedToken("late", "late-refresh")));
      });
    });
  });
  return { asked, release: () => release() };
}
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
/** Shopify refuses the access token, as after an uninstall. */
async function refusedQuery(
  admin: Awaited<ReturnType<typeof authenticate.admin>>["admin"],
) {
  shopifyAnswers(401, { errors: "Invalid API key" });
  const error: unknown = await admin
    .graphql("{ shop { id } }")
    .catch((thrown: unknown) => thrown);
  expect((error as Response).status).toBe(401);
  expect(network.fetch).toHaveBeenCalled();
}
const storeRefused = (refreshToken = "refresh") =>
  db
    .update(sessions)
    .set({ accessToken: "", refreshToken, updatedAt: new Date() })
    .where(eq(sessions.shop, shop))
    .run();

test.each(["before", "after"])(
  "leaves no session when a token is refused %s the uninstall notice",
  async (order) => {
    const at = ago(48 * hour);
    addSession(shop, ago(72 * hour));
    customerRun([1]);
    const { admin } = await authenticate.admin(pageRequest());
    if (order === "before") await refusedQuery(admin);
    expect(await deliver("app/uninstalled", {}, { at })).toBe(200);
    if (order === "after") await refusedQuery(admin);
    expect(sessionCount(shop)).toBe(0);

    // Recorded after the uninstall, but not of a reinstall.
    recordUserAudit(
      { session: { shop }, sessionToken: { sub: "7" } },
      "view",
      "customer",
    );
    expect(await deliver("shop/redact")).toBe(200);
    for (const table of [customers, jobs, sessions, uninstalls])
      expect(db.select().from(table).all()).toEqual([]);
    expect(
      db.select().from(auditLog).where(eq(auditLog.shop, shop)).all(),
    ).toEqual([]);
    const logged = JSON.stringify([
      vi.mocked(console.log).mock.calls,
      vi.mocked(console.error).mock.calls,
    ]);
    expect(logged).not.toMatch(/myshopify|"token"|"refresh"/);
  },
);

test("a token refused late leaves the session stored since", async () => {
  addSession(shop, ago(hour));
  const { admin } = await authenticate.admin(pageRequest());
  await deliver("app/uninstalled");
  addSession(shop, new Date());
  db.update(sessions).set({ accessToken: "new", refreshToken: "new" }).run();
  await refusedQuery(admin);
  expect(db.select().from(sessions).all()).toMatchObject([
    { accessToken: "new", refreshToken: "new" },
  ]);
});

test("gets a new token after one was refused while installed", async () => {
  addSession(shop, ago(hour));
  await refusedQuery((await authenticate.admin(pageRequest())).admin);
  expect(sessionCount(shop)).toBe(0);
  shopifyAnswers(200, issuedToken("new", "renewed"));
  await authenticate.admin(pageRequest());
  expect(db.select().from(sessions).all()).toMatchObject([
    { shop, accessToken: "new", refreshToken: "renewed" },
  ]);
});

test.each(["app/uninstalled", "shop/redact", "deadline"] as const)(
  "%s deletes a refused session stored after the uninstall",
  async (cause) => {
    const uninstalledAt = ago(cause === "deadline" ? limit : 48 * hour);
    addSession(shop, ago(hour));
    addSession(otherShop, ago(hour));
    customerRun([1]);
    storeRefused();
    if (cause !== "app/uninstalled")
      db.insert(uninstalls).values({ shop, uninstalledAt }).run();
    if (cause === "deadline") eraseExpiredData();
    else
      await deliver(
        cause,
        {},
        cause === "app/uninstalled" ? { at: uninstalledAt } : {},
      );
    expect(sessionCount(shop)).toBe(0);
    expect(sessionCount(otherShop)).toBe(1);
    // What came after the uninstall goes too: this is not a reinstall.
    if (cause !== "app/uninstalled")
      expect(db.select().from(customers).all()).toEqual([]);
  },
);

test("only a session with an access token counts as an installation", () => {
  expect(hasShopSession(shop)).toBe(false);
  // Expired, but its refresh token can renew it.
  addSession(shop, ago(hour), true);
  expect(hasShopSession(shop)).toBe(true);
  storeRefused();
  expect(hasShopSession(shop)).toBe(false);
});

const authentications = {
  "a new token": () => authenticate.admin(pageRequest()),
  "a refreshed token": () => {
    addSession(shop, ago(hour), true);
    return unauthenticated.admin(shop);
  },
};
test.each(
  (["a new token", "a refreshed token"] as const).flatMap((kind) =>
    (["before", "after"] as const).map((order) => [kind, order] as const),
  ),
)(
  "%s asked for before an uninstall and stored %s its notice does not stay",
  async (kind, order) => {
    const token = delayedToken();
    const authenticated = authentications[kind]();
    await token.asked;
    await pause();
    const at = new Date();
    await pause();
    if (order === "before") {
      token.release();
      await authenticated;
      expect(sessionCount(shop)).toBe(1);
    }
    expect(await deliver("app/uninstalled", {}, { at })).toBe(200);
    if (order === "after") {
      token.release();
      await authenticated;
    }
    expect(sessionCount(shop)).toBe(0);
    expect(hasShopSession(shop)).toBe(false);
  },
);

test("a token asked for before an uninstall does not replace that of a reinstall", async () => {
  const token = delayedToken();
  const authenticated = authenticate.admin(pageRequest());
  await token.asked;
  await pause();
  const at = new Date();
  await deliver("app/uninstalled", {}, { at });
  await pause();

  shopifyAnswers(200, issuedToken("new", "renewed"));
  await authenticate.admin(pageRequest());
  token.release();
  await authenticated;
  // Nor does a late redelivery delete it.
  await deliver("app/uninstalled", {}, { at });
  expect(db.select().from(sessions).all()).toMatchObject([
    { accessToken: "new", refreshToken: "renewed" },
  ]);
});

/** Runs something while the SDK's adapter stores a session. */
function duringStoring(when: "before" | "after", run: () => Promise<unknown>) {
  const original = DrizzleSessionStorageSQLite.prototype.storeSession;
  const spy = vi
    .spyOn(DrizzleSessionStorageSQLite.prototype, "storeSession")
    .mockImplementationOnce(async function (
      this: DrizzleSessionStorageSQLite,
      session,
    ) {
      if (when === "before") await run();
      const stored = await original.call(this, session);
      if (when === "after") await run();
      return stored;
    });
  return () => spy.mockRestore();
}

test.each(["before", "after"] as const)(
  "a session is not kept when the uninstall notice is processed just %s it is written",
  async (when) => {
    const restore = duringStoring(when, async () => {
      expect(sessionCount(shop)).toBe(when === "before" ? 0 : 1);
      // The adapter dates it when it is written, later than the uninstall.
      const at = new Date();
      db.update(sessions)
        .set({ updatedAt: new Date(at.getTime() + 1000) })
        .run();
      await deliver("app/uninstalled", {}, { at });
      expect(sessionCount(shop)).toBe(when === "before" ? 0 : 1);
    });
    shopifyAnswers(200, issuedToken("late", "late-refresh"));
    await authenticate.admin(pageRequest());
    restore();
    expect(sessionCount(shop)).toBe(0);
  },
);

test.each([true, false])(
  "leaves a session stored meanwhile by another authentication (uninstalled: %s)",
  async (uninstall) => {
    const storedAt = new Date(Date.now() + 1000);
    const restore = duringStoring("after", async () => {
      if (uninstall) await deliver("app/uninstalled", {}, { at: new Date() });
      db.delete(sessions).run();
      addSession(shop, storedAt);
    });
    shopifyAnswers(200, issuedToken("late", "late-refresh"));
    await authenticate.admin(pageRequest());
    restore();
    expect(db.select().from(sessions).all()).toMatchObject([
      { accessToken: "token", refreshToken: "refresh", updatedAt: storedAt },
    ]);
  },
);
