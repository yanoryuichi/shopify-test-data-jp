/** Which customers the customer dialog of order generation searches (#80). */
export const customerFilters = ["target", "normal", "all"] as const;
export type CustomerFilter = (typeof customerFilters)[number];
// "テスト顧客" is every customer orders can be made for (#80 comment); the
// three match the product dialog ("テスト商品", "通常商品", "すべて").
export const customerFilterLabels: Record<CustomerFilter, string> = {
  target: "テスト顧客",
  normal: "通常顧客",
  all: "すべて",
};

export type CustomerKind = "generated" | "registered" | "unregistered";
// Shared with the registration page (#79). Generated and registered
// customers are the test customers.
export const customerKindLabels = {
  generated: { label: "生成済み", tone: "info" },
  registered: { label: "登録済み", tone: "success" },
  unregistered: { label: "未登録", tone: "neutral" },
} as const satisfies Record<CustomerKind, object>;

/**
 * A customer as listed for choosing. Only a selectable one may be chosen for
 * orders: a generated customer the app can use, or a registered existing one.
 */
export type OrderCustomer = {
  id: string;
  name: string;
  email: string | null;
  kind: CustomerKind;
  selectable: boolean;
};

/** Shown wherever an existing customer is about to be registered (#79). */
export const registrationNotice =
  "テスト利用が許可された顧客のみ登録してください。ストア管理者・開発者・スタッフなどの関係者が所有し、テスト注文の生成先として使うことに同意した顧客が対象です。注文生成に伴い、顧客の住所録への住所の追加や既定の住所の変更など、顧客の関連データが変更される場合があります。";

/** Search results with the term and filter they were found for. */
export type CustomerResults = {
  term: string;
  filter: CustomerFilter;
  customers: OrderCustomer[];
  nextCursor: string | null;
  message: string | null;
};

/**
 * The results after an answer. A next page is added only to results of the
 * same term and filter; any other answer replaces them, so customers of
 * different searches are never mixed.
 */
export function receiveCustomerResults(
  current: CustomerResults | null,
  request: { more: boolean; term: string; filter: CustomerFilter },
  answer: {
    customers: OrderCustomer[];
    nextCursor: string | null;
    message: string | null;
  },
): CustomerResults {
  const sameSearch =
    !!current &&
    current.term === request.term &&
    current.filter === request.filter;
  const append = request.more && sameSearch && !answer.message;
  return {
    term: request.term,
    filter: request.filter,
    customers: append
      ? [
          ...current!.customers,
          ...answer.customers.filter(
            ({ id }) => !current!.customers.some((seen) => seen.id === id),
          ),
        ]
      : answer.customers,
    nextCursor: answer.nextCursor,
    message: answer.message,
  };
}

/**
 * The cursor to read more with: that of the search that was run, so more
 * results are always of the same term and filter, whatever is being edited.
 */
export function nextCustomerCursor(
  results: CustomerResults | null,
  searching: boolean,
) {
  if (!results?.nextCursor || results.message || searching) return null;
  return results.nextCursor;
}

/**
 * The customer after a registration: a registered existing customer can be
 * chosen from then on. Others are left as they are.
 */
export function markRegistered(
  customers: OrderCustomer[],
  customerId: string,
): OrderCustomer[] {
  return customers.map((customer) =>
    customer.id === customerId && customer.kind === "unregistered"
      ? { ...customer, kind: "registered", selectable: true }
      : customer,
  );
}
