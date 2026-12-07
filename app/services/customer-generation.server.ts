import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";

import { customerRunEmail } from "../customer-generation";
import {
  getCustomerBaseEmail,
  getCustomerRun,
  isAvailableCustomer,
  isBaseEmailErased,
  needsBaseEmail,
  transitionCustomer,
} from "../db/generated-customers.server";
import { customerRunTag, makeTestCustomer } from "./customer-test-data.server";
import {
  createTestCustomer,
  findTestCustomer,
  registerTestCustomerAddress,
} from "./shopify/customer-write.server";

type Customer = ReturnType<typeof getCustomerRun>[number];

export class CustomerGenerationThrottled extends Error {}

// Whether the job may send the next request. Callers outside the worker
// have no running job to check.
type IsActive = () => boolean;
const always: IsActive = () => true;

async function registerAddress(
  admin: AdminApiContext,
  row: Customer,
  isActive: IsActive,
) {
  if (!row.customerId || !isAvailableCustomer(row) || !isActive()) return;
  const claimed = transitionCustomer(row, "addressing");
  if (!claimed) return;

  const result = await registerTestCustomerAddress(admin, row.customerId);
  if (result.status === "throttled") {
    transitionCustomer(claimed, row.status);
    throw new CustomerGenerationThrottled();
  }
  if (result.status === "created") {
    transitionCustomer(claimed, "completed");
  } else {
    transitionCustomer(
      claimed,
      result.status === "rejected" ? "address_failed" : "address_unknown",
    );
  }
}

export async function generateCustomers(
  admin: AdminApiContext,
  shop: string,
  runId: string,
  isActive = always,
) {
  const baseEmail = getCustomerBaseEmail(shop, runId);
  // Without the erased address, creation would fall back to example.com.
  const erased = isBaseEmailErased(shop, runId);
  for (const row of getCustomerRun(shop, runId)) {
    if (!isActive()) return;
    if (row.status === "address_pending") {
      await registerAddress(admin, row, isActive);
      continue;
    }
    if (row.status !== "pending" || erased) continue;
    const claimed = transitionCustomer(row, "creating");
    if (!claimed) continue;

    const result = await createTestCustomer(
      admin,
      makeTestCustomer(runId, row.position, baseEmail),
    );
    if (result.status === "throttled") {
      transitionCustomer(claimed, "pending");
      throw new CustomerGenerationThrottled();
    }
    if (result.status === "unknown") continue;
    if (result.status === "rejected") {
      transitionCustomer(claimed, "create_failed");
      continue;
    }

    const saved = transitionCustomer(claimed, "address_pending", result.id);
    if (saved) await registerAddress(admin, saved, isActive);
  }
}

export async function reconcileCustomerRun(
  admin: AdminApiContext,
  shop: string,
  runId: string,
  isActive = always,
) {
  // The search needs the address used at creation.
  if (isBaseEmailErased(shop, runId)) return;
  const baseEmail = getCustomerBaseEmail(shop, runId);
  for (const row of getCustomerRun(shop, runId)) {
    if (!isActive()) return;
    if (!isAvailableCustomer(row)) continue;
    if (
      row.status !== "creating" &&
      row.status !== "addressing" &&
      row.status !== "address_unknown"
    )
      continue;

    const match = await findTestCustomer(
      admin,
      customerRunTag(runId, row.position),
      customerRunEmail(runId, row.position, baseEmail),
    );
    if (!match) continue;
    if (row.status === "creating") {
      transitionCustomer(
        row,
        match.hasTestAddress ? "completed" : "address_pending",
        match.id,
      );
    } else if (match.id === row.customerId && match.hasTestAddress) {
      transitionCustomer(row, "completed");
    }
  }
}

export async function retryCustomerAddresses(
  admin: AdminApiContext,
  shop: string,
  runId: string,
  isActive = always,
) {
  const rows = getCustomerRun(shop, runId);
  for (const row of rows) {
    if (row.status === "address_failed" || row.status === "address_pending") {
      await registerAddress(admin, row, isActive);
    }
  }
}

export function summarizeCustomerRun(shop: string, runId: string) {
  const rows = getCustomerRun(shop, runId);
  const erased = isBaseEmailErased(shop, runId);
  const statuses = rows.map((row) => row.status);
  const count = (...matches: Customer["status"][]) =>
    statuses.filter((status) => matches.includes(status)).length;

  return {
    runId,
    total: statuses.length,
    completed: count("completed"),
    addressFailed: count("address_failed", "address_pending"),
    retryableAddresses: rows.some(
      (row) =>
        isAvailableCustomer(row) &&
        ["address_failed", "address_pending"].includes(row.status),
    ),
    // Unfinished rows that cannot continue without the erased address.
    emailErased: erased && needsBaseEmail(rows),
    reconcilable:
      !erased &&
      rows.some(
        (row) =>
          isAvailableCustomer(row) &&
          ["creating", "addressing", "address_unknown"].includes(row.status),
      ),
    createFailed: count("create_failed"),
    addressUnknown: count("addressing", "address_unknown"),
    createUnknown: count("creating"),
    pending: count("pending"),
  };
}
