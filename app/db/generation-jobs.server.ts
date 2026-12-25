import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  lte,
  notInArray,
  or,
  sql,
} from "drizzle-orm";

import db from "../db.server.ts";
import { recordAudit } from "./audit-log.server.ts";
import {
  clearUnneededBaseEmail,
  getCustomerRun,
  isAvailableCustomer,
  needsBaseEmail,
  reserveCustomerRun,
} from "./generated-customers.server.ts";
import {
  generatedCustomerTable as customers,
  generatedOrderTable as orders,
  generatedProductTable as products,
  generationJobTable as jobs,
  type OrderAttribute,
  type OrderMetafield,
  type OrderLineItem,
  type orderLineItemSources,
  type OrderShippingLine,
  type orderShippingAddresses,
  restoreAddressList,
} from "./schema.ts";

export type GenerationJob = typeof jobs.$inferSelect;
type Request =
  | { mode: "generate"; count: number; baseEmail?: string }
  | { mode: "retry-addresses" | "reconcile" | "resume" };

function jobKey(shop: string, runId: string) {
  return and(eq(jobs.shop, shop), eq(jobs.runId, runId));
}

export function getGenerationJob(shop: string, runId: string) {
  return db.select().from(jobs).where(jobKey(shop, runId)).get();
}

export function hasRunningGenerationJob(shop: string) {
  return !!db
    .select({ runId: jobs.runId })
    .from(jobs)
    .where(and(eq(jobs.shop, shop), eq(jobs.status, "running")))
    .get();
}

// A worker checks this before each write, so a job stopped meanwhile (for
// example by the uninstall webhook) sends no further requests.
export function isGenerationJobRunning(shop: string, runId: string) {
  return getGenerationJob(shop, runId)?.status === "running";
}

/** How long the inputs of a run are kept after it last ran. */
export const inputRetentionMs = 30 * 24 * 60 * 60_000;

/**
 * Erases the inputs of runs that last ran too long ago, whatever their
 * status. The rest of a run stays: the history, the deletion of what it made
 * and, for a run still waiting, putting back the customers' addresses.
 */
export function eraseExpiredInputs(now = new Date()) {
  db.transaction(
    (tx) => {
      const expired = tx
        .select()
        .from(jobs)
        .where(
          and(
            lte(
              sql`max(${jobs.queuedAt}, coalesce(${jobs.lastRunAt}, 0))`,
              now.getTime() - inputRetentionMs,
            ),
            or(
              isNotNull(jobs.baseEmail),
              isNotNull(jobs.customAttributes),
              isNotNull(jobs.note),
              isNotNull(jobs.tags),
              isNotNull(jobs.metafields),
              isNotNull(jobs.sourceOrderId),
              isNotNull(jobs.sourceCustomerId),
              isNotNull(jobs.restoreAddress),
            ),
          ),
        )
        .all();
      const shops = new Set<string>();
      for (const job of expired) {
        const inputs = !!(
          job.customAttributes ||
          job.note ||
          job.tags ||
          job.metafields
        );
        // Addresses already set back need no record. The others are still to
        // be set back, or explain why that is impossible.
        const restores = restoreAddressList(job.restoreAddress).filter(
          ({ restored }) => !restored,
        );
        tx.update(jobs)
          .set({
            baseEmail: null,
            baseEmailErased: job.baseEmailErased || !!job.baseEmail,
            customAttributes: null,
            note: null,
            tags: null,
            metafields: null,
            customAttributesErased: job.customAttributesErased || inputs,
            sourceOrderId: null,
            sourceCustomerId: null,
            restoreAddress: restores.length ? restores : null,
          })
          .where(jobKey(job.shop, job.runId))
          .run();
        if (inputs || job.baseEmail) shops.add(job.shop);
      }
      for (const shop of shops)
        recordAudit({
          shop,
          actor: "system",
          action: "erase",
          dataType: "run_input",
          at: now,
        });
    },
    { behavior: "immediate" },
  );
}

/**
 * What a run without its inputs can still do: put back addresses and look up
 * orders whose result is unknown. Neither uses the erased inputs.
 */
function hasOrderFollowUp(job: GenerationJob) {
  return (
    restoreAddressList(job.restoreAddress).some(
      ({ addressId, restored }) => !!addressId && restored === false,
    ) ||
    !!db
      .select({ position: orders.position })
      .from(orders)
      .where(
        and(
          eq(orders.shop, job.shop),
          eq(orders.runId, job.runId),
          eq(orders.status, "creating"),
        ),
      )
      .get()
  );
}

