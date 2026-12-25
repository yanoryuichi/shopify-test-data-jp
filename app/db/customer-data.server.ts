// Finds and erases what the app holds about one customer. Also loaded by
// scripts/data-requests.ts, so imports of this app name the file extension.
import {
  and,
  eq,
  inArray,
  isNotNull,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import { customerRunEmail } from "../customer-generation.ts";
import db from "../db.server.ts";
import {
  type EmailMatch,
  generatedCustomerTable as customers,
  generatedOrderTable as orders,
  generatedProductTable as products,
  generationJobTable as jobs,
  restoreAddressList,
  testCustomerTable as testCustomers,
} from "./schema.ts";

export type CustomerSubject = {
  customerId: string | null;
  orderIds: string[];
  emailMatches: EmailMatch[];
};

// A single JSON parameter: a request may list more IDs than SQLite allows
// parameters.
const listed = (values: string[]) =>
  sql`(select value from json_each(${JSON.stringify(values)}))`;

/**
 * Emails of customers are not stored, but those the app made name their run
 * and position. An address given for aliases is stored while a run needs it.
 */
export function findEmailMatches(
  shop: string,
  email: string | null,
): EmailMatch[] {
  const address = email?.trim().toLowerCase();
  if (!address) return [];
  const matches: EmailMatch[] = db
    .select({ runId: jobs.runId })
    .from(jobs)
    .where(and(eq(jobs.shop, shop), eq(sql`lower(${jobs.baseEmail})`, address)))
    .all()
    .map(({ runId }) => ({ runId, position: null }));

  const found = address.match(
    /^(?:tdjp-([0-9a-f-]{36})-(\d+)@example\.com|[^@]+\+tdjp([0-9a-f]{8})-(\d+)@.+)$/,
  );
  if (!found) return matches;
  const [, runId, runPosition, token, aliasPosition] = found;
  const rows = db
    .select({
      runId: customers.runId,
      position: customers.position,
      baseEmail: jobs.baseEmail,
      emailSource: jobs.emailSource,
    })
    .from(customers)
    .leftJoin(
      jobs,
      and(eq(jobs.shop, customers.shop), eq(jobs.runId, customers.runId)),
    )
    .where(
      and(
        eq(customers.shop, shop),
        eq(customers.position, Number(runPosition ?? aliasPosition)),
        runId
          ? eq(sql`lower(${customers.runId})`, runId)
          : eq(sql`lower(substr(${customers.runId}, 1, 8))`, token),
      ),
    )
    .all();
  return [
    ...matches,
    ...rows
      .filter(
        (row) =>
          runId ||
          // The address may be cleared already; the run and position are left.
          (row.baseEmail
            ? customerRunEmail(row.runId, row.position, row.baseEmail) ===
              address
            : row.emailSource !== "example"),
      )
      .map(({ runId, position }) => ({ runId, position })),
  ];
}

/**
 * Runs with anything recorded up to the given time. A retry renews queuedAt,
 * so the rows of a run count too.
 */
export function getRunIdsUntil(shop: string, until: Date) {
  return [
    ...db
      .select({ runId: jobs.runId })
      .from(jobs)
      .where(and(eq(jobs.shop, shop), lte(jobs.queuedAt, until)))
      .all(),
    ...db
      .select({ runId: customers.runId })
      .from(customers)
      .where(and(eq(customers.shop, shop), lte(customers.createdAt, until)))
      .all(),
    ...db
      .select({ runId: orders.runId })
      .from(orders)
      .where(and(eq(orders.shop, shop), lte(orders.attemptedAt, until)))
      .all(),
    ...db
      .select({ runId: products.runId })
      .from(products)
      .where(and(eq(products.shop, shop), lte(products.createdAt, until)))
      .all(),
  ].map(({ runId }) => runId);
}

/** With a time, only what was recorded up to it, not after a reinstall. */
function findCustomerData(
  shop: string,
  subject: CustomerSubject,
  until: Date | null,
) {
  const earlier = until && new Set(getRunIdsUntil(shop, until));
  const inTime = ({ runId }: { runId: string }) =>
    !earlier || earlier.has(runId);
  const customerRows = db
    .select()
    .from(customers)
    .where(
      and(
        eq(customers.shop, shop),
        or(
          subject.customerId
            ? eq(customers.customerId, subject.customerId)
            : undefined,
          ...subject.emailMatches.map(({ runId, position }) =>
            position === null
              ? undefined
              : and(
                  eq(customers.runId, runId),
                  eq(customers.position, position),
                ),
          ),
          sql`false`,
        ),
      ),
    )
    .all()
    .filter(inTime);
  const ids = [
    ...new Set(
      [subject.customerId, ...customerRows.map((row) => row.customerId)].filter(
        (id): id is string => !!id,
      ),
    ),
  ];
  const orderRows = db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.shop, shop),
        or(
          inArray(orders.customerId, listed(ids)),
          inArray(orders.orderId, listed(subject.orderIds)),
        ),
      ),
    )
    .all()
    .filter(inTime);
  const runIds = [
    ...customerRows,
    ...orderRows,
    ...subject.emailMatches.filter(({ position }) => position === null),
  ].map(({ runId }) => runId);
  // The quotes of the JSON string keep one ID from matching a longer one.
  const restores: SQL[] = ids.map(
    (id) => sql`instr(${jobs.restoreAddress}, ${JSON.stringify(id)}) > 0`,
  );
  const jobRows = db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.shop, shop),
        or(
          inArray(jobs.runId, listed(runIds)),
          inArray(jobs.customerId, listed(ids)),
          inArray(jobs.sourceCustomerId, listed(ids)),
          inArray(jobs.sourceOrderId, listed(subject.orderIds)),
          ...(restores.length
            ? [and(isNotNull(jobs.restoreAddress), or(...restores))]
            : []),
        ),
      ),
    )
    .all()
    .filter(inTime);
  const registrations = db
    .select()
    .from(testCustomers)
    .where(
      and(
        eq(testCustomers.shop, shop),
        inArray(testCustomers.customerId, listed(ids)),
        until ? lte(testCustomers.registeredAt, until) : undefined,
      ),
    )
    .all();
  return { ids, customerRows, orderRows, jobRows, registrations };
}

