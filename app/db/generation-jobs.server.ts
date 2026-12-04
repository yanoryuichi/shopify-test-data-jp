import { and, asc, eq } from "drizzle-orm";

import db from "../db.server";
import {
  getCustomerRun,
  reserveCustomerRun,
} from "./generated-customers.server";
import { generationJobTable as jobs } from "./schema";

export type GenerationJob = typeof jobs.$inferSelect;
type Request =
  | { mode: "generate"; count: number }
  | { mode: "retry-addresses" | "reconcile" | "resume" };

function jobKey(shop: string, runId: string) {
  return and(eq(jobs.shop, shop), eq(jobs.runId, runId));
}

export function getGenerationJob(shop: string, runId: string) {
  return db.select().from(jobs).where(jobKey(shop, runId)).get();
}

export function enqueueCustomerJob(
  shop: string,
  runId: string,
  request: Request,
) {
  db.transaction(
    (tx) => {
      const existing = tx.select().from(jobs).where(jobKey(shop, runId)).get();
      if (existing?.status === "pending" || existing?.status === "running")
        return;

      const rows = getCustomerRun(shop, runId);
      let mode: GenerationJob["mode"];
      switch (request.mode) {
        case "generate":
          if (existing || rows.length) return;
          reserveCustomerRun(shop, runId, request.count);
          mode = "generate";
          break;
        case "resume":
          if (!existing?.error) return;
          mode = existing.mode;
          break;
        case "retry-addresses":
          if (
            !rows.some(
              (row) =>
                row.status === "address_failed" ||
                row.status === "address_pending",
            )
          )
            return;
          mode = request.mode;
          break;
        case "reconcile":
          if (
            !rows.some((row) =>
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
        .values({ shop, runId, kind: "customers", ...queued })
        .onConflictDoUpdate({ target: [jobs.shop, jobs.runId], set: queued })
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

export function claimGenerationJob() {
  return db.transaction(
    (tx) => {
      const job = tx
        .select()
        .from(jobs)
        .where(eq(jobs.status, "pending"))
        .orderBy(asc(jobs.queuedAt), asc(jobs.shop), asc(jobs.runId))
        .get();
      if (!job) return;
      return tx
        .update(jobs)
        .set({ status: "running" })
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
    .set({ status, error })
    .where(and(jobKey(job.shop, job.runId), eq(jobs.status, "running")))
    .run();
}
