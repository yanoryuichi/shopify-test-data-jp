// Requests of customers to view their data, and the erasures that may arrive
// before the operator answered them. Also loaded by scripts/data-requests.ts,
// so imports of this app name the file extension.
import { and, asc, eq, isNull, lte, or } from "drizzle-orm";

import db from "../db.server.ts";
import { recordAudit } from "./audit-log.server.ts";
import {
  type CustomerSubject,
  eraseCustomerData,
  findEmailMatches,
  readCustomerData,
} from "./customer-data.server.ts";
import { customerDataRequestTable as requests } from "./schema.ts";
import { getShopUninstall, hasShopSession } from "./sessions.server.ts";

const dayMs = 24 * 60 * 60_000;
/** Shopify's limit to answer a request or to erase, from its receipt. */
export const requestLimitMs = 30 * dayMs;
// Two days earlier: expired data is looked for at intervals, and the time of
// an uninstall may have to be estimated.
export const holdLimitMs = 28 * dayMs;
/** How long the trace of a closed request is kept. */
export const closedRequestRetentionMs = 90 * dayMs;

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
  dataUntil: null,
};

const isOpen = and(isNull(requests.completedAt), isNull(requests.erasedAt));

function subjectOf(request: DataRequest): CustomerSubject {
  return {
    customerId: request.customerId,
    orderIds: request.orderIds ?? [],
    emailMatches: request.emailMatches ?? [],
  };
}

const readRequestData = (request: DataRequest) =>
  readCustomerData(request.shop, subjectOf(request), request.dataUntil);

/**
 * The uninstall that followed a request, if the app is in use again: what was
 * recorded after it has nothing to do with the request.
 */
function getLaterUninstall(shop: string, requestedAt: Date) {
  const uninstalledAt = getShopUninstall(shop);
  return uninstalledAt && uninstalledAt >= requestedAt && hasShopSession(shop)
    ? uninstalledAt
    : null;
}

/**
 * Records a request once; a redelivery changes nothing. One that arrives when
 * the store's data is gone is kept for its answer, but without saving again
 * who the customer is.
 */
export function recordDataRequest(
  shop: string,
  requestId: string,
  { customerId, email, orderIds }: CustomerIdentity,
  receivedAt: Date,
) {
  const subject = {
    customerId,
    orderIds,
    emailMatches: findEmailMatches(shop, email),
  };
  const installed = hasShopSession(shop);
  // Without a session nothing newer is recorded yet.
  const dataUntil = installed
    ? getLaterUninstall(shop, receivedAt)
    : new Date();
  const gone =
    !!dataUntil && !hasEntries(readCustomerData(shop, subject, dataUntil));
  db.insert(requests)
    .values({
      shop,
      requestId,
      receivedAt,
      dataUntil,
      ...(gone
        ? { shopRedacted: !installed }
        : { ...subject, email: customerId ? null : email }),
    })
    .onConflictDoNothing()
    .run();
}

/**
 * Keeps what is recorded after a reinstall out of the answers to requests
 * made before the uninstall. The first uninstall after a request counts.
 */
export function limitOpenRequests(shop: string, uninstalledAt: Date) {
  db.update(requests)
    .set({ dataUntil: hasShopSession(shop) ? uninstalledAt : new Date() })
    .where(
      and(
        eq(requests.shop, shop),
        isOpen,
        isNull(requests.dataUntil),
        lte(requests.receivedAt, uninstalledAt),
      ),
    )
    .run();
}

type CustomerData = ReturnType<typeof readCustomerData>;

const hasEntries = (data: CustomerData) =>
  Object.values(data).some((entries) => entries.length);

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
  return hasEntries(data) ? data : null;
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
        .where(and(eq(requests.shop, shop), isOpen))
        .all()
        .map((request) => ({
          request,
          before: readRequestData(request),
        }));
      erase();
      for (const { request, before } of open) {
        const after = readRequestData(request);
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

/**
 * Erases a customer's data in the store. Repeating it changes nothing. A late
 * delivery spares what was recorded after a reinstall, if the uninstall is
 * still known; otherwise the data is erased.
 */
export function redactCustomer(
  shop: string,
  { customerId, email, orderIds }: CustomerIdentity,
  triggeredAt = new Date(),
  now = new Date(),
) {
  const subject = {
    customerId,
    orderIds,
    emailMatches: findEmailMatches(shop, email),
  };
  const until = getLaterUninstall(shop, triggeredAt);
  eraseWithOpenRequests(
    shop,
    now,
    () => eraseCustomerData(shop, subject, until),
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
    data: readRequestData(request),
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
    .where(and(requestKey(shop, requestId), isOpen))
    .get();
  if (!request) return false;
  closeRequest(request, { completedAt: new Date() });
  return true;
}

/**
 * Erases data set aside for requests not answered before its deadline, and
 * the traces of requests closed long ago.
 */
export function eraseExpiredDataRequests(now = new Date()) {
  const expired = db
    .select()
    .from(requests)
    .where(lte(requests.eraseBy, now))
    .all();
  for (const request of expired) {
    closeRequest(request, { erasedAt: now });
    recordAudit({
      shop: request.shop,
      actor: "system",
      action: "erase",
      dataType: "data_request",
      at: now,
    });
  }
  const closedUntil = new Date(now.getTime() - closedRequestRetentionMs);
  db.delete(requests)
    .where(
      or(
        lte(requests.completedAt, closedUntil),
        lte(requests.erasedAt, closedUntil),
      ),
    )
    .run();
  return expired.length;
}