export function enqueueCustomerJob(
  shop: string,
  runId: string,
  request: Request,
) {
  db.transaction(
    (tx) => {
      // Running again would otherwise extend the time of expired inputs.
      if (request.mode !== "generate") eraseExpiredInputs();
      const existing = tx.select().from(jobs).where(jobKey(shop, runId)).get();
      if (existing && existing.kind !== "customers") return;
      if (existing?.status === "pending" || existing?.status === "running")
        return;

      const rows = getCustomerRun(shop, runId);
      let mode: GenerationJob["mode"];
      let baseEmail: string | undefined;
      let emailSource: "example" | "alias" | undefined;
      switch (request.mode) {
        case "generate":
          if (existing || rows.length) return;
          reserveCustomerRun(shop, runId, request.count);
          mode = "generate";
          baseEmail = request.baseEmail;
          emailSource = baseEmail ? "alias" : "example";
          break;
        case "resume":
          if (!existing?.error) return;
          if (existing.baseEmailErased && needsBaseEmail(rows)) return;
          mode = existing.mode;
          break;
        case "retry-addresses":
          if (
            !rows.some(
              (row) =>
                isAvailableCustomer(row) &&
                (row.status === "address_failed" ||
                  row.status === "address_pending"),
            )
          )
            return;
          mode = request.mode;
          break;
        case "reconcile":
          if (existing?.baseEmailErased) return;
          if (
            !rows.some(
              (row) =>
                isAvailableCustomer(row) &&
                ["creating", "addressing", "address_unknown"].includes(
                  row.status,
                ),
            )
          )
            return;
          mode = request.mode;
          break;
      }

      const queued = {
        mode,
        status: "pending" as const,
        error: null,
        queuedAt: new Date(),
      };
      tx.insert(jobs)
        .values({
          shop,
          runId,
          kind: "customers",
          baseEmail,
          emailSource,
          ...queued,
        })
        .onConflictDoUpdate({ target: [jobs.shop, jobs.runId], set: queued })
        .run();
    },
    { behavior: "immediate" },
  );
}

export function enqueueOrderJob(
  shop: string,
  runId: string,
  request:
    | {
        mode: "generate";
        count: number;
        customerId?: string;
        sourceOrderId?: string;
        sourceCustomerId?: string | null;
        lineItems?: OrderLineItem[];
        lineItemSource?: (typeof orderLineItemSources)[number];
        // Store currency of the chosen line items' prices.
        currencyCode?: string;
        processedAt?: Date;
        customAttributes?: OrderAttribute[];
        note?: string;
        tags?: string[];
        metafields?: OrderMetafield[];
        shippingAddress?: (typeof orderShippingAddresses)[number];
        shippingLine?: OrderShippingLine;
      }
    | { mode: "resume" | "reconcile" },
) {
  db.transaction(
    (tx) => {
      if (request.mode !== "generate") eraseExpiredInputs();
      const existing = tx.select().from(jobs).where(jobKey(shop, runId)).get();
      const queued = {
        status: "pending" as const,
        error: null,
        queuedAt: new Date(),
      };
      if (request.mode === "generate") {
        if (existing) return;
        tx.insert(jobs)
          .values({
            shop,
            runId,
            kind: "orders",
            mode: "generate",
            customerId: request.customerId,
            sourceOrderId: request.sourceOrderId,
            sourceCustomerId: request.sourceCustomerId,
            lineItems: request.lineItems,
            lineItemSource: request.lineItemSource,
            currencyCode: request.currencyCode,
            processedAt: request.processedAt,
            customAttributes: request.customAttributes,
            note: request.note,
            tags: request.tags,
            metafields: request.metafields,
            shippingAddress: request.shippingAddress,
            shippingLine: request.shippingLine,
            ...queued,
          })
          .run();
        tx.insert(orders)
          .values(
            Array.from({ length: request.count }, (_, index) => ({
              shop,
              runId,
              position: index + 1,
              status: "pending" as const,
            })),
          )
          .run();
        return;
      }

      if (
        existing?.kind !== "orders" ||
        existing.status === "pending" ||
        existing.status === "running"
      )
        return;
      if (request.mode === "resume" && !existing.error) return;
      // Orders created without the erased inputs would differ from the rest.
      if (
        request.mode === "resume" &&
        existing.customAttributesErased &&
        !hasOrderFollowUp(existing)
      )
        return;
      if (
        request.mode === "reconcile" &&
        (existing.error ||
          !tx
            .select({ position: orders.position })
            .from(orders)
            .where(
              and(
                eq(orders.shop, shop),
                eq(orders.runId, runId),
                eq(orders.status, "creating"),
              ),
            )
            .get())
      )
        return;
      tx.update(jobs)
        .set({
          ...queued,
          mode: request.mode === "resume" ? existing.mode : "reconcile",
        })
        .where(jobKey(shop, runId))
        .run();
    },
    { behavior: "immediate" },
  );
}

