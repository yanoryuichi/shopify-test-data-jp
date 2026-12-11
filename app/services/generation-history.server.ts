import { and, eq, inArray, sql } from "drizzle-orm";

import db from "../db.server";
import { getCleanupRows, isRemoved } from "../db/generated-data-cleanup.server";
import {
  generatedCustomerTable as customers,
  generationJobTable as jobs,
} from "../db/schema";
import { summarizeCustomerRun } from "./customer-generation.server";
import { summarizeOrderRun } from "./order-generation.server";
import { summarizeProductRun } from "./product-generation.server";

export const historyPageSize = 20;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Every run of the shop as (runId, at): jobs, plus customer runs recorded
// before jobs existed.
function runKeys(shop: string) {
  return sql`
    select ${jobs.runId} as runId, ${jobs.queuedAt} as at
    from ${jobs} where ${jobs.shop} = ${shop}
    union all
    select ${customers.runId}, min(${customers.createdAt})
    from ${customers}
    where ${customers.shop} = ${shop} and not exists (
      select 1 from ${jobs}
      where ${jobs.shop} = ${customers.shop} and ${jobs.runId} = ${customers.runId}
    )
    group by ${customers.runId}`;
}

/**
 * Lists one page of the shop's runs, newest first. A page outside the
 * existing pages shows the nearest one.
 */
export function getGenerationHistoryPage(shop: string, requestedPage: number) {
  return db.transaction((tx) => {
    const { count } = tx.get<{ count: number }>(
      sql`select count(*) as count from (${runKeys(shop)})`,
    );
    const pageCount = Math.max(1, Math.ceil(count / historyPageSize));
    const page = Number.isSafeInteger(requestedPage)
      ? Math.min(Math.max(requestedPage, 1), pageCount)
      : 1;
    const runs = readRuns(
      tx,
      shop,
      historyPageSize,
      (page - 1) * historyPageSize,
    );
    return { runs, page, pageCount };
  });
}

export function getGenerationHistory(shop: string) {
  return db.transaction((tx) => readRuns(tx, shop, -1, 0));
}

/** One run of the shop, as listed in the history, or nothing. */
export function getGenerationRun(shop: string, runId: string) {
  return db.transaction((tx) => {
    const keys = tx.all<{ runId: string; at: number }>(sql`
      select runId, at from (${runKeys(shop)}) where runId = ${runId}`);
    return summarizeRuns(tx, shop, keys)[0];
  });
}

function readRuns(tx: Tx, shop: string, limit: number, offset: number) {
  const keys = tx.all<{ runId: string; at: number }>(sql`
    select runId, at from (${runKeys(shop)})
    order by at desc, runId desc
    limit ${limit} offset ${offset}`);
  return summarizeRuns(tx, shop, keys);
}

function summarizeRuns(
  tx: Tx,
  shop: string,
  keys: { runId: string; at: number }[],
) {
  if (keys.length === 0) return [];

  const jobRuns = new Map(
    tx
      .select({
        runId: jobs.runId,
        kind: jobs.kind,
        status: jobs.status,
        error: jobs.error,
        // Runs recorded before line items were chosen have no source.
        duplicated:
          sql<boolean>`${jobs.lineItems} is not null and coalesce(${jobs.lineItemSource}, 'duplicate') = 'duplicate'`.mapWith(
            Boolean,
          ),
        processedAt: jobs.processedAt,
      })
      .from(jobs)
      .where(
        and(
          eq(jobs.shop, shop),
          inArray(
            jobs.runId,
            keys.map(({ runId }) => runId),
          ),
        ),
      )
      .all()
      .map((run) => [run.runId, run]),
  );

  return keys
    .map(({ runId, at: queuedAt }) => ({
      at: new Date(queuedAt),
      ...(jobRuns.get(runId) ?? {
        runId,
        kind: "customers" as const,
        status: null,
        error: null,
        duplicated: false,
        processedAt: null,
      }),
    }))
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
      if (kind === "products") {
        const result = summarizeProductRun(shop, runId);
        return {
          ...base,
          kind,
          status,
          duplicated: false,
          processedAt: null,
          total: result.total,
          completed: result.completed,
          failed: result.failed,
          unknown: result.unknown + result.mediaProcessing,
          pending: result.pending,
          addressFailed: 0,
          imageIssues: result.mediaFailed + result.mediaTimeout,
        };
      }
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
          imageIssues: 0,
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
            : result.completed || result.addressFailed || result.addressUnknown
              ? "partial_failed"
              : "failed"),
        total: result.total,
        completed: result.completed,
        failed: result.createFailed,
        unknown: result.createUnknown + result.addressUnknown,
        pending: result.pending,
        addressFailed: result.addressFailed,
        imageIssues: 0,
        duplicated: false,
      };
    });
}
