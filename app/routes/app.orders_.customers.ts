import { data, type ActionFunctionArgs } from "react-router";
import * as v from "valibot";

import { getGeneratedCustomerIds } from "../db/generated-customers.server";
import { searchGeneratedCustomers } from "../services/shopify/order-write.server";
import { authenticate } from "../shopify.server";

const termSchema = v.pipe(v.string(), v.trim(), v.maxLength(254));
const headers = { "Cache-Control": "private, no-store" };

function failure(message: string, status: number) {
  return data(
    { message, customers: [], truncated: false },
    { status, headers },
  );
}

// Read only. POST keeps names and email addresses out of URLs and access logs.
export async function action({ request }: ActionFunctionArgs) {
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData().catch((): null => null);
  const term = v.safeParse(termSchema, form?.get("term"));
  if (!term.success) return failure("検索語を確認してください。", 400);

  try {
    const result = await searchGeneratedCustomers(
      admin,
      getGeneratedCustomerIds(session.shop),
      term.output,
    );
    return data({ message: null, ...result }, { headers });
  } catch (error) {
    // Reauthentication responses must reach the Shopify SDK.
    if (error instanceof Response && error.status !== 403) throw error;
    return failure(
      "テスト顧客を検索できませんでした。時間をおいて再度お試しください。",
      503,
    );
  }
}
