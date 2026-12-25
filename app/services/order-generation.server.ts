import { setTimeout } from "node:timers/promises";
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import * as v from "valibot";

import { getGeneratedCustomerIds } from "../db/generated-customers.server";
import { isTestCustomer } from "../db/test-customers.server";
import { getGeneratedProductIds } from "../db/generated-products.server";
import {
  assignOrderCustomer,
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
import { restoreAddressList } from "../db/schema";
import { checkConfirmedLines } from "../order-products";
import { makeTestShippingAddress } from "./order-shipping-address.server";
import { readOrderVariants } from "./shopify/order-products.server";
import {
  createTestOrder,
  findTestOrder,
  getOrderGenerationVariant,
  getDefaultAddressId,
  getOrderRejection,
  type OrderCustomer,
  readGeneratedCustomers,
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

type OrderRow = ReturnType<typeof getOrderRun>[number];

/**
 * Checks chosen line items against the store before an order is made: every
 * variant must still exist at the confirmed price, in the same currency, as
 * the same kind of product and with the same shipping setting. Nothing is
 * ever replaced.
 */
async function checkChosenLines(admin: AdminApiContext, job: GenerationJob) {
  const lineItems = job.lineItems ?? [];
  const { variants, currencyCode } = await readOrderVariants(
    admin,
    lineItems.map(({ variantId }) => variantId),
    getGeneratedProductIds(job.shop),
  );
  // The prices were confirmed in the currency recorded with the job.
  const checked = checkConfirmedLines(
    lineItems.map(
      ({ variantId, quantity, unitPrice, testProduct, requiresShipping }) => ({
        variantId,
        quantity,
        unitPrice: unitPrice ?? "",
        currencyCode: job.currencyCode ?? "",
        testProduct: testProduct ?? false,
        requiresShipping,
      }),
    ),
    variants,
  );
  if (checked.problem === "unavailable") return "line_item_unavailable";
  if (checked.problem || currencyCode !== job.currencyCode)
    return "line_item_changed";
  return null;
}

/** A shuffled copy; casual randomness is enough for test data. */
export function shuffle<T>(items: T[], random = Math.random) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Picks a customer for each pending order, in the same order. A customer
 * still eligible is kept, so that a resumed run keeps its assignment. The
 * others take customers the run has not used yet, in the given order, and
 * reuse them in turn once every one is used.
 */
export function planOrderCustomers(
  pending: { customerId: string | null }[],
  eligible: string[],
  used: string[],
) {
  if (!eligible.length) return null;
  const valid = new Set(eligible);
  const kept = (id: string | null): id is string => !!id && valid.has(id);
  const taken = new Set(
    [...used, ...pending.map(({ customerId }) => customerId)].filter(kept),
  );
  const turn = [
    ...eligible.filter((id) => !taken.has(id)),
    ...eligible.filter((id) => taken.has(id)),
  ];
  let next = 0;
  return pending.map(({ customerId }) =>
    kept(customerId) ? customerId : turn[next++ % turn.length],
  );
}

/**
 * True while the run's chosen customer is a generated one or an existing one
 * still registered for tests in the job's store.
 */
function isChosenCustomerAvailable(
  job: GenerationJob,
  generated = getGeneratedCustomerIds(job.shop),
) {
  const id = job.customerId;
  return !!id && (generated.includes(id) || isTestCustomer(job.shop, id));
}

/**
 * Assigns and records a customer for each pending order: the chosen one for
 * every order, or otherwise generated customers in random order, a different
 * one for each order while there are enough. With the customer's own address
 * as the shipping address, only customers with a default address qualify.
 */
async function assignCustomers(
  admin: AdminApiContext,
  job: GenerationJob,
  run: OrderRow[],
  pending: OrderRow[],
): Promise<
  | { error: NonNullable<GenerationJob["error"]> }
  | { customers: Map<number, OrderCustomer> }
> {
  const withAddress = job.shippingAddress === "customer";
  const generated = getGeneratedCustomerIds(job.shop);
  // A chosen customer is never replaced with another one. It is a generated
  // customer or an existing one still registered for tests; registered ones
  // are never picked otherwise.
  const assigned = job.customerId
    ? isChosenCustomerAvailable(job, generated)
      ? [job.customerId]
      : []
    : [
        ...new Set(
          pending.flatMap(({ customerId }) =>
            customerId && generated.includes(customerId) ? [customerId] : [],
          ),
        ),
      ];
  const others = job.customerId
    ? []
    : shuffle(generated.filter((id) => !assigned.includes(id)));
  const used = run.flatMap((row) =>
    row.status !== "pending" && row.customerId ? [row.customerId] : [],
  );

  const found: OrderCustomer[] = [];
  let read = 0;
  for await (const batch of readGeneratedCustomers(
    admin,
    [...assigned, ...others],
    withAddress,
  )) {
    found.push(...batch.customers);
    read += batch.ids.length;
    const fresh = found.filter(
      ({ id, address }) =>
        (address || !withAddress) &&
        !assigned.includes(id) &&
        !used.includes(id),
    );
    // Enough once the assigned ones are confirmed and every order could get
    // a customer of its own.
    if (read >= assigned.length && fresh.length >= pending.length) break;
  }

  // A customer may have been erased while the store was read.
  const available = new Set(
    job.customerId
      ? isChosenCustomerAvailable(job)
        ? [job.customerId]
        : []
      : getGeneratedCustomerIds(job.shop),
  );
  const eligible = found.filter(
    ({ id, address }) => available.has(id) && (address || !withAddress),
  );
  const plan = planOrderCustomers(
    pending,
    eligible.map(({ id }) => id),
    used,
  );
  if (!plan) {
    if (job.customerId && (!found.length || !available.size))
      return { error: "selected_customer" };
    return {
      error:
        withAddress && found.length ? "customer_address" : "missing_customer",
    };
  }
  if (!isGenerationJobRunning(job.shop, job.runId))
    return { customers: new Map() };
  const byId = new Map(eligible.map((customer) => [customer.id, customer]));
  const customers = new Map<number, OrderCustomer>();
  for (const [index, row] of pending.entries()) {
    const id = plan[index];
    if (row.customerId !== id) assignOrderCustomer(row, id);
    customers.set(row.position, byId.get(id)!);
  }
  return { customers };
}

export async function processOrderJob(
  admin: AdminApiContext,
  job: GenerationJob,
) {
  // Shopify makes each order's shipping address the customer's default one,
  // so generated addresses would replace it. They are set back before
  // finishing.
  let restores =
    job.shippingAddress === "generated"
      ? restoreAddressList(job.restoreAddress)
      : [];
  const saveRestore = (entry: (typeof restores)[number]) => {
    restores = [
      ...restores.filter(({ customerId }) => customerId !== entry.customerId),
      entry,
    ];
    saveRestoreAddress(job, restores);
  };
  // True when there is nothing left to restore. Never throws, so that the
  // job is finished whatever happens here.
  const restoreAddress = async () => {
    let restored = true;
    for (const entry of restores) {
      if (!entry.addressId || entry.restored) continue;
      // A job stopped meanwhile, for example by an uninstall, sends nothing.
      if (!isGenerationJobRunning(job.shop, job.runId)) return false;
      try {
        if (
          !(await restoreDefaultAddress(
            admin,
            entry.customerId,
            entry.addressId,
          ))
        ) {
          restored = false;
          continue;
        }
      } catch {
        restored = false;
        continue;
      }
      saveRestore({ ...entry, restored: true });
    }
    return restored;
  };
  // Read before the customer's first order only, so a resumed run keeps the
  // original.
  const prepareRestore = async (customerId: string) => {
    const entry = restores.find((saved) => saved.customerId === customerId);
    if (entry?.restored === false) return;
    saveRestore(
      entry
        ? { ...entry, restored: false }
        : {
            customerId,
            addressId: await getDefaultAddressId(admin, customerId),
            restored: false,
          },
    );
  };
  const finish = async (error: GenerationJob["error"] = null) => {
    if (!(await restoreAddress()) && !error) error = "address_restore";
    finishOrderJob(job, error);
  };

  try {
    await reconcileOrderRun(admin, job);
    const run = getOrderRun(job.shop, job.runId);
    const pending = run.filter((row) => row.status === "pending");
    if (job.mode === "reconcile" || !pending.length) return await finish();
    // The inputs are gone: the rest cannot be made like the others.
    if (job.customAttributesErased) return await finish("inputs_erased");

    // Also confirms the scopes, so it runs for given line items as well.
    // Only runs recorded before line items were chosen use the variant.
    const variantId = await getOrderGenerationVariant(admin);
    const lineItems =
      job.lineItems ?? (variantId ? [{ variantId, quantity: 1 }] : []);
    if (!lineItems.length) return await finish("missing_variant");
    const chosen = job.lineItemSource === "selected";

    const assignment = await assignCustomers(admin, job, run, pending);
    if ("error" in assignment) return await finish(assignment.error);

    for (const row of pending) {
      const lastAttempt = getLastOrderAttempt(job.shop);
      const wait = lastAttempt
        ? lastAttempt.getTime() + orderAttemptIntervalMs - Date.now()
        : 0;
      if (wait > 0) await setTimeout(wait);
      if (!isGenerationJobRunning(job.shop, job.runId)) return;

      const customer = assignment.customers.get(row.position)!;
      if (job.shippingAddress === "generated")
        await prepareRestore(customer.id);
      // Each order uses the line items as confirmed, or none is made.
      const changed = chosen ? await checkChosenLines(admin, job) : null;
      // Stopped while waiting, while reading the address or by an earlier
      // order: the stop stays.
      if (!isGenerationJobRunning(job.shop, job.runId)) return;
      if (changed) return await finish(changed);
      // A registration removed meanwhile stops the run; no other customer
      // takes its place.
      if (job.customerId && !isChosenCustomerAvailable(job))
        return await finish("selected_customer");
      const claimed = transitionOrder(row, "creating");
      if (!claimed) continue;
      const result = await createTestOrder(admin, {
        customerId: customer.id,
        lineItems: lineItems.map(
          ({ variantId, quantity, requiresShipping }) => ({
            variantId,
            quantity,
            requiresShipping,
          }),
        ),
        tag: orderTag(row),
        processedAt: job.processedAt,
        customAttributes: job.customAttributes,
        note: job.note,
        tags: job.tags,
        metafields: job.metafields,
        shippingAddress:
          job.shippingAddress === "generated"
            ? makeTestShippingAddress()
            : customer.address,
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