/**
 * What the app holds about the customer, for the answer to a request. IDs of
 * other customers in the same runs are left out.
 */
export function readCustomerData(
  shop: string,
  subject: CustomerSubject,
  until: Date | null,
) {
  const { ids, customerRows, orderRows, jobRows, registrations } =
    findCustomerData(shop, subject, until);
  const own = (id: string | null) => (id && ids.includes(id) ? id : null);
  return {
    registrations: registrations.map(({ customerId, registeredAt }) => ({
      customerId,
      registeredAt,
    })),
    generatedCustomers: customerRows.map(
      ({ runId, position, customerId, createdAt, status, deletionStatus }) => ({
        runId,
        position,
        customerId,
        createdAt,
        status,
        deletionStatus,
      }),
    ),
    generatedOrders: orderRows.map(
      ({ runId, position, orderId, customerId, attemptedAt, status }) => ({
        runId,
        position,
        orderId,
        customerId: own(customerId),
        attemptedAt,
        status,
      }),
    ),
    runs: jobRows.map((job) => ({
      runId: job.runId,
      kind: job.kind,
      queuedAt: job.queuedAt,
      customerId: own(job.customerId),
      sourceCustomerId: own(job.sourceCustomerId),
      sourceOrderId:
        own(job.sourceCustomerId) ||
        subject.orderIds.includes(job.sourceOrderId ?? "")
          ? job.sourceOrderId
          : null,
      baseEmail: job.baseEmail,
      processedAt: job.processedAt,
      lineItems: job.lineItems,
      customAttributes: job.customAttributes,
      note: job.note,
      tags: job.tags,
      metafields: job.metafields,
      shippingLine: job.shippingLine,
      restoreAddress: restoreAddressList(job.restoreAddress).filter(
        ({ customerId }) => ids.includes(customerId),
      ),
    })),
  };
}

/**
 * Erases the customer's records: rows are deleted rather than cleared, so
 * that a worker in the middle of a request finds nothing to save its result
 * to. Related jobs lose the inputs that may describe the customer and stop.
 */
export function eraseCustomerData(
  shop: string,
  subject: CustomerSubject,
  until: Date | null,
) {
  const { ids, customerRows, orderRows, jobRows, registrations } =
    findCustomerData(shop, subject, until);
  for (const { customerId } of registrations)
    db.delete(testCustomers)
      .where(
        and(
          eq(testCustomers.shop, shop),
          eq(testCustomers.customerId, customerId),
        ),
      )
      .run();
  for (const { runId, position } of customerRows)
    db.delete(customers)
      .where(
        and(
          eq(customers.shop, shop),
          eq(customers.runId, runId),
          eq(customers.position, position),
        ),
      )
      .run();
  for (const { runId, position } of orderRows)
    db.delete(orders)
      .where(
        and(
          eq(orders.shop, shop),
          eq(orders.runId, runId),
          eq(orders.position, position),
        ),
      )
      .run();

  for (const job of jobRows) {
    const key = and(eq(jobs.shop, shop), eq(jobs.runId, job.runId));
    const table = job.kind === "customers" ? customers : orders;
    const rest = db
      .select({ position: table.position })
      .from(table)
      .where(and(eq(table.shop, shop), eq(table.runId, job.runId)))
      .get();
    if (!rest) {
      db.delete(jobs).where(key).run();
      continue;
    }
    const active = job.status === "pending" || job.status === "running";
    const stopped = active
      ? ({ status: "failed", error: "customer_redacted" } as const)
      : {};
    if (job.kind === "customers") {
      // Other customers of the run are left as they are.
      if (job.baseEmail)
        db.update(jobs)
          .set({ ...stopped, baseEmail: null, baseEmailErased: true })
          .where(key)
          .run();
      continue;
    }
    const chosen = !!job.customerId && ids.includes(job.customerId);
    const restores = restoreAddressList(job.restoreAddress).filter(
      ({ customerId }) => !ids.includes(customerId),
    );
    db.update(jobs)
      .set({
        ...stopped,
        customerId: chosen ? null : job.customerId,
        sourceOrderId: null,
        sourceCustomerId: null,
        customAttributes: null,
        note: null,
        tags: null,
        metafields: null,
        // Also keeps a run without its chosen customer from taking another.
        customAttributesErased:
          job.customAttributesErased ||
          chosen ||
          !!(job.customAttributes || job.note || job.tags || job.metafields),
        restoreAddress: restores.length ? restores : null,
      })
      .where(key)
      .run();
  }
}
