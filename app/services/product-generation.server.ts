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

export const productTitleMaxLength = 100;
export const productPriceMax = 1_000_000;
const mediaCheckIntervalMs = 3_000;
const mediaCheckTimeoutMs = 60_000;

/** Digits after the decimal point for the currency, such as 0 for JPY. */
export function currencyFractionDigits(currencyCode: string) {
  try {
    return (
      new Intl.NumberFormat("en", { style: "currency", currency: currencyCode })
        .resolvedOptions().maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/** The trimmed title, or nothing when it is empty or too long. */
export function parseProductTitle(input: string) {
  const title = input.trim();
  const length = [...title].length;
  return length >= 1 && length <= productTitleMaxLength ? title : undefined;
}

/**
 * The price as a decimal string with the currency's digits, or nothing. It
 * must be at least the currency's smallest unit (1 for JPY) and at most
 * productPriceMax. Commas used as thousands separators are accepted.
 */
export function parseProductPrice(input: string, currencyCode: string) {
  const digits = currencyFractionDigits(currencyCode);
  const value = input.trim().replaceAll(",", "");
  const pattern = digits
    ? new RegExp(`^\\d{1,7}(\\.\\d{1,${digits}})?$`)
    : /^\d{1,7}$/;
  if (!pattern.test(value)) return;
  const amount = Number(value);
  if (amount < 10 ** -digits || amount > productPriceMax) return;
  return amount.toFixed(digits);
}

export function productTag(runId: string) {
  return `tdjp-${runId.replaceAll("-", "")}-p`;
}

export function productImageFilename(runId: string) {
  return `testdata-jp-${runId.replaceAll("-", "")}.png`;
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

/** Records the product when the run's tag finds exactly one. */
async function reconcileProduct(
  admin: AdminApiContext,
  row: GeneratedProduct,
) {
  const id = await findTestProduct(admin, productTag(row.runId));
  return (id && transitionProduct(row, "media_processing", id)) || row;
}

/**
 * Waits for Shopify to process the image, for a limited time. Returns false
 * when the job was stopped meanwhile: the product is left waiting, so that it
 * is checked again when resumed.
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
    } else if (status !== "PROCESSING") {
      transitionProduct(row, "media_failed");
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
    if (row.status === "creating") row = await reconcileProduct(admin, row);

    if (row.status === "pending" && job.mode !== "reconcile") {
      // The price was confirmed in this currency.
      if (currencyCode !== job.currencyCode)
        return finishProductJob(job, "product_currency");
      const title = job.productTitle!;
      const filename = productImageFilename(job.runId);
      const png = renderProductImage(title);
      if (!isActive()) return;
      const imageUrl = await uploadProductImage(admin, png, filename);
      if (!isActive()) return;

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
        case "unknown":
          row = await reconcileProduct(admin, claimed);
          break;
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
