import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";

import {
  isRemoved,
  type CleanupKind,
} from "../db/generated-data-cleanup.server";
import { getCustomerRun } from "../db/generated-customers.server";
import { getOrderRun } from "../db/generated-orders.server";
import { getProductRun } from "../db/generated-products.server";
import type { GenerationJob } from "../db/generation-jobs.server";
import { restoreAddressList } from "../db/schema";
import {
  readResourceLabels,
  type ResourceLabel,
} from "./shopify/resource-labels.server";

const gidPatterns = {
  customers: /^gid:\/\/shopify\/Customer\/[0-9]+$/,
  orders: /^gid:\/\/shopify\/Order\/[0-9]+$/,
  products: /^gid:\/\/shopify\/Product\/[0-9]+$/,
};

function recordedRows(shop: string, runId: string, kind: CleanupKind) {
  switch (kind) {
    case "customers":
      return getCustomerRun(shop, runId).map((row) => ({
        position: row.position,
        status: row.status as string,
        id: row.customerId,
        deletionStatus: row.deletionStatus,
      }));
    case "orders":
      return getOrderRun(shop, runId).map((row) => ({
        position: row.position,
        status: row.status as string,
        id: row.orderId,
        deletionStatus: row.deletionStatus,
      }));
    case "products": {
      const row = getProductRun(shop, runId);
      return row
        ? [
            {
              position: 1,
              status: row.status as string,
              id: row.productId,
              deletionStatus: row.deletionStatus,
            },
          ]
        : [];
    }
  }
}

/**
 * Every resource of a run in order, with its generation and deletion status.
 * Names are read from Shopify only when asked; they are never stored. A
 * resource without a readable name keeps a null label and is shown by ID.
 */
export async function getRunItems(
  admin: AdminApiContext | null,
  shop: string,
  runId: string,
  kind: CleanupKind,
) {
  const rows = recordedRows(shop, runId, kind).map((row) => ({
    ...row,
    id: row.id && gidPatterns[kind].test(row.id) ? row.id : null,
  }));
  const ids = admin
    ? rows
        .filter((row) => row.id && !isRemoved(row.deletionStatus))
        .map((row) => row.id as string)
    : [];
  const labels = ids.length
    ? await readResourceLabels(admin as AdminApiContext, kind, [
        ...new Set(ids),
      ])
    : new Map<string, ResourceLabel>();
  return rows.map((row) => {
    const label = row.id ? labels.get(row.id) : undefined;
    return { ...row, label: label?.name ?? null, email: label?.email ?? null };
  });
}

export type RunItem = Awaited<ReturnType<typeof getRunItems>>[number];

/**
 * True when a customer without a default address before its first order may
 * keep a generated one as default: there is none to set back. That needs an
 * order that may exist, created or sent with an unknown result. An order not
 * sent yet or rejected changed nothing. Orders recorded before their customer
 * was saved count for every customer of the run.
 */
function keepsGeneratedAddress(job: GenerationJob) {
  const missing = restoreAddressList(job.restoreAddress).filter(
    ({ addressId }) => !addressId,
  );
  if (!missing.length) return false;
  const sent = getOrderRun(job.shop, job.runId).filter(
    ({ status }) => status === "completed" || status === "creating",
  );
  return missing.some(({ customerId }) =>
    sent.some((row) => !row.customerId || row.customerId === customerId),
  );
}

/**
 * The confirmed conditions of a run, for display. The address for email
 * aliases is left out: it is kept only while a retry may need it. Only the
 * method of making emails is shown.
 */
export function describeRunJob(job: GenerationJob | undefined | null) {
  if (!job) return null;
  if (job.kind === "products")
    return {
      kind: job.kind,
      title: job.productTitle,
      price: job.productPrice,
      currencyCode: job.currencyCode,
    };
  if (job.kind === "orders")
    return {
      kind: job.kind,
      // Runs recorded before line items were chosen have no source; their
      // line items, if any, were copied.
      lineItemSource:
        job.lineItemSource ?? (job.lineItems ? "duplicate" : "auto"),
      lineItemCount: job.lineItems?.length ?? 0,
      // The chosen line items as confirmed, with the price at confirmation.
      chosenLines:
        job.lineItemSource === "selected"
          ? (job.lineItems ?? []).map(
              ({ label, sku, quantity, unitPrice, testProduct }) => ({
                label: label ?? "",
                sku: sku ?? null,
                quantity,
                unitPrice: unitPrice ?? "0",
                testProduct: testProduct ?? false,
              }),
            )
          : [],
      currencyCode: job.currencyCode,
      processedAt: job.processedAt?.toISOString() ?? null,
      customerSelected: !!job.customerId,
      customAttributes: job.customAttributes ?? [],
      note: job.note,
      tags: job.tags ?? [],
      // Names only: the values were shown when the user confirmed.
      metafields: (job.metafields ?? []).map(
        ({ namespace, key }) => `${namespace}.${key}`,
      ),
      customAttributesErased: job.customAttributesErased,
      shippingAddress: job.shippingAddress,
      shippingLine: job.shippingLine,
      // Orders may have replaced it and it was not set back yet.
      addressRestorePending: restoreAddressList(job.restoreAddress).some(
        ({ addressId, restored }) => !!addressId && restored === false,
      ),
      addressNotRestorable: keepsGeneratedAddress(job),
    };
  return { kind: job.kind, emailSource: job.emailSource };
}

/**
 * Whether the details of a run hold customer data, so that sending them is
 * recorded in the audit log: IDs of customers or orders, with or without
 * names, or inputs that may hold personal data. Counts and statuses do not.
 */
export function holdsCustomerData(
  items: RunItem[],
  conditions: ReturnType<typeof describeRunJob>,
) {
  if (conditions?.kind === "products") return false;
  return (
    items.some(({ id }) => id) ||
    (conditions?.kind === "orders" &&
      !!(
        conditions.note ||
        conditions.customAttributes.length ||
        conditions.tags.length ||
        conditions.metafields.length
      ))
  );
}

export type RunConditions = NonNullable<ReturnType<typeof describeRunJob>>;
