import { setTimeout } from "node:timers/promises";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import * as v from "valibot";

import { getGeneratedCustomerIds } from "../db/generated-customers.server";
import {
  getLastOrderAttempt,
  getOrderRun,
  transitionOrder,
} from "../db/generated-orders.server";
import {
  finishGenerationJob,
  type GenerationJob,
  isGenerationJobRunning,
  saveRestoreAddress,
} from "../db/generation-jobs.server";
import { makeTestShippingAddress } from "./order-shipping-address.server";
import {
  createTestOrder,
  findAvailableGeneratedCustomer,
  findTestOrder,
  getCustomerShippingAddress,
  getOrderGenerationVariant,
  getDefaultAddressId,
  getOrderRejection,
  restoreDefaultAddress,
} from "./shopify/order-write.server";

const orderAttemptIntervalMs = 15_000;
const rejectionMessageSchema = v.object({ message: v.string() });
const recentOrderErrors = new Map<string, Map<number, string[]>>();

export function getRecentOrderErrors(shop: string, runId: string) {
  return Object.fromEntries(recentOrderErrors.get(`${shop}:${runId}`) ?? []);
}

function rememberOrderErrors(
  job: GenerationJob,
  position: number,
  errors: unknown[],
) {
  const messages = errors
    .slice(0, 3)
    .flatMap((error) => {
      const parsed = v.safeParse(rejectionMessageSchema, error);
      return parsed.success ? [parsed.output.message.trim().slice(0, 500)] : [];
    })
    .filter(Boolean);
  if (!messages.length) return;

  // Keep Shopify's message available to the authenticated store without persisting it.
  const key = `${job.shop}:${job.runId}`;
  const runErrors = recentOrderErrors.get(key) ?? new Map<number, string[]>();
  if (!recentOrderErrors.has(key)) {
    recentOrderErrors.set(key, runErrors);
    globalThis
      .setTimeout(() => recentOrderErrors.delete(key), 10 * 60_000)
      .unref();
  }
  runErrors.set(position, messages);
}

function orderTag(row: ReturnType<typeof getOrderRun>[number]) {
  return `tdjp-${row.runId.replaceAll("-", "")}-${row.position}`;
}

async function reconcileOrderRun(admin: AdminApiContext, job: GenerationJob) {
  for (const row of getOrderRun(job.shop, job.runId)) {
    if (!isGenerationJobRunning(job.shop, job.runId)) return;
    if (row.status !== "creating") continue;
    const id = await findTestOrder(admin, [
      orderTag(row),
      `testdata-jp-order-${row.runId}-${row.position}`,
    ]);
    if (id) transitionOrder(row, "completed", id);
  }
}

export function summarizeOrderRun(shop: string, runId: string) {
  const rows = getOrderRun(shop, runId);
  const count = (status: (typeof rows)[number]["status"]) =>
    rows.filter((row) => row.status === status).length;
  return {
    runId,
    total: rows.length,
    completed: count("completed"),
    failed: count("create_failed"),
    rejections: rows.flatMap(({ position, rejection }) =>
      rejection ? [{ position, ...rejection }] : [],
    ),
    unknown: count("creating"),
    pending: count("pending"),
  };
}

function finishOrderJob(
  job: GenerationJob,
  error: GenerationJob["error"] = null,
) {
  const { completed, total } = summarizeOrderRun(job.shop, job.runId);
  const status =
    completed === total ? "completed" : completed ? "partial_failed" : "failed";
  finishGenerationJob(job, status, error);
}

