import { randomUUID } from "node:crypto";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";

import { getProductRun } from "../app/db/generated-products.server";
import {
  enqueueProductJob,
  getGenerationJob,
} from "../app/db/generation-jobs.server";
import { processNextGenerationJob } from "../app/services/generation-worker.server";
import {
  parseProductPrice,
  parseProductTitle,
  productTag,
} from "../app/services/product-generation.server";
import { unauthenticated } from "../app/shopify.server";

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
vi.mock("node:timers/promises", async (original) => ({
  ...(await original<typeof import("node:timers/promises")>()),
  setTimeout: vi.fn(async (ms: number) => vi.setSystemTime(Date.now() + ms)),
}));
afterAll(() => sqlite.close());

const upload = vi.fn<typeof fetch>();
beforeEach(() => {
  upload.mockReset().mockResolvedValue(new Response(null, { status: 201 }));
  vi.stubGlobal("fetch", upload);
});
afterEach(() => vi.unstubAllGlobals());

const productId = "gid://shopify/Product/1";
const resourceUrl = "https://storage.example/tmp/image.png";
const data = (value: object) => Response.json({ data: value });

type Responses = {
  scopes?: string[];
  currencyCode?: string;
  productSet?: () => Response;
  search?: () => Response;
  media?: string[];
};

function setup(name: string, responses: Responses = {}) {
  const shop = `${name}.myshopify.com`;
  const media = [...(responses.media ?? ["READY"])];
  const graphql = vi.fn<AdminApiContext["graphql"]>(async (operation) => {
    const query = String(operation);
    if (query.includes("partnerDevelopment"))
      return data({ shop: { plan: { partnerDevelopment: true } } });
    if (query.includes("ProductGenerationAccess"))
      return data({
        currentAppInstallation: {
          accessScopes: (responses.scopes ?? ["write_products"]).map(
            (handle) => ({ handle }),
          ),
        },
        shop: { currencyCode: responses.currencyCode ?? "JPY" },
      });
    if (query.includes("StageProductImage"))
      return data({
        stagedUploadsCreate: {
          stagedTargets: [
            {
              url: "https://storage.example/upload",
              resourceUrl,
              parameters: [{ name: "key", value: "tmp/image.png" }],
            },
          ],
          userErrors: [],
        },
      });
    if (query.includes("CreateTestProduct"))
      return (
        responses.productSet?.() ??
        data({ productSet: { product: { id: productId }, userErrors: [] } })
      );
    if (query.includes("FindTestProduct"))
      return responses.search?.() ?? data({ products: { nodes: [] } });
    if (query.includes("TestProductMedia"))
      return data({
        product: {
          media: { nodes: [{ status: media.shift() ?? "PROCESSING" }] },
        },
      });
    throw new Error(`Unexpected query: ${query}`);
  });
  const context = {
    admin: { graphql } as AdminApiContext,
    session: { shop, isOnline: false },
  };
  return {
    shop,
    graphql,
    queue(title = "テスト商品A", price = "1000", currencyCode = "JPY") {
      const runId = randomUUID();
      enqueueProductJob(shop, runId, {
        mode: "generate",
        title,
        price,
        currencyCode,
      });
      return runId;
    },
    async runWorker() {
      vi.mocked(unauthenticated.admin).mockResolvedValueOnce(
        context as Awaited<ReturnType<typeof unauthenticated.admin>>,
      );
      expect(await processNextGenerationJob()).toBe(true);
    },
    calls(operation: string) {
      return graphql.mock.calls.filter(([query]) =>
        String(query).includes(operation),
      );
    },
  };
}

test("validates titles and prices in the store currency", () => {
  expect(parseProductTitle("  テスト商品A  ")).toBe("テスト商品A");
  expect(parseProductTitle("   ")).toBeUndefined();
  expect(parseProductTitle("あ".repeat(100))).toBe("あ".repeat(100));
  expect(parseProductTitle("あ".repeat(101))).toBeUndefined();

  expect(parseProductPrice("1000", "JPY")).toBe("1000");
  expect(parseProductPrice("1,000,000", "JPY")).toBe("1000000");
  expect(parseProductPrice("1", "JPY")).toBe("1");
  expect(parseProductPrice("0", "JPY")).toBeUndefined();
  expect(parseProductPrice("1000001", "JPY")).toBeUndefined();
  expect(parseProductPrice("10.5", "JPY")).toBeUndefined();
  expect(parseProductPrice("-1", "JPY")).toBeUndefined();
  expect(parseProductPrice("", "JPY")).toBeUndefined();

  expect(parseProductPrice("10.5", "USD")).toBe("10.50");
  expect(parseProductPrice("0.01", "USD")).toBe("0.01");
  expect(parseProductPrice("0.001", "USD")).toBeUndefined();
  expect(parseProductPrice("1000000.00", "USD")).toBe("1000000.00");
});

