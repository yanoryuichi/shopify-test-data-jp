import { and, eq, ne, notExists, sql } from "drizzle-orm";

import db from "../db.server";
import { getCleanupRows, isRemoved } from "../db/generated-data-cleanup.server";
import {
  generatedCustomerTable as customers,
  generationJobTable as jobs,
} from "../db/schema";
import { summarizeCustomerRun } from "./customer-generation.server";
import { summarizeOrderRun } from "./order-generation.server";

export function getGenerationHistory(shop: string) {
  return db.transaction((tx) => {
    const jobRuns = tx
      .select({
        runId: jobs.runId,
        kind: jobs.kind,
        status: jobs.status,
        error: jobs.error,
        at: jobs.queuedAt,
        duplicated: sql<boolean>`${jobs.lineItems} is not null`.mapWith(
          Boolean,
        ),
        processedAt: jobs.processedAt,
      })
      .from(jobs)
      // Product runs are added to the history with their own summary (#44).
      .where(and(eq(jobs.shop, shop), ne(jobs.kind, "products")))
      .all()
      .map((run) => ({ ...run, kind: run.kind as "customers" | "orders" }));

    const legacyRuns = tx
      .select({
        runId: customers.runId,
        at: sql`min(${customers.createdAt})`.mapWith(customers.createdAt),
      })
      .from(customers)
      .where(
        and(
          eq(customers.shop, shop),
          notExists(
            tx
              .select({ runId: jobs.runId })
              .from(jobs)
              .where(
                and(
                  eq(jobs.shop, customers.shop),
                  eq(jobs.runId, customers.runId),
                ),
              ),
          ),
        ),
      )
      .groupBy(customers.runId)
      .all()
      .map(({ runId, at }) => ({
        runId,
        at,
        kind: "customers" as const,
        status: null,
        error: null,
        duplicated: false,
        processedAt: null,
      }));

    return [...jobRuns, ...legacyRuns]
      .sort(
        (a, b) =>
          b.at.getTime() - a.at.getTime() || b.runId.localeCompare(a.runId),
      )
      .map(({ runId, at, kind, status, error, duplicated, processedAt }) => {
        const cleanup = getCleanupRows(shop, runId, kind);
        const removed = cleanup.filter((row) =>
          isRemoved(row.deletionStatus),
        ).length;
        const unresolved = cleanup.filter(
          (row) => row.deletionStatus && !isRemoved(row.deletionStatus),
        ).length;
        const base = {
          runId,
          at: at.toISOString(),
          error,
          cleanup: { total: cleanup.length, removed, unresolved },
        };
        if (kind === "orders") {
          const { total, completed, failed, unknown, pending } =
            summarizeOrderRun(shop, runId);
          return {
            ...base,
            kind,
            status,
            duplicated,
            processedAt: processedAt?.toISOString() ?? null,
            total,
            completed,
            failed,
            unknown,
            pending,
            addressFailed: 0,
          };
        }

        const result = summarizeCustomerRun(shop, runId);
        return {
          ...base,
          kind,
          status:
            status ??
            (result.completed === result.total
              ? "completed"
              : result.completed ||
                  result.addressFailed ||
                  result.addressUnknown
                ? "partial_failed"
                : "failed"),
          total: result.total,
          completed: result.completed,
          failed: result.createFailed,
          unknown: result.createUnknown + result.addressUnknown,
          pending: result.pending,
          addressFailed: result.addressFailed,
          duplicated: false,
        };
      });
  });
}
