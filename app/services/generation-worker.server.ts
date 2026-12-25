import { recordAudit } from "../db/audit-log.server";
import {
  claimGenerationJob,
  finishGenerationJob,
  type GenerationJob,
  getGenerationJob,
  isGenerationJobRunning,
  recoverRunningJobs,
} from "../db/generation-jobs.server";
import { eraseExpiredData } from "../db/retention.server";
import { logServerError } from "../server-log.server";
import { unauthenticated } from "../shopify.server";
import {
  CustomerGenerationThrottled,
  generateCustomers,
  reconcileCustomerRun,
  retryCustomerAddresses,
  summarizeCustomerRun,
} from "./customer-generation.server";
import { getShopsInCleanup } from "./generated-data-cleanup.server";
import { processOrderJob } from "./order-generation.server";
import { processProductJob } from "./product-generation.server";
import { checkCustomerGenerationAccess } from "./shopify/customer-write.server";
import { checkDevelopmentStore } from "./shopify/development-store.server";

export async function processNextGenerationJob() {
  const job = claimGenerationJob(getShopsInCleanup());
  if (!job) return false;

  await processJob(job);
  // Products are no customer data.
  if (job.kind !== "products") {
    // Missing when the records were erased meanwhile.
    const status = getGenerationJob(job.shop, job.runId)?.status;
    recordAudit({
      shop: job.shop,
      actor: "system",
      action: "generate",
      dataType: job.kind === "orders" ? "order" : "customer",
      result:
        status === "completed"
          ? "succeeded"
          : status === "partial_failed"
            ? "partial"
            : "failed",
    });
  }
  return true;
}

async function processJob(job: GenerationJob) {
  const { shop, runId } = job;
  const context = await unauthenticated.admin(shop).catch(() => null);
  if (
    !context ||
    context.session.shop !== shop ||
    context.session.isOnline ||
    (context.session.expires && context.session.expires.getTime() <= Date.now())
  ) {
    finishGenerationJob(job, "failed", "session");
    return;
  }

  try {
    const { admin } = context;
    if ((await checkDevelopmentStore(admin)) !== "allowed") {
      finishGenerationJob(job, "failed", "store_access");
      return;
    }
    if (job.kind === "orders") {
      await processOrderJob(admin, job);
      return;
    }
    if (job.kind === "products") {
      await processProductJob(admin, job);
      return;
    }
    if ((await checkCustomerGenerationAccess(admin)) !== "allowed") {
      finishGenerationJob(job, "failed", "customer_access");
      return;
    }

    const isActive = () => isGenerationJobRunning(shop, runId);
    // Resolve writes interrupted by a previous process before continuing.
    await reconcileCustomerRun(admin, shop, runId, isActive);
    if (job.mode === "generate") {
      await generateCustomers(admin, shop, runId, isActive);
    } else if (job.mode === "retry-addresses") {
      await retryCustomerAddresses(admin, shop, runId, isActive);
    }
    if (job.mode !== "reconcile") {
      await reconcileCustomerRun(admin, shop, runId, isActive);
    }

    const result = summarizeCustomerRun(shop, runId);
    const status =
      result.completed === result.total
        ? "completed"
        : result.completed || result.addressFailed || result.addressUnknown
          ? "partial_failed"
          : "failed";
    finishGenerationJob(
      job,
      status,
      result.emailErased ? "email_erased" : null,
    );
  } catch (error) {
    const authFailure =
      error instanceof Response && [401, 403].includes(error.status);
    if (error instanceof CustomerGenerationThrottled) {
      finishGenerationJob(job, "failed", "throttled");
    } else {
      finishGenerationJob(
        job,
        "failed",
        authFailure ? "session" : "processing",
      );
    }
  }
}

/** The operator checks these lines (docs/production.md). They hold no data. */
function eraseExpiredDataLogged() {
  try {
    eraseExpiredData();
  } catch (error) {
    console.error("Expired data erasure failed.");
    logServerError(error);
    return false;
  }
  console.log("Expired data erasure succeeded.");
  return true;
}

declare global {
  // eslint-disable-next-line no-var
  var generationWorkerStarted: boolean | undefined;
}

export function startGenerationWorker() {
  if (globalThis.generationWorkerStarted) return;
  globalThis.generationWorkerStarted = true;

  let recovered = false;
  let nextErasure = 0;
  async function run() {
    let delay = 1000;
    try {
      if (!recovered) {
        recoverRunningJobs();
        recovered = true;
      }
      if (Date.now() >= nextErasure) {
        if (!eraseExpiredDataLogged()) {
          // No job may use inputs that should have been erased.
          delay = 60_000;
          return;
        }
        nextErasure = Date.now() + 60 * 60_000;
      }
      if (await processNextGenerationJob()) delay = 0;
    } catch {
      // Avoid logging SDK errors or DB queries that could contain private data.
      console.error("Generation worker could not process the queue.");
      recovered = false;
    } finally {
      setTimeout(() => void run(), delay).unref();
    }
  }
  setTimeout(() => void run(), 0).unref();
}