test("creates the product with its image and waits until the image is ready", async () => {
  const store = setup("product-created", { media: ["PROCESSING", "READY"] });
  const runId = store.queue();
  await store.runWorker();

  expect(getProductRun(store.shop, runId)).toMatchObject({
    status: "completed",
    productId,
  });
  expect(getGenerationJob(store.shop, runId)).toMatchObject({
    status: "completed",
    error: null,
  });

  const [, uploadInit] = upload.mock.calls[0];
  const form = uploadInit?.body as FormData;
  expect(form.get("key")).toBe("tmp/image.png");
  const file = form.get("file") as File;
  expect(file.type).toBe("image/png");
  expect(file.name).toBe(`testdata-jp-${runId.replaceAll("-", "")}.png`);

  const [[, request]] = store.calls("CreateTestProduct");
  expect(request?.variables).toEqual({
    input: {
      title: "テスト商品A",
      descriptionHtml: "<p>TestData JPで作成したテスト商品です。</p>",
      status: "ACTIVE",
      tags: ["testdata-jp", productTag(runId)],
      productOptions: [{ name: "Title", values: [{ name: "Default Title" }] }],
      files: [
        {
          originalSource: resourceUrl,
          contentType: "IMAGE",
          alt: "テスト商品A",
          filename: `testdata-jp-${runId.replaceAll("-", "")}.png`,
        },
      ],
      variants: [
        {
          optionValues: [{ optionName: "Title", name: "Default Title" }],
          price: "1000",
          inventoryItem: { tracked: false, requiresShipping: true },
        },
      ],
    },
  });
  expect(store.calls("TestProductMedia")).toHaveLength(2);
});

test("records an unknown result only when the run's tag finds the product", async () => {
  const errors = () => Response.json({ errors: [{ message: "Field error" }] });
  const found = () =>
    data({
      products: {
        nodes: [{ id: productId, tags: ["testdata-jp", productTag(runId)] }],
      },
    });
  let search = () => data({ products: { nodes: [] } });
  const store = setup("product-unknown", {
    productSet: errors,
    search: () => search(),
  });
  const runId = store.queue();
  await store.runWorker();

  expect(getProductRun(store.shop, runId)).toMatchObject({
    status: "creating",
    productId: null,
  });
  expect(getGenerationJob(store.shop, runId)?.status).toBe("failed");

  // A reconciliation finds it later without creating another product.
  search = found;
  enqueueProductJob(store.shop, runId, { mode: "reconcile" });
  await store.runWorker();
  expect(getProductRun(store.shop, runId)).toMatchObject({
    status: "completed",
    productId,
  });
  expect(store.calls("CreateTestProduct")).toHaveLength(1);
});

test("keeps a rejection without the values that were sent", async () => {
  const store = setup("product-rejected", {
    productSet: () =>
      data({
        productSet: {
          product: null,
          userErrors: [
            {
              code: "INVALID_VARIANT",
              field: ["input", "variants", "0", "secret value"],
              message: "Price is invalid",
            },
          ],
        },
      }),
  });
  const runId = store.queue();
  await store.runWorker();

  expect(getProductRun(store.shop, runId)).toMatchObject({
    status: "create_failed",
    rejection: { code: "INVALID_VARIANT", field: "input.variants.0" },
  });
  expect(getGenerationJob(store.shop, runId)?.status).toBe("failed");
});

test("keeps the product when the image is not ready in time or fails", async () => {
  const slow = setup("product-media-timeout", { media: [] });
  const slowRun = slow.queue();
  await slow.runWorker();
  expect(getProductRun(slow.shop, slowRun)).toMatchObject({
    status: "media_timeout",
    productId,
  });
  expect(getGenerationJob(slow.shop, slowRun)?.status).toBe("partial_failed");
  expect(slow.calls("TestProductMedia").length).toBeGreaterThan(10);

  const failed = setup("product-media-failed", { media: ["FAILED"] });
  const failedRun = failed.queue();
  await failed.runWorker();
  expect(getProductRun(failed.shop, failedRun)?.status).toBe("media_failed");
  expect(getGenerationJob(failed.shop, failedRun)?.status).toBe(
    "partial_failed",
  );
});

test("creates nothing without access or when the store currency changed", async () => {
  const denied = setup("product-denied", { scopes: ["read_products"] });
  const deniedRun = denied.queue();
  await denied.runWorker();
  expect(getGenerationJob(denied.shop, deniedRun)).toMatchObject({
    status: "failed",
    error: "product_access",
  });

  const changed = setup("product-currency", { currencyCode: "USD" });
  const changedRun = changed.queue();
  await changed.runWorker();
  expect(getGenerationJob(changed.shop, changedRun)).toMatchObject({
    status: "failed",
    error: "product_currency",
  });

  for (const store of [denied, changed]) {
    expect(store.calls("StageProductImage")).toHaveLength(0);
    expect(store.calls("CreateTestProduct")).toHaveLength(0);
  }
  expect(upload).not.toHaveBeenCalled();
});

test("can resume after a failed upload or a throttled request", async () => {
  let throttled = true;
  const store = setup("product-resume", {
    productSet: () =>
      throttled
        ? new Response(null, { status: 429 })
        : data({ productSet: { product: { id: productId }, userErrors: [] } }),
  });
  const runId = store.queue();

  upload.mockResolvedValueOnce(new Response(null, { status: 500 }));
  await store.runWorker();
  expect(getProductRun(store.shop, runId)?.status).toBe("pending");
  expect(getGenerationJob(store.shop, runId)?.error).toBe("processing");
  expect(store.calls("CreateTestProduct")).toHaveLength(0);

  enqueueProductJob(store.shop, runId, { mode: "resume" });
  await store.runWorker();
  expect(getProductRun(store.shop, runId)?.status).toBe("pending");
  expect(getGenerationJob(store.shop, runId)?.error).toBe("throttled");

  throttled = false;
  enqueueProductJob(store.shop, runId, { mode: "resume" });
  await store.runWorker();
  expect(getProductRun(store.shop, runId)).toMatchObject({
    status: "completed",
    productId,
  });
  expect(getGenerationJob(store.shop, runId)?.status).toBe("completed");
});