export async function processOrderJob(
  admin: AdminApiContext,
  job: GenerationJob,
) {
  // Shopify makes each order's shipping address the customer's default one,
  // so generated addresses would replace it. It is set back before finishing.
  let restore = job.shippingAddress === "generated" ? job.restoreAddress : null;
  // True when there is nothing left to restore. Never throws, so that the
  // job is finished whatever happens here.
  const restoreAddress = async () => {
    if (!restore?.addressId || restore.restored) return true;
    // A job stopped meanwhile, for example by an uninstall, sends nothing.
    if (!isGenerationJobRunning(job.shop, job.runId)) return false;
    try {
      if (
        !(await restoreDefaultAddress(
          admin,
          restore.customerId,
          restore.addressId,
        ))
      )
        return false;
    } catch {
      return false;
    }
    restore = { ...restore, restored: true };
    saveRestoreAddress(job, restore);
    return true;
  };
  const finish = async (error: GenerationJob["error"] = null) => {
    if (!(await restoreAddress()) && !error) error = "address_restore";
    finishOrderJob(job, error);
  };

  try {
    await reconcileOrderRun(admin, job);
    const pending = getOrderRun(job.shop, job.runId).filter(
      (row) => row.status === "pending",
    );
    if (job.mode === "reconcile" || !pending.length) return await finish();
    // The inputs are gone: the rest cannot be made like the others.
    if (job.customAttributesErased) return await finish("uninstalled");

    // Also confirms the scopes, so it runs for copied line items as well.
    const variantId = await getOrderGenerationVariant(admin);
    const lineItems =
      job.lineItems ?? (variantId ? [{ variantId, quantity: 1 }] : []);
    if (!lineItems.length) return await finish("missing_variant");

    const generated = getGeneratedCustomerIds(job.shop);
    // A chosen customer is never replaced with another one.
    const ids = job.customerId
      ? generated.filter((id) => id === job.customerId)
      : generated;
    const customerId = await findAvailableGeneratedCustomer(admin, ids);
    if (!customerId) {
      return await finish(
        job.customerId ? "selected_customer" : "missing_customer",
      );
    }
    const customerAddress =
      job.shippingAddress === "customer"
        ? await getCustomerShippingAddress(admin, customerId)
        : null;
    if (job.shippingAddress === "customer" && !customerAddress)
      return await finish("customer_address");
    // Read before the first order only, so a resumed run keeps the original.
    if (job.shippingAddress === "generated") {
      restore =
        restore?.customerId === customerId
          ? { ...restore, restored: false }
          : {
              customerId,
              addressId: await getDefaultAddressId(admin, customerId),
              restored: false,
            };
      saveRestoreAddress(job, restore);
    }

    for (const row of pending) {
      const lastAttempt = getLastOrderAttempt(job.shop);
      const wait = lastAttempt
        ? lastAttempt.getTime() + orderAttemptIntervalMs - Date.now()
        : 0;
      if (wait > 0) await setTimeout(wait);

      // Stopped while waiting or by an earlier order: the stop stays.
      if (!isGenerationJobRunning(job.shop, job.runId)) return;
      const claimed = transitionOrder(row, "creating");
      if (!claimed) continue;
      const result = await createTestOrder(admin, {
        customerId,
        lineItems,
        tag: orderTag(row),
        processedAt: job.processedAt,
        customAttributes: job.customAttributes,
        note: job.note,
        tags: job.tags,
        metafields: job.metafields,
        shippingAddress:
          job.shippingAddress === "generated"
            ? makeTestShippingAddress()
            : customerAddress,
        shippingLine: job.shippingLine,
      });
      switch (result.status) {
        case "created":
          transitionOrder(claimed, "completed", result.id);
          break;
        case "rejected":
          transitionOrder(
            claimed,
            "create_failed",
            null,
            getOrderRejection(result.errors),
          );
          rememberOrderErrors(job, row.position, result.errors);
          break;
        case "throttled":
          transitionOrder(claimed, "pending");
          return await finish("throttled");
      }
    }

    await reconcileOrderRun(admin, job);
    await finish();
  } catch (error) {
    const access =
      error instanceof Response && [401, 403].includes(error.status);
    // Without access no write can succeed. Otherwise the address is set back
    // if possible; the job keeps the original error either way, and a failed
    // restore stays visible through the saved state.
    if (!access) await restoreAddress();
    finishOrderJob(job, access ? "order_access" : "processing");
  }
}
