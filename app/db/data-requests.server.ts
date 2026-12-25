// Requests of customers to view their data, and the erasures that may arrive
// before the operator answered them. Also loaded by scripts/data-requests.ts,
// so imports of this app name the file extension.
import { and, asc, eq, isNull, lte } from "drizzle-orm";

import db from "../db.server.ts";
import {
  type CustomerSubject,
  eraseCustomerData,
  findEmailMatches,
  readCustomerData,
} from "./customer-data.server.ts";
import { customerDataRequestTable as requests } from "./schema.ts";

const dayMs = 24 * 60 * 60_000;
/** Shopify's limit to answer a request or to erase, from its receipt. */
export const requestLimitMs = 30 * dayMs;
// Two days earlier: expired data is looked for at intervals, and the time of
// an uninstall may have to be estimated.
const holdLimitMs = 28 * dayMs;

type DataRequest = typeof requests.$inferSelect;
export type CustomerIdentity = {
  customerId: string | null;
  email: string | null;
  orderIds: string[];
};

const requestKey = (shop: string, requestId: string) =>
  and(eq(requests.shop, shop), eq(requests.requestId, requestId));

const cleared = {
  customerId: null,
  email: null,
  orderIds: null,
  emailMatches: null,
  heldData: null,
  eraseBy: null,
};

function subjectOf(request: DataRequest): CustomerSubject {
  return {
    customerId: request.customerId,
    orderIds: request.orderIds ?? [],
    emailMatches: request.emailMatches ?? [],
  };
}

/** Records a request once; a redelivery changes nothing. */
export function recordDataRequest(
  shop: string,
  requestId: string,
  { customerId, email, orderIds }: CustomerIdentity,
  receivedAt: Date,
) {
  db.insert(requests)
    .values({
      shop,
      requestId,
      receivedAt,
      customerId,
      email: customerId ? null : email,
      orderIds,
      emailMatches: findEmailMatches(shop, email),
    })
    .onConflictDoNothing()
    .run();
}

type CustomerData = ReturnType<typeof readCustomerData>;

/** The entries that an erasure removed or changed, as they were before it. */
function erasedEntries(before: CustomerData, after: CustomerData) {
  const erased = <Entry>(earlier: Entry[], later: Entry[]) => {
    const kept = new Set(later.map((entry) => JSON.stringify(entry)));
    return earlier.filter((entry) => !kept.has(JSON.stringify(entry)));
  };
  const data = {
    registrations: erased(before.registrations, after.registrations),
    generatedCustomers: erased(
      before.generatedCustomers,
      after.generatedCustomers,
    ),
    generatedOrders: erased(before.generatedOrders, after.generatedOrders),
    runs: erased(before.runs, after.runs),
  };
  return Object.values(data).some((entries) => entries.length) ? data : null;
}

/**
 * Runs an erasure while keeping, apart from the app's records, what an open
 * request still needs for its answer. Everything kept gets a deadline,
 * counted from the time the erasure became due. An earlier one stays.
 */
export function eraseWithOpenRequests(
  shop: string,
  dueFrom: Date,
  erase: () => void,
  concerns: (request: DataRequest) => boolean,
  shopRedacted = false,
) {
  db.transaction(
    () => {
      const deadline = new Date(dueFrom.getTime() + holdLimitMs);
      const open = db
        .select()
        .from(requests)
        .where(
          and(
            eq(requests.shop, shop),
            isNull(requests.completedAt),
            isNull(requests.erasedAt),
          ),
        )
        .all()
        .map((request) => ({
          request,
          before: readCustomerData(shop, subjectOf(request)),
        }));
      erase();
      for (const { request, before } of open) {
        const after = readCustomerData(shop, subjectOf(request));
        const erased = erasedEntries(before, after);
        const concerned = concerns(request);
        if (!erased && !concerned) continue;
        db.update(requests)
          .set({
            heldData: erased
              ? [...(request.heldData ?? []), erased]
              : request.heldData,
            eraseBy:
              request.eraseBy && request.eraseBy < deadline
                ? request.eraseBy
                : deadline,
            shopRedacted: request.shopRedacted || (shopRedacted && concerned),
          })
          .where(requestKey(shop, request.requestId))
          .run();
      }
    },
    { behavior: "immediate" },
  );
}

/** Erases a customer's data in the store. Repeating it changes nothing. */
export function redactCustomer(
  shop: string,
  { customerId, email, orderIds }: CustomerIdentity,
  now = new Date(),
) {
  const subject = {
    customerId,
    orderIds,
    emailMatches: findEmailMatches(shop, email),
  };
  eraseWithOpenRequests(
    shop,
    now,
    () => eraseCustomerData(shop, subject),
    (request) =>
      (!!customerId && request.customerId === customerId) ||
      (!!email && request.email === email),
  );
}

export function getDataRequests() {
  return db.select().from(requests).orderBy(asc(requests.receivedAt)).all();
}

/** The data for the answer: what is recorded now and what was set aside. */
export function getDataRequestAnswer(shop: string, requestId: string) {
  const request = db
    .select()
    .from(requests)
    .where(requestKey(shop, requestId))
    .get();
  if (!request) return;
  const { customerId, email, orderIds, heldData } = request;
  return {
    shop,
    requestId,
    receivedAt: request.receivedAt,
    completedAt: request.completedAt,
    erasedAt: request.erasedAt,
    customer: { customerId, email, orderIds },
    data: readCustomerData(shop, subjectOf(request)),
    heldData: heldData ?? [],
  };
}

function closeRequest(
  request: DataRequest,
  closed: { completedAt: Date } | { erasedAt: Date },
) {
  const key = requestKey(request.shop, request.requestId);
  if (request.shopRedacted) db.delete(requests).where(key).run();
  else
    db.update(requests)
      .set({ ...cleared, ...closed })
      .where(key)
      .run();
}

/** Marks a request as answered and erases what identified the customer. */
export function completeDataRequest(shop: string, requestId: string) {
  const request = db
    .select()
    .from(requests)
    .where(
      and(
        requestKey(shop, requestId),
        isNull(requests.completedAt),
        isNull(requests.erasedAt),
      ),
    )
    .get();
  if (!request) return false;
  closeRequest(request, { completedAt: new Date() });
  return true;
}

/** Erases data set aside for requests not answered before its deadline. */
export function eraseExpiredDataRequests(now = new Date()) {
  const expired = db
    .select()
    .from(requests)
    .where(lte(requests.eraseBy, now))
    .all();
  for (const request of expired) closeRequest(request, { erasedAt: now });
  return expired.length;
}
