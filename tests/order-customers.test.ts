import { randomUUID } from "node:crypto";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import type { ActionFunctionArgs } from "react-router";
import { afterAll, expect, test, vi } from "vitest";

import {
  reserveCustomerRun,
  transitionCustomer,
} from "../app/db/generated-customers.server";
import { registerTestCustomer } from "../app/db/test-customers.server";
import {
  markRegistered,
  nextCustomerCursor,
  receiveCustomerResults,
  type CustomerResults,
  type OrderCustomer,
} from "../app/order-customers";
import {
  action as search,
  normalCustomerPagesMax,
} from "../app/routes/app.orders_.customers";
import { authenticate } from "../app/shopify.server";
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

const response = (data: object) => Response.json({ data });
const gid = (n: number) => `gid://shopify/Customer/${n}`;
const node = (id: string, firstName = "太郎") => ({
  id,
  firstName,
  lastName: "山田",
  displayName: `${firstName} 山田`,
  defaultEmailAddress: { emailAddress: `${id.split("/").at(-1)}@example.com` },
});

function setup() {
  const shop = `${randomUUID()}.myshopify.com`;
  const graphql = vi.fn<AdminApiContext["graphql"]>();
  const context = {
    admin: developmentStoreAdmin({ graphql } as unknown as AdminApiContext),
    session: { shop, isOnline: false },
  };
  return {
    shop,
    graphql,
    /** Generated customers, completed (usable) unless said otherwise. */
    seed(ids: string[], status: "completed" | "address_failed" = "completed") {
      reserveCustomerRun(shop, randomUUID(), ids.length).forEach((row, index) =>
        transitionCustomer(row, status, ids[index]),
      );
    },
    async search(fields: Record<string, string>) {
      vi.mocked(authenticate.admin).mockResolvedValueOnce(
        context as Awaited<ReturnType<typeof authenticate.admin>>,
      );
      const request = new Request("https://test.example/app/orders/customers", {
        method: "POST",
        body: new URLSearchParams(fields),
      });
      const result = await search({ request } as ActionFunctionArgs);
      return { status: result.init?.status ?? 200, ...result.data };
    },
  };
}

test("refuses an unknown filter or a malformed cursor without asking Shopify", async () => {
  const store = setup();
  const inputs: Record<string, string>[] = [
    { term: "" },
    { term: "", filter: "unregistered" },
    { term: "", filter: "target", after: "-1" },
    { term: "", filter: "target", after: "abc" },
    { term: "", filter: "all", after: "x".repeat(501) },
    { term: "", filter: "normal", after: "x".repeat(501) },
    { term: "x".repeat(255), filter: "all" },
  ];
  for (const fields of inputs) {
    const result = await store.search(fields);
    expect(result.status).toBe(400);
    expect(result.customers).toEqual([]);
  }
  expect(store.graphql).not.toHaveBeenCalled();
});

test("pages through the customers orders can be made for", async () => {
  const store = setup();
  // 25 matching customers, and one more that does not match.
  const ids = Array.from({ length: 26 }, (_, index) => gid(500 + index));
  store.seed(ids);
  const nodes = (from: number) =>
    response({
      nodes: ids
        .slice(from, from + 100)
        .map((id) => node(id, id === ids[3] ? "花子" : "太郎")),
    });
  store.graphql.mockImplementation(async (_query, options) => {
    const asked = options?.variables?.ids as string[];
    return nodes(ids.indexOf(asked[0]));
  });

  const first = await store.search({ term: "太郎", filter: "target" });
  expect(first.status).toBe(200);
  expect(first.customers).toHaveLength(20);
  expect(first.customers.every(({ selectable }) => selectable)).toBe(true);
  expect(first.customers.map(({ id }) => id)).not.toContain(ids[3]);
  // The position of the 21st match: only given when one more matches.
  const position = Number(first.nextCursor);
  const order = (id: string) => ids.indexOf(id);
  expect(position).toBeGreaterThan(order(first.customers.at(-1)!.id));

  const second = await store.search({
    term: "太郎",
    filter: "target",
    after: first.nextCursor!,
  });
  expect(second.customers).toHaveLength(5);
  expect(second.nextCursor).toBeNull();
  const seen = new Set(
    [...first.customers, ...second.customers].map((c) => c.id),
  );
  expect(seen.size).toBe(25);
});

