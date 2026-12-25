import { randomUUID } from "node:crypto";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { afterAll, expect, test, vi } from "vitest";

import {
  reserveCustomerRun,
  transitionCustomer,
} from "../app/db/generated-customers.server";
import { getCleanupRows } from "../app/db/generated-data-cleanup.server";
import {
  getTestCustomerIds,
  registerTestCustomer,
} from "../app/db/test-customers.server";
import { action, loader } from "../app/routes/app.test-customers";
import { action as search } from "../app/routes/app.test-customers_.search";
import { action as uninstalled } from "../app/routes/webhooks.app.uninstalled";
import { toCustomerSearchQuery } from "../app/services/shopify/store-customers.server";
import { authenticate, authenticateWebhookOnly } from "../app/shopify.server";
import { developmentStoreAdmin } from "./development-store";

const sqlite = vi.hoisted(() => ({ close: () => {} }));
vi.mock("../app/shopify.server", () => ({
  authenticate: { admin: vi.fn() },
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

const response = (data: object) => Response.json({ data });
const devStore = () =>
  response({ shop: { plan: { partnerDevelopment: true } } });
const existing = "gid://shopify/Customer/900";
const generated = "gid://shopify/Customer/901";
const url = new URL("https://test.example/app/test-customers");

function setup() {
  const shop = `${randomUUID()}.myshopify.com`;
  const graphql = vi.fn<AdminApiContext["graphql"]>();
  const context = {
    admin: { graphql } as unknown as AdminApiContext,
    session: { shop, isOnline: false },
  };
  const authenticated = () =>
    vi
      .mocked(authenticate.admin)
      .mockResolvedValueOnce(
        context as Awaited<ReturnType<typeof authenticate.admin>>,
      );
  const authenticatedRead = () =>
    vi.mocked(authenticate.admin).mockResolvedValueOnce({
      ...context,
      admin: developmentStoreAdmin(context.admin),
    } as Awaited<ReturnType<typeof authenticate.admin>>);
  return {
    shop,
    graphql,
    async submit(fields: Record<string, string>) {
      authenticated();
      const request = new Request(url, {
        method: "POST",
        body: new URLSearchParams(fields),
      });
      const result = (await action({
        request,
        url,
      } as unknown as ActionFunctionArgs)) as
        Response | { data: object; init?: { status?: number } | null };
      return result instanceof Response
        ? { status: result.status, ...(await result.json()) }
        : { status: result.init?.status ?? 200, ...result.data };
    },
    async search(term: string) {
      authenticatedRead();
      const request = new Request(`${url}/search`, {
        method: "POST",
        body: new URLSearchParams({ term }),
      });
      return (await search({ request } as ActionFunctionArgs)).data;
    },
    async list() {
      authenticatedRead();
      return (await loader({ request: new Request(url) } as LoaderFunctionArgs))
        .data;
    },
  };
}

test("builds a search that reads the input only as words to match", () => {
  expect(toCustomerSearchQuery("")).toBeNull();
  expect(toCustomerSearchQuery("  ")).toBeNull();
  expect(toCustomerSearchQuery("Taro")).toBe("taro*");
  expect(toCustomerSearchQuery("山田　太郎")).toBe("山田* 太郎*");
  // Fields, connectives, modifiers and groups are never formed.
  expect(toCustomerSearchQuery('email:a OR -x (y) "z"')).toBe(
    'email\\:a* or* x* \\(y\\)* z\\"*',
  );
  expect(toCustomerSearchQuery("a\\b 2 3 4 5 6")).toBe("a\\\\b* 2* 3* 4* 5*");
});

test("searches every customer of the store and tells the kinds apart", async () => {
  const store = setup();
  const [row] = reserveCustomerRun(store.shop, randomUUID(), 1);
  transitionCustomer(row, "address_failed", generated);
  registerTestCustomer(store.shop, existing);
  const node = (id: string) => ({
    id,
    firstName: "太郎",
    lastName: "山田",
    displayName: "太郎 山田",
    defaultEmailAddress: { emailAddress: "taro@example.com" },
  });
  const other = "gid://shopify/Customer/902";
  store.graphql.mockResolvedValueOnce(
    response({
      customers: {
        nodes: [existing, generated, other].map(node),
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    }),
  );
  const result = await store.search("山田");
  expect(store.graphql.mock.calls[0][1]?.variables).toEqual({
    first: 20,
    after: null,
    query: "山田*",
    sortKey: "RELEVANCE",
    reverse: false,
  });
  expect(result.customers.map(({ id, kind }) => [id, kind])).toEqual([
    [existing, "registered"],
    [generated, "generated"],
    [other, "unregistered"],
  ]);
  expect(result.customers[0]).toMatchObject({
    name: "山田 太郎",
    email: "taro@example.com",
  });

  // An empty term lists the newest.
  store.graphql.mockResolvedValueOnce(
    response({
      customers: {
        nodes: [],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    }),
  );
  await store.search("");
  expect(store.graphql.mock.calls[1][1]?.variables).toMatchObject({
    query: null,
    sortKey: "CREATED_AT",
    reverse: true,
  });
  store.graphql.mockRejectedValueOnce(new Error("network"));
  expect((await store.search("x")).message).toContain("検索できませんでした");
});

test("registers only confirmed existing customers of the store and unregisters them", async () => {
  const store = setup();
  const [row] = reserveCustomerRun(store.shop, randomUUID(), 1);
  transitionCustomer(row, "completed", generated);
  const register = (customerId: string, confirmed = "true") =>
    store.submit({ intent: "register", customerId, confirmed });

  // Not a development store: nothing is registered.
  store.graphql.mockResolvedValueOnce(
    response({ shop: { plan: { partnerDevelopment: false } } }),
  );
  expect((await register(existing)).status).toBe(403);
  // Without the confirmation, for a malformed ID or a generated customer.
  store.graphql.mockResolvedValueOnce(devStore());
  expect((await register(existing, "")).status).toBe(400);
  store.graphql.mockResolvedValueOnce(devStore());
  expect((await register("gid://shopify/Order/1")).status).toBe(400);
  store.graphql.mockResolvedValueOnce(devStore());
  expect((await register(generated)).status).toBe(400);
  // Not found in the authenticated store, such as one of another store.
  store.graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(response({ customer: null }));
  expect((await register(existing)).status).toBe(404);
  expect(getTestCustomerIds(store.shop)).toEqual([]);

  store.graphql
    .mockResolvedValueOnce(devStore())
    .mockResolvedValueOnce(response({ customer: { id: existing } }));
  expect(await register(existing)).toMatchObject({
    status: 200,
    tone: "success",
  });
  expect(store.graphql.mock.lastCall?.[1]?.variables).toEqual({ id: existing });
  // Registering again keeps a single registration.
  store.graphql.mockResolvedValueOnce(devStore());
  expect((await register(existing)).message).toContain("登録済み");
  expect(getTestCustomerIds(store.shop)).toEqual([existing]);
  expect(getTestCustomerIds("other.myshopify.com")).toEqual([]);

  // Names are read for display only; a missing customer is still listed.
  store.graphql.mockResolvedValueOnce(response({ nodes: [null] }));
  expect((await store.list()).customers).toMatchObject([
    { id: existing, name: null, email: null },
  ]);

  // Unregistering removes the registration and sends nothing to Shopify.
  store.graphql.mockReset();
  store.graphql.mockResolvedValueOnce(devStore());
  expect(
    await store.submit({ intent: "unregister", customerId: existing }),
  ).toMatchObject({ status: 200, tone: "success" });
  expect(store.graphql).toHaveBeenCalledTimes(1);
  expect(getTestCustomerIds(store.shop)).toEqual([]);
  store.graphql.mockResolvedValueOnce(devStore());
  expect(
    (await store.submit({ intent: "unregister", customerId: existing })).status,
  ).toBe(404);
  // Registered customers are never among the app's deletion targets.
  expect(
    getCleanupRows(store.shop, row.runId, "customers").map(({ id }) => id),
  ).toEqual([generated]);
});

test("removes the registrations made up to an uninstall", async () => {
  const store = setup();
  registerTestCustomer(store.shop, existing);
  registerTestCustomer("kept.myshopify.com", existing);
  const uninstall = async (triggeredAt: string) => {
    vi.mocked(authenticateWebhookOnly).mockResolvedValueOnce({
      shop: store.shop,
      session: undefined,
      topic: "APP_UNINSTALLED",
      webhookId: randomUUID(),
      triggeredAt,
    } as unknown as Awaited<ReturnType<typeof authenticateWebhookOnly>>);
    const request = new Request(
      "https://app.example/webhooks/app/uninstalled",
      {
        method: "POST",
      },
    );
    const result = await uninstalled({ request } as ActionFunctionArgs);
    expect(result.status).toBe(200);
  };
  // A delivery triggered before the registration leaves it alone.
  await uninstall(new Date(Date.now() - 60_000).toISOString());
  expect(getTestCustomerIds(store.shop)).toEqual([existing]);
  await uninstall(new Date().toISOString());
  expect(getTestCustomerIds(store.shop)).toEqual([]);
  expect(getTestCustomerIds("kept.myshopify.com")).toEqual([existing]);
});