export function enqueueProductJob(
  shop: string,
  runId: string,
  request:
    | {
        mode: "generate";
        title: string;
        price: string;
        currencyCode: string;
      }
    | { mode: "resume" | "reconcile" },
) {
  db.transaction(
    (tx) => {
      const existing = tx.select().from(jobs).where(jobKey(shop, runId)).get();
      const queued = {
        status: "pending" as const,
        error: null,
        queuedAt: new Date(),
      };
      if (request.mode === "generate") {
        if (existing) return;
        tx.insert(jobs)
          .values({
            shop,
            runId,
            kind: "products",
            mode: "generate",
            productTitle: request.title,
            productPrice: request.price,
            currencyCode: request.currencyCode,
            ...queued,
          })
          .run();
        tx.insert(products)
          .values({ shop, runId, createdAt: new Date(), status: "pending" })
          .run();
        return;
      }

      if (
        existing?.kind !== "products" ||
        existing.status === "pending" ||
        existing.status === "running"
      )
        return;
      if (request.mode === "resume" && !existing.error) return;
      const row = tx
        .select({ status: products.status })
        .from(products)
        .where(and(eq(products.shop, shop), eq(products.runId, runId)))
        .get();
      // Only an unknown result or an image still being processed is checked.
      if (
        request.mode === "reconcile" &&
        (existing.error ||
          !row ||
          !["creating", "media_processing"].includes(row.status))
      )
        return;
      tx.update(jobs)
        .set({
          ...queued,
          mode: request.mode === "resume" ? existing.mode : "reconcile",
        })
        .where(jobKey(shop, runId))
        .run();
    },
    { behavior: "immediate" },
  );
}

// Only while the job runs, so that a customer's ID erased meanwhile is not
// saved again.
export function saveRestoreAddress(
  job: GenerationJob,
  restoreAddress: NonNullable<GenerationJob["restoreAddress"]>,
) {
  db.update(jobs)
    .set({ restoreAddress })
    .where(and(jobKey(job.shop, job.runId), eq(jobs.status, "running")))
    .run();
}

// Runs at every delivery of app/uninstalled. Shopify may redeliver it after a
// reinstall, so only data from before the uninstall is touched.
export function stopUninstalledShopJobs(shop: string, uninstalledAt: Date) {
  db.transaction(
    (tx) => {
      const earlierRuns = tx
        .select({ runId: customers.runId })
        .from(customers)
        .where(
          and(
            eq(customers.shop, shop),
            lte(customers.createdAt, uninstalledAt),
          ),
        );
      tx.update(jobs)
        .set({ baseEmail: null, baseEmailErased: true })
        .where(
          and(
            eq(jobs.shop, shop),
            isNotNull(jobs.baseEmail),
            inArray(jobs.runId, earlierRuns),
          ),
        )
        .run();
      // Additional details, notes, copied tags and metafields may hold
      // personal data.
      tx.update(jobs)
        .set({
          customAttributes: null,
          note: null,
          tags: null,
          metafields: null,
          customAttributesErased: true,
        })
        .where(
          and(
            eq(jobs.shop, shop),
            or(
              isNotNull(jobs.customAttributes),
              isNotNull(jobs.note),
              isNotNull(jobs.tags),
              isNotNull(jobs.metafields),
            ),
            lte(jobs.queuedAt, uninstalledAt),
          ),
        )
        .run();
      // They only served to find the inputs erased above.
      tx.update(jobs)
        .set({ sourceOrderId: null, sourceCustomerId: null })
        .where(and(eq(jobs.shop, shop), lte(jobs.queuedAt, uninstalledAt)))
        .run();
      // A worker still holding a stopped job cannot finish it as it was.
      tx.update(jobs)
        .set({ status: "failed", error: "uninstalled" })
        .where(
          and(
            eq(jobs.shop, shop),
            inArray(jobs.status, ["pending", "running"]),
            lte(jobs.queuedAt, uninstalledAt),
          ),
        )
        .run();
    },
    { behavior: "immediate" },
  );
}

export function recoverRunningJobs() {
  db.update(jobs)
    .set({ status: "pending" })
    .where(eq(jobs.status, "running"))
    .run();
}

export function claimGenerationJob(excludedShops: string[] = []) {
  return db.transaction(
    (tx) => {
      const job = tx
        .select()
        .from(jobs)
        .where(
          and(eq(jobs.status, "pending"), notInArray(jobs.shop, excludedShops)),
        )
        .orderBy(asc(jobs.queuedAt), asc(jobs.shop), asc(jobs.runId))
        .get();
      if (!job) return;
      return tx
        .update(jobs)
        .set({ status: "running", lastRunAt: new Date() })
        .where(jobKey(job.shop, job.runId))
        .returning()
        .get();
    },
    { behavior: "immediate" },
  );
}

export function finishGenerationJob(
  job: GenerationJob,
  status: "completed" | "partial_failed" | "failed",
  error: GenerationJob["error"] = null,
) {
  db.update(jobs)
    .set({ status, error, lastRunAt: new Date() })
    .where(and(jobKey(job.shop, job.runId), eq(jobs.status, "running")))
    .run();
  if (job.kind === "customers") clearUnneededBaseEmail(job.shop, job.runId);
}
