import { data } from "react-router";
import * as v from "valibot";

import { recordUserAudit } from "../db/audit-log.server";
import {
  getGeneratedCustomerIds,
  getRecordedCustomerIds,
} from "../db/generated-customers.server";
import { getTestCustomerIds } from "../db/test-customers.server";
import {
  customerFilters,
  type CustomerKind,
  type OrderCustomer,
} from "../order-customers";
import { searchGeneratedCustomers } from "../services/shopify/order-write.server";
import {
  searchStoreCustomers,
  storeCustomerSearchLimit,
} from "../services/shopify/store-customers.server";
import { developmentStoreRead } from "../development-store-access.server";

const inputSchema = v.variant("filter", [
  v.object({
    term: v.pipe(v.string(), v.trim(), v.maxLength(254)),
    filter: v.literal("target"),
    // The position in the customers the app can use.
    after: v.optional(
      v.pipe(v.string(), v.regex(/^\d{1,9}$/), v.transform(Number)),
    ),
  }),
  v.object({
    term: v.pipe(v.string(), v.trim(), v.maxLength(254)),
    filter: v.picklist(["normal", "all"]),
    // Shopify's cursor of the previous page.
    after: v.optional(v.pipe(v.string(), v.maxLength(500))),
  }),
]);
const headers = { "Cache-Control": "private, no-store" };
// Pages of Shopify's search read at most for one answer of normal
// customers, so that a store with many test customers is not read at once.
export const normalCustomerPagesMax = 5;

type Answer = {
  message: string | null;
  customers: OrderCustomer[];
  nextCursor: string | null;
};

function failure(message: string, status: number) {
  return data<Answer>(
    { message, customers: [], nextCursor: null },
    { status, headers },
  );
}

// Read only. POST keeps names and email addresses out of URLs and access logs.
// Customers are looked up in the authenticated store only, and told apart by
// the app's own records for that store.
export const action = developmentStoreRead(
  failure,
  async ({ request }, { admin, session, sessionToken }) => {
    const form = await request.formData().catch((): null => null);
    const filter = form?.get("filter");
    const input = v.safeParse(inputSchema, {
      term: form?.get("term") ?? "",
      filter: customerFilters.find((value) => value === filter),
      after: form?.get("after") || undefined,
    });
    if (!input.success) return failure("検索条件を確認してください。", 400);

    const { shop } = session;
    const registered = getTestCustomerIds(shop);
    const usable = getGeneratedCustomerIds(shop);
    try {
      if (input.output.filter === "target") {
        // Registered existing customers first: there are few and they are
        // chosen on purpose. Unregistered customers are never searched.
        const result = await searchGeneratedCustomers(
          admin,
          [...new Set([...registered, ...usable])],
          input.output.term,
          new Set(registered),
          input.output.after,
        );
        recordUserAudit({ session, sessionToken }, "search", "customer");
        return data<Answer>({ message: null, ...result }, { headers });
      }

      const recorded = new Set(getRecordedCustomerIds(shop));
      const registeredSet = new Set(registered);
      const usableSet = new Set(usable);
      const kindOf = (id: string): CustomerKind =>
        recorded.has(id)
          ? "generated"
          : registeredSet.has(id)
            ? "registered"
            : "unregistered";
      const { term, filter } = input.output;
      const customers: OrderCustomer[] = [];
      let after = input.output.after;
      let nextCursor: string | null = null;
      // Normal customers cannot be asked of Shopify, so test customers are
      // left out of its pages. Whole pages are read until there are enough,
      // and the next cursor is that of the last page read.
      for (let page = 0; page < normalCustomerPagesMax; page++) {
        const result = await searchStoreCustomers(admin, term, after);
        for (const customer of result.customers) {
          const kind = kindOf(customer.id);
          if (filter === "normal" && kind !== "unregistered") continue;
          customers.push({
            ...customer,
            kind,
            // A generated customer the app cannot use, such as one without
            // an address, is shown but cannot be chosen.
            selectable:
              registeredSet.has(customer.id) || usableSet.has(customer.id),
          });
        }
        nextCursor = result.nextCursor;
        if (
          filter === "all" ||
          !nextCursor ||
          customers.length >= storeCustomerSearchLimit
        )
          break;
        after = nextCursor;
      }
      recordUserAudit({ session, sessionToken }, "search", "customer");
      return data<Answer>(
        { message: null, customers, nextCursor },
        { headers },
      );
    } catch (error) {
      // Reauthentication responses must reach the Shopify SDK.
      if (error instanceof Response && error.status !== 403) throw error;
      recordUserAudit(
        { session, sessionToken },
        "search",
        "customer",
        "failed",
      );
      return failure(
        "顧客を検索できませんでした。顧客データへのアクセス権限を確認し、時間をおいて再度お試しください。",
        503,
      );
    }
  },
);