test("searches every customer of the store with kinds, and only usable ones can be chosen", async () => {
  const store = setup();
  const usable = gid(601);
  const withoutAddress = gid(602);
  const registered = gid(603);
  const unregistered = gid(604);
  store.seed([usable]);
  store.seed([withoutAddress], "address_failed");
  registerTestCustomer(store.shop, registered);
  // Registered in another store: unregistered here.
  registerTestCustomer("other-order-customers.myshopify.com", unregistered);
  store.graphql.mockResolvedValueOnce(
    response({
      customers: {
        nodes: [usable, withoutAddress, registered, unregistered].map((id) =>
          node(id),
        ),
        pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
      },
    }),
  );

  const result = await store.search({ term: "山田", filter: "all" });
  expect(store.graphql.mock.calls[0][1]?.variables).toMatchObject({
    first: 20,
    after: null,
    query: "山田*",
  });
  expect(
    result.customers.map(({ id, kind, selectable }) => [id, kind, selectable]),
  ).toEqual([
    [usable, "generated", true],
    [withoutAddress, "generated", false],
    [registered, "registered", true],
    [unregistered, "unregistered", false],
  ]);
  expect(result.nextCursor).toBe("cursor-1");

  // The next page is read with Shopify's cursor.
  store.graphql.mockResolvedValueOnce(
    response({
      customers: {
        nodes: [],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    }),
  );
  const next = await store.search({
    term: "山田",
    filter: "all",
    after: "cursor-1",
  });
  expect(store.graphql.mock.calls[1][1]?.variables).toMatchObject({
    after: "cursor-1",
  });
  expect(next.nextCursor).toBeNull();

  store.graphql.mockRejectedValueOnce(new Error("network"));
  const failed = await store.search({ term: "", filter: "all" });
  expect(failed.status).toBe(503);
  expect(failed.message).toContain("検索できませんでした");
});

test("lists only normal customers, reading whole pages until there are enough", async () => {
  const store = setup();
  const generated = gid(701);
  const registered = gid(702);
  store.seed([generated]);
  registerTestCustomer(store.shop, registered);
  const page = (ids: string[], endCursor: string | null) =>
    response({
      customers: {
        nodes: ids.map((id) => node(id)),
        pageInfo: { hasNextPage: !!endCursor, endCursor },
      },
    });
  const normals = (from: number, count: number) =>
    Array.from({ length: count }, (_, index) => gid(800 + from + index));

  // Test customers are left out; pages are read until 20 are found.
  store.graphql
    .mockResolvedValueOnce(
      page([generated, registered, ...normals(0, 8)], "p1"),
    )
    .mockResolvedValueOnce(page(normals(8, 10), "p2"))
    .mockResolvedValueOnce(page(normals(18, 5), "p3"));
  const result = await store.search({ term: "", filter: "normal" });
  expect(store.graphql).toHaveBeenCalledTimes(3);
  expect(
    store.graphql.mock.calls.map((call) => call[1]?.variables?.after),
  ).toEqual([null, "p1", "p2"]);
  expect(result.customers).toHaveLength(23);
  expect(
    result.customers.every(
      ({ kind, selectable }) => kind === "unregistered" && !selectable,
    ),
  ).toBe(true);
  // The cursor of the last page read, so nothing is skipped.
  expect(result.nextCursor).toBe("p3");

  // A store with few normal customers: no more pages are read than allowed,
  // and the rest is left to "さらに表示".
  store.graphql.mockReset();
  store.graphql.mockImplementation(async () => page([generated], "next"));
  const few = await store.search({
    term: "",
    filter: "normal",
    after: "p3",
  });
  expect(store.graphql).toHaveBeenCalledTimes(normalCustomerPagesMax);
  expect(store.graphql.mock.calls[0][1]?.variables?.after).toBe("p3");
  expect(few.customers).toEqual([]);
  expect(few.nextCursor).toBe("next");

  // All customers: one page as Shopify returns it.
  store.graphql.mockReset();
  store.graphql.mockResolvedValueOnce(page([generated, gid(900)], "p9"));
  const all = await store.search({ term: "", filter: "all" });
  expect(store.graphql).toHaveBeenCalledTimes(1);
  expect(all.customers.map(({ kind }) => kind)).toEqual([
    "generated",
    "unregistered",
  ]);
});

const customer = (id: string, kind: OrderCustomer["kind"] = "generated") => ({
  id,
  name: id,
  email: null,
  kind,
  selectable: kind !== "unregistered",
});

test("adds a next page only to results of the same search", () => {
  const first: CustomerResults = receiveCustomerResults(
    null,
    { more: false, term: "a", filter: "target" },
    {
      customers: [customer("1"), customer("2")],
      nextCursor: "2",
      message: null,
    },
  );
  // The cursor of the search that was run, whatever is being edited; none
  // while a search is running.
  expect(nextCustomerCursor(first, false)).toBe("2");
  expect(nextCustomerCursor(first, true)).toBeNull();

  const more = receiveCustomerResults(
    first,
    { more: true, term: "a", filter: "target" },
    {
      customers: [customer("2"), customer("3")],
      nextCursor: null,
      message: null,
    },
  );
  expect(more.customers.map(({ id }) => id)).toEqual(["1", "2", "3"]);

  // A page of another search replaces the results.
  const other = receiveCustomerResults(
    more,
    { more: true, term: "b", filter: "target" },
    { customers: [customer("9")], nextCursor: null, message: null },
  );
  expect(other.customers.map(({ id }) => id)).toEqual(["9"]);

  const failed = receiveCustomerResults(
    more,
    { more: true, term: "a", filter: "target" },
    { customers: [], nextCursor: null, message: "失敗" },
  );
  expect(failed).toMatchObject({ customers: [], message: "失敗" });
  expect(nextCustomerCursor(failed, false)).toBeNull();
});

test("a registered customer can be chosen, others stay as they are", () => {
  const customers = [
    customer("1", "unregistered"),
    customer("2", "generated"),
    customer("3", "unregistered"),
  ];
  expect(markRegistered(customers, "1")).toEqual([
    { ...customers[0], kind: "registered", selectable: true },
    customers[1],
    customers[2],
  ]);
  expect(markRegistered(customers, "2")).toEqual(customers);
});
