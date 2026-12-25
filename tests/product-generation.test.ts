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
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";

import { getProductRun } from "../app/db/generated-products.server";
import {
  enqueueProductJob,
  stopUninstalledShopJobs,
  getGenerationJob,
} from "../app/db/generation-jobs.server";
import Products, { action, loader } from "../app/routes/app.products";
import {
  cleanSelectedGeneratedData,
  getCleanupPlan,
} from "../app/services/generated-data-cleanup.server";
import { getRunTargets } from "../app/services/generated-targets.server";
import { getGenerationHistory } from "../app/services/generation-history.server";
import { processNextGenerationJob } from "../app/services/generation-worker.server";
import {
  parseProductPrice,
  parseProductTitle,
} from "../app/product-generation";
import { productTag } from "../app/services/product-generation.server";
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
  // Media statuses in turn; "NONE" has no image yet, "GONE" no product.
  media?: string[];
  deleted?: () => Response;
  // Runs before answering the named operation, for example to stop the job.
  before?: Partial<Record<string, () => void>>;
};

function setup(name: string, responses: Responses = {}) {
  const shop = `${name}.myshopify.com`;
  const media = [...(responses.media ?? ["READY"])];
  const graphql = vi.fn<AdminApiContext["graphql"]>(async (operation) => {
    const query = String(operation);
    for (const [name, hook] of Object.entries(responses.before ?? {})) {
      if (query.includes(name)) hook?.();
    }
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
    if (query.includes("TestProductMedia")) {
      const status = media.shift() ?? "PROCESSING";
      if (status === "GONE") return data({ product: null });
      return data({
        product: {
          media: { nodes: status === "NONE" ? [] : [{ status }] },
        },
      });
    }
    if (query.includes("GeneratedProductLabels"))
      return data({ nodes: [{ id: productId, title: "テスト商品A" }] });
    if (query.includes("CleanupProducts"))
      return data({
        currentAppInstallation: {
          accessScopes: [{ handle: "write_products" }],
        },
        nodes: [{ id: productId }],
      });
    if (query.includes("DeleteGeneratedProduct"))
      return (
        responses.deleted?.() ??
        data({
          productDelete: { deletedProductId: productId, userErrors: [] },
        })
      );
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
    authenticate() {
      vi.mocked(authenticate.admin).mockResolvedValueOnce(
        context as Awaited<ReturnType<typeof authenticate.admin>>,
      );
    },
    authenticateRead() {
      vi.mocked(authenticate.admin).mockResolvedValueOnce({
        ...context,
        admin: developmentStoreAdmin(context.admin),
      } as Awaited<ReturnType<typeof authenticate.admin>>);
    },
    admin: context.admin,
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

test("validates submissions in the store currency and scopes results to the shop", async () => {
  const store = setup("product-route");
  const runId = randomUUID();
  const url = new URL(
    `https://test.example/app/products?shop=other.myshopify.com&runId=${runId}`,
  );
  const submit = (fields: Record<string, string>) => {
    store.authenticate();
    const request = new Request(url, {
      method: "POST",
      body: new URLSearchParams({
        intent: "generate",
        runId,
        title: "テスト商品A",
        price: "1000",
        currencyCode: "JPY",
        ...fields,
      }),
    });
    return action({ request, url } as ActionFunctionArgs);
  };

  expect((await submit({ title: " " })).status).toBe(400);
  expect((await submit({ price: "10.5" })).status).toBe(400);
  expect((await submit({ currencyCode: "USD" })).status).toBe(409);
  expect(getGenerationJob(store.shop, runId)).toBeUndefined();

  const accepted = await submit({ title: "  テスト商品A  " });
  expect(accepted.status).toBe(303);
  expect(getGenerationJob(store.shop, runId)).toMatchObject({
    kind: "products",
    productTitle: "テスト商品A",
    productPrice: "1000",
    currencyCode: "JPY",
  });
  // A second submission of the same run adds nothing.
  expect((await submit({ title: "別の商品" })).status).toBe(303);
  expect(getGenerationJob(store.shop, runId)?.productTitle).toBe("テスト商品A");

  await store.runWorker();
  const args = { request: new Request(url) } as LoaderFunctionArgs;
  setup("product-route-other").authenticateRead();
  expect((await loader(args)).data.result).toBeNull();
  store.authenticateRead();
  const page = (await loader(args)).data;
  expect(page.currencyCode).toBe("JPY");
  expect(page.result).toMatchObject({ completed: 1, productId });
  expect(page.conditions).toMatchObject({ title: "テスト商品A" });

  // The accepted run replaces the form with its result.
  const handler = createStaticHandler([
    { path: "/app/products", Component: Products, loader },
  ]);
  const render = async (search: string) => {
    store.authenticateRead();
    const context = await handler.query(
      new Request(`https://test.example/app/products${search}`),
    );
    if (context instanceof Response)
      throw new Error("Expected the products route to render");
    return renderToStaticMarkup(
      createElement(StaticRouterProvider, {
        router: createStaticRouter(handler.dataRoutes, context),
        context,
        hydrate: false,
      }),
    );
  };
  const resultMarkup = await render(`?runId=${runId}`);
  expect(resultMarkup).toContain("商品の生成が完了しました");
  expect(resultMarkup).toContain("登録済み");
  expect(resultMarkup).not.toContain("内容を確認");
  const formMarkup = await render("");
  expect(formMarkup).toContain("内容を確認");
  expect(formMarkup).not.toContain("商品の生成が完了しました");
  expect(page.items).toEqual([
    {
      position: 1,
      status: "completed",
      id: productId,
      label: "テスト商品A",
      email: null,
      deletionStatus: null,
    },
  ]);
});

test("shows product runs in the history and deletes only the product", async () => {
  const store = setup("product-cleanup");
  const runId = store.queue();
  await store.runWorker();

  expect(getGenerationHistory(store.shop)).toEqual([
    expect.objectContaining({
      runId,
      kind: "products",
      status: "completed",
      total: 1,
      completed: 1,
      imageIssues: 0,
      cleanup: { total: 1, removed: 0, unresolved: 0 },
    }),
  ]);
  const [targets] = await getRunTargets(store.admin, store.shop, [
    { runId, kind: "products" },
  ]);
  expect(targets[0].label).toBe("テスト商品A");

  const plan = getCleanupPlan(store.shop, runId, "products");
  expect(plan?.ids).toEqual([productId]);
  expect(getCleanupPlan(store.shop, runId, "orders")).toBeUndefined();
  expect(
    await cleanSelectedGeneratedData(store.admin, store.shop, [
      { runId, kind: "products", confirmation: plan!.confirmation },
    ]),
  ).toBe("recorded");
  expect(getProductRun(store.shop, runId)?.deletionStatus).toBe("deleted");
  const [[, deletion]] = store.calls("DeleteGeneratedProduct");
  expect(deletion?.variables).toEqual({ id: productId });
  expect(getGenerationHistory(store.shop)[0].cleanup).toEqual({
    total: 1,
    removed: 1,
    unresolved: 0,
  });
  expect(getCleanupPlan(store.shop, runId, "products")).toBeUndefined();
});

test("records a rejected product deletion", async () => {
  const store = setup("product-cleanup-rejected", {
    deleted: () =>
      data({
        productDelete: {
          deletedProductId: null,
          userErrors: [{ field: ["id"] }],
        },
      }),
  });
  const runId = store.queue();
  await store.runWorker();
  const plan = getCleanupPlan(store.shop, runId, "products");
  await cleanSelectedGeneratedData(store.admin, store.shop, [
    { runId, kind: "products", confirmation: plan!.confirmation },
  ]);
  expect(getProductRun(store.shop, runId)?.deletionStatus).toBe("rejected");
});

test("keeps checking a product whose image is not attached yet", async () => {
  const attached = setup("product-media-attached", {
    media: ["NONE", "NONE", "READY"],
  });
  const attachedRun = attached.queue();
  await attached.runWorker();
  expect(getProductRun(attached.shop, attachedRun)).toMatchObject({
    status: "completed",
    productId,
  });
  expect(attached.calls("TestProductMedia")).toHaveLength(3);

  const never = setup("product-media-never", {
    media: Array.from({ length: 100 }, () => "NONE"),
  });
  const neverRun = never.queue();
  await never.runWorker();
  expect(getProductRun(never.shop, neverRun)).toMatchObject({
    status: "media_timeout",
    productId,
  });
  expect(getGenerationJob(never.shop, neverRun)?.status).toBe("partial_failed");

  // A product that is gone is not taken for a failed image.
  const gone = setup("product-media-gone", { media: ["GONE"] });
  const goneRun = gone.queue();
  await gone.runWorker();
  expect(getProductRun(gone.shop, goneRun)).toMatchObject({
    status: "media_processing",
    productId,
  });
  expect(getGenerationJob(gone.shop, goneRun)).toMatchObject({
    status: "failed",
    error: null,
  });
});

test("sends nothing more once the job is stopped", async () => {
  // Stopped while the staged upload target is requested.
  let stop = () => {};
  const staged = setup("product-stop-staged", {
    before: { StageProductImage: () => stop() },
  });
  const stagedRun = staged.queue();
  stop = () => stopUninstalledShopJobs(staged.shop, new Date());
  await staged.runWorker();
  expect(upload).not.toHaveBeenCalled();
  expect(staged.calls("CreateTestProduct")).toHaveLength(0);
  expect(getProductRun(staged.shop, stagedRun)?.status).toBe("pending");
  expect(getGenerationJob(staged.shop, stagedRun)).toMatchObject({
    status: "failed",
    error: "uninstalled",
  });

  // Stopped while the product is created with an unknown result.
  const created = setup("product-stop-unknown", {
    productSet: () => Response.json({ errors: [{ message: "Field error" }] }),
    before: {
      CreateTestProduct: () =>
        stopUninstalledShopJobs(created.shop, new Date()),
    },
  });
  const createdRun = created.queue();
  await created.runWorker();
  expect(created.calls("FindTestProduct")).toHaveLength(0);
  expect(getProductRun(created.shop, createdRun)?.status).toBe("creating");
  expect(getGenerationJob(created.shop, createdRun)?.error).toBe("uninstalled");

  // Stopped as a resumed run starts, before the unknown result is looked up.
  const resumed = setup("product-stop-resume", {
    productSet: () => Response.json({ errors: [{ message: "Field error" }] }),
    search: () => data({ products: { nodes: [] } }),
  });
  const resumedRun = resumed.queue();
  await resumed.runWorker();
  expect(getProductRun(resumed.shop, resumedRun)?.status).toBe("creating");
  const searches = resumed.calls("FindTestProduct").length;
  enqueueProductJob(resumed.shop, resumedRun, { mode: "reconcile" });
  resumed.graphql.mockImplementationOnce(async () =>
    data({ shop: { plan: { partnerDevelopment: true } } }),
  );
  resumed.graphql.mockImplementationOnce(async () => {
    stopUninstalledShopJobs(resumed.shop, new Date());
    return data({
      currentAppInstallation: { accessScopes: [{ handle: "write_products" }] },
      shop: { currencyCode: "JPY" },
    });
  });
  await resumed.runWorker();
  expect(resumed.calls("FindTestProduct")).toHaveLength(searches);
  expect(resumed.calls("CreateTestProduct")).toHaveLength(1);
  expect(getProductRun(resumed.shop, resumedRun)?.status).toBe("creating");
});
