import { randomUUID } from "node:crypto";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import { afterAll, expect, test, vi } from "vitest";

import {
  recordDeletion,
  type CleanupKind,
} from "../app/db/generated-data-cleanup.server";
import {
  reserveCustomerRun,
  transitionCustomer,
} from "../app/db/generated-customers.server";
import {
  getOrderRun,
  transitionOrder,
} from "../app/db/generated-orders.server";
import { enqueueOrderJob } from "../app/db/generation-jobs.server";
import { getRunTargets } from "../app/services/generated-targets.server";
import { familyFirstName } from "../app/services/shopify/resource-labels.server";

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

const customerId = (number: number) => `gid://shopify/Customer/${number}`;
const orderId = (number: number) => `gid://shopify/Order/${number}`;

function mockAdmin() {
  const graphql = vi.fn<AdminApiContext["graphql"]>();
  return { graphql, admin: { graphql } as unknown as AdminApiContext };
}

function customerRun(shop: string, count: number) {
  const runId = randomUUID();
  reserveCustomerRun(shop, runId, count).forEach((row, index) =>
    transitionCustomer(row, "completed", customerId(index + 1)),
  );
  return { runId, kind: "customers" as CleanupKind };
}

function orderRun(shop: string) {
  const runId = randomUUID();
  enqueueOrderJob(shop, runId, { mode: "generate", count: 1 });
  transitionOrder(getOrderRun(shop, runId)[0], "completed", orderId(9));
  return { runId, kind: "orders" as CleanupKind };
}

const labels = (targets: { label: string }[]) =>
  targets.map(({ label }) => label);

test("labels orders by number and customers by name and email address", async () => {
  const shop = "labels.myshopify.com";
  const runs = [customerRun(shop, 2), orderRun(shop)];
  const { admin, graphql } = mockAdmin();
  graphql
    .mockResolvedValueOnce(
      Response.json({ data: { nodes: [{ id: orderId(9), name: "#1042" }] } }),
    )
    .mockResolvedValueOnce(
      Response.json({
        data: {
          nodes: [
            {
              id: customerId(1),
              displayName: "山田 太郎",
              defaultEmailAddress: { emailAddress: "taro@example.com" },
            },
            null,
          ],
        },
      }),
    );

  const [customers, orders] = await getRunTargets(admin, shop, runs);

  expect(labels(customers)).toEqual(["山田 太郎（taro@example.com）", "ID 2"]);
  expect(labels(orders)).toEqual(["#1042"]);
  expect(graphql.mock.calls[0][1]?.variables).toEqual({ ids: [orderId(9)] });
});

test("does not read another shop's resources, removed resources, or skipped labels", async () => {
  const shop = "removed.myshopify.com";
  const run = customerRun(shop, 1);
  const { admin, graphql } = mockAdmin();

  expect(await getRunTargets(admin, "other.myshopify.com", [run])).toEqual([
    [],
  ]);
  const [skipped] = await getRunTargets(admin, shop, [run], {
    readLabels: false,
  });
  expect(labels(skipped)).toEqual(["ID 1"]);
  recordDeletion(
    shop,
    run.runId,
    run.kind,
    { position: 1, id: customerId(1) },
    "deleted",
  );
  const [removed] = await getRunTargets(admin, shop, [run]);

  expect(labels(removed)).toEqual(["ID 1"]);
  expect(graphql).not.toHaveBeenCalled();
});

test.each([
  ["a GraphQL error", () => Response.json({ errors: [{}], data: null })],
  ["a server error", () => new Response(null, { status: 500 })],
  ["denied access", () => Promise.reject(new Response(null, { status: 403 }))],
  ["a network failure", () => Promise.reject(new TypeError("fetch failed"))],
])("falls back to IDs after %s", async (_, respond) => {
  const shop = `${randomUUID()}.myshopify.com`;
  const run = customerRun(shop, 1);
  const { admin, graphql } = mockAdmin();
  graphql.mockImplementation(async () => respond());

  const [targets] = await getRunTargets(admin, shop, [run]);

  expect(labels(targets)).toEqual(["ID 1"]);
});

test("keeps an authentication failure", async () => {
  const shop = "unauthorized.myshopify.com";
  const run = customerRun(shop, 1);
  const { admin, graphql } = mockAdmin();
  graphql.mockRejectedValueOnce(new Response(null, { status: 401 }));

  await expect(getRunTargets(admin, shop, [run])).rejects.toMatchObject({
    status: 401,
  });
});

test("names customers family name first, falling back to the display name", () => {
  expect(
    familyFirstName({
      firstName: "きよ",
      lastName: "福本",
      displayName: "きよ 福本",
    }),
  ).toBe("福本 きよ");
  expect(familyFirstName({ firstName: null, lastName: "福本" })).toBe("福本");
  expect(familyFirstName({ displayName: "Kiyo Fukumoto" })).toBe(
    "Kiyo Fukumoto",
  );
  expect(familyFirstName({})).toBeUndefined();
});
