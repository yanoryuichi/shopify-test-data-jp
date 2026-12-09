import { setTimeout } from "node:timers/promises";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";

import {
  type GeneratedProduct,
  getProductRun,
  transitionProduct,
} from "../db/generated-products.server";
import {
  finishGenerationJob,
  type GenerationJob,
  isGenerationJobRunning,
} from "../db/generation-jobs.server";
import { renderProductImage } from "./product-image.server";
import {
  createTestProduct,
  findTestProduct,
  getProductGenerationCurrency,
  getProductMediaStatus,
  getProductRejection,
  uploadProductImage,
} from "./shopify/product-write.server";

const mediaCheckIntervalMs = 3_000;
const mediaCheckTimeoutMs = 60_000;

export function productTag(runId: string) {
  return `tdjp-${runId.replaceAll("-", "")}-p`;
}

export function productImageFilename(runId: string) {
  return `testdata-jp-${runId.replaceAll("-", "")}.png`;
}

export function summarizeProductRun(shop: string, runId: string) {
  const row = getProductRun(shop, runId);
  const is = (...statuses: GeneratedProduct["status"][]) =>
    row && statuses.includes(row.status) ? 1 : 0;
  return {
    runId,
    total: row ? 1 : 0,
    completed: is("completed"),
    failed: is("create_failed"),
    unknown: is("creating"),
    pending: is("pending"),
    mediaProcessing: is("media_processing"),
    mediaFailed: is("media_failed"),
    mediaTimeout: is("media_timeout"),
    productId: row?.productId ?? null,
    rejection: row?.rejection ?? null,
  };
}

function finishProductJob(
  job: GenerationJob,
  error: GenerationJob["error"] = null,
) {
  const row = getProductRun(job.shop, job.runId);
  const status =
    row?.status === "completed"
      ? "completed"
      : row?.status === "media_failed" || row?.status === "media_timeout"
        ? "partial_failed"
        : "failed";
  finishGenerationJob(job, status, error);
}

/**
 * Records the product when the run's tag finds exactly one. Returns nothing
 * when the job was stopped, so that no lookup is sent.
 */
async function reconcileProduct(
  admin: AdminApiContext,
  job: GenerationJob,
  row: GeneratedProduct,
) {
  if (!isGenerationJobRunning(job.shop, job.runId)) return;
  const id = await findTestProduct(admin, productTag(row.runId));
  return (id && transitionProduct(row, "media_processing", id)) || row;
}

/**
 * Waits for Shopify to process the image, for a limited time. Only READY and
 * an explicit FAILED settle it; a product without an image yet is checked
 * again until the deadline. Returns false when the job was stopped meanwhile:
 * the product is left waiting, so that it is checked again when resumed. A
 * product that is gone is left waiting too, as its image could not be
 * confirmed either way.
 */
async function waitForMedia(
  admin: AdminApiContext,
  job: GenerationJob,
  row: GeneratedProduct,
  productId: string,
) {
  const deadline = Date.now() + mediaCheckTimeoutMs;
  for (;;) {
    if (!isGenerationJobRunning(job.shop, job.runId)) return false;
    const status = await getProductMediaStatus(admin, productId);
    if (status === "READY") {
      transitionProduct(row, "completed");
    } else if (status === "FAILED") {
      transitionProduct(row, "media_failed");
    } else if (status === "missing_product") {
      // The product ID stays recorded; the run is finished without a result.
    } else if (Date.now() >= deadline) {
      transitionProduct(row, "media_timeout");
    } else {
      await setTimeout(mediaCheckIntervalMs);
      continue;
    }
    return true;
  }
}

export async function processProductJob(
  admin: AdminApiContext,
  job: GenerationJob,
) {
  const isActive = () => isGenerationJobRunning(job.shop, job.runId);
  try {
    const currencyCode = await getProductGenerationCurrency(admin);
    if (!currencyCode) return finishProductJob(job, "product_access");
    let row = getProductRun(job.shop, job.runId);
    if (!row) return finishProductJob(job, "processing");

    // An earlier attempt may have created the product: never send it again.
    if (row.status === "creating") {
      const reconciled = await reconcileProduct(admin, job, row);
      if (!reconciled) return;
      row = reconciled;
    }

    if (row.status === "pending" && job.mode !== "reconcile") {
      // The price was confirmed in this currency.
      if (currencyCode !== job.currencyCode)
        return finishProductJob(job, "product_currency");
      const title = job.productTitle!;
      const filename = productImageFilename(job.runId);
      const png = renderProductImage(title);
      if (!isActive()) return;
      const imageUrl = await uploadProductImage(admin, png, filename, isActive);
      if (!imageUrl || !isActive()) return;

      const claimed = transitionProduct(row, "creating");
      if (!claimed) return finishProductJob(job);
      const result = await createTestProduct(admin, {
        title,
        price: job.productPrice!,
        tag: productTag(job.runId),
        imageUrl,
        filename,
      });
      switch (result.status) {
        case "created":
          row =
            transitionProduct(claimed, "media_processing", result.id) ??
            claimed;
          break;
        case "rejected":
          transitionProduct(
            claimed,
            "create_failed",
            null,
            getProductRejection(result.errors),
          );
          return finishProductJob(job);
        case "throttled":
          transitionProduct(claimed, "pending");
          return finishProductJob(job, "throttled");
        case "unknown": {
          // The product may exist: it is only looked up, never sent again.
          const reconciled = await reconcileProduct(admin, job, claimed);
          if (!reconciled) return;
          row = reconciled;
          break;
        }
      }
    }

    if (row.status === "media_processing" && row.productId) {
      if (!(await waitForMedia(admin, job, row, row.productId))) return;
    }
    finishProductJob(job);
  } catch (error) {
    const access =
      error instanceof Response && [401, 403].includes(error.status);
    finishProductJob(job, access ? "product_access" : "processing");
  }
}
