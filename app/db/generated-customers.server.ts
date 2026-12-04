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

import db from "../db.server";
import {
  generatedCustomerTable as customers,
  unavailableDeletionStatuses,
} from "./schema";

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
          notInArray(customers.deletionStatus, [...unavailableDeletionStatuses]),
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
