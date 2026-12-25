import {
  and,
  asc,
  desc,
  eq,
  isNotNull,
  isNull,
  notInArray,
  or,
} from "drizzle-orm";

import db from "../db.server.ts";
import {
  generatedCustomerTable as customers,
  generationJobTable as jobs,
  unavailableDeletionStatuses,
} from "./schema.ts";

type Customer = typeof customers.$inferSelect;
type Status = Customer["status"];

export function isAvailableCustomer(row: Customer) {
  return !unavailableDeletionStatuses.some(
    (status) => status === row.deletionStatus,
  );
}

export function getGeneratedCustomerIds(shop: string) {
  return db
    .selectDistinct({ id: customers.customerId })
    .from(customers)
    .where(
      and(
        eq(customers.shop, shop),
        eq(customers.status, "completed"),
        isNotNull(customers.customerId),
        or(
          isNull(customers.deletionStatus),
          notInArray(customers.deletionStatus, [
            ...unavailableDeletionStatuses,
          ]),
        ),
      ),
    )
    .orderBy(
      desc(customers.createdAt),
      desc(customers.runId),
      asc(customers.position),
    )
    .all()
    .flatMap(({ id }) => (id ? [id] : []));
}

/**
 * Every customer the app recorded as created in the store, whatever its
 * state, so that one is never taken for an existing customer.
 */
export function getRecordedCustomerIds(shop: string) {
  return db
    .selectDistinct({ id: customers.customerId })
    .from(customers)
    .where(and(eq(customers.shop, shop), isNotNull(customers.customerId)))
    .all()
    .flatMap(({ id }) => (id ? [id] : []));
}

function runCondition(shop: string, runId: string) {
  return and(eq(customers.shop, shop), eq(customers.runId, runId));
}

export function getCustomerRun(shop: string, runId: string) {
  return db
    .select()
    .from(customers)
    .where(runCondition(shop, runId))
    .orderBy(asc(customers.position))
    .all();
}

export function reserveCustomerRun(shop: string, runId: string, count: number) {
  return db.transaction(
    (tx) => {
      const existing = tx
        .select({ position: customers.position })
        .from(customers)
        .where(runCondition(shop, runId))
        .get();
      if (existing) return [];

      const createdAt = new Date();
      return tx
        .insert(customers)
        .values(
          Array.from({ length: count }, (_, index) => ({
            shop,
            runId,
            position: index + 1,
            createdAt,
            status: "pending" as const,
          })),
        )
        .returning()
        .all();
    },
    { behavior: "immediate" },
  );
}

export function transitionCustomer(
  row: Customer,
  status: Status,
  customerId = row.customerId,
) {
  return db
    .update(customers)
    .set({ status, customerId })
    .where(
      and(
        runCondition(row.shop, row.runId),
        eq(customers.position, row.position),
        eq(customers.status, row.status),
      ),
    )
    .returning()
    .get();
}

// Rows that still create or search customers by the run's address.
export function needsBaseEmail(rows: Customer[]) {
  return rows.some(
    (row) =>
      isAvailableCustomer(row) &&
      ["pending", "creating", "addressing", "address_unknown"].includes(
        row.status,
      ),
  );
}

export function isBaseEmailErased(shop: string, runId: string) {
  return !!db
    .select({ erased: jobs.baseEmailErased })
    .from(jobs)
    .where(and(eq(jobs.shop, shop), eq(jobs.runId, runId)))
    .get()?.erased;
}

export function getCustomerBaseEmail(shop: string, runId: string) {
  return db
    .select({ baseEmail: jobs.baseEmail })
    .from(jobs)
    .where(and(eq(jobs.shop, shop), eq(jobs.runId, runId)))
    .get()?.baseEmail;
}

// Unfinished rows keep the address: creation and reconciliation search by it.
export function clearUnneededBaseEmail(shop: string, runId: string) {
  const needed = getCustomerRun(shop, runId).some(
    (row) =>
      row.status !== "completed" &&
      row.status !== "create_failed" &&
      row.deletionStatus !== "deleted" &&
      row.deletionStatus !== "absent",
  );
  if (needed) return;
  db.update(jobs)
    .set({ baseEmail: null })
    .where(and(eq(jobs.shop, shop), eq(jobs.runId, runId)))
    .run();
}
