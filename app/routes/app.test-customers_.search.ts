import { data } from "react-router";
import * as v from "valibot";

import { recordUserAudit } from "../db/audit-log.server";
import { getRecordedCustomerIds } from "../db/generated-customers.server";
import { getTestCustomerIds } from "../db/test-customers.server";
import type { CustomerKind } from "../order-customers";
import { searchStoreCustomers } from "../services/shopify/store-customers.server";
import { developmentStoreRead } from "../development-store-access.server";

const termSchema = v.pipe(v.string(), v.trim(), v.maxLength(254));
const headers = { "Cache-Control": "private, no-store" };

function failure(message: string, status: number) {
  return data(
    { message, customers: [], truncated: false },
    { status, headers },
  );
}

// Read only. POST keeps names and email addresses out of URLs and access logs.
export const action = developmentStoreRead(
  failure,
  async ({ request }, { admin, session, sessionToken }) => {
    const form = await request.formData().catch((): null => null);
    const term = v.safeParse(termSchema, form?.get("term"));
    if (!term.success) return failure("検索語を確認してください。", 400);

    try {
      const result = await searchStoreCustomers(admin, term.output);
      const generated = new Set(getRecordedCustomerIds(session.shop));
      const registered = new Set(getTestCustomerIds(session.shop));
      const kindOf = (id: string): CustomerKind =>
        generated.has(id)
          ? "generated"
          : registered.has(id)
            ? "registered"
            : "unregistered";
      recordUserAudit({ session, sessionToken }, "search", "customer");
      return data(
        {
          message: null,
          truncated: result.truncated,
          customers: result.customers.map((customer) => ({
            ...customer,
            kind: kindOf(customer.id),
          })),
        },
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
