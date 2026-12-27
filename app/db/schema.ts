import {
  blob,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

export type OrderLineItem = {
  variantId: string;
  quantity: number;
  // Set for chosen variants only: what the user confirmed, kept so that a
  // resumed run can tell a changed price and the run can be shown later.
  label?: string;
  sku?: string | null;
  unitPrice?: string;
  testProduct?: boolean;
  // Given to the line item when the order is made: the variant's setting
  // when the user confirmed it, or the source order's line item. Missing in
  // runs recorded before #82, whose line items were sent without it.
  requiresShipping?: boolean;
};
export const orderLineItemSources = ["duplicate", "selected"] as const;
export type OrderAttribute = { key: string; value: string };
export type OrderMetafield = {
  namespace: string;
  key: string;
  type: string;
  value: string;
};
export type OrderShippingLine = {
  title: string;
  amount: string;
  currencyCode: string;
};
export const orderShippingAddresses = ["customer", "generated"] as const;
export type OrderRestoreAddress = {
  customerId: string;
  // Empty when the customer had no default address to restore.
  addressId: string | null;
  // False while orders may have replaced the default address. Missing in
  // runs recorded before it was added.
  restored?: boolean;
};

/** Saved restore entries; runs recorded before the list held a single one. */
export function restoreAddressList(
  value: OrderRestoreAddress | OrderRestoreAddress[] | null,
) {
  return value ? [value].flat() : [];
}

const deletionFields = () => ({
  deletionStatus: text({
    enum: ["deleted", "absent", "blocked", "rejected", "unknown"],
  }),
  deletedAt: integer({ mode: "timestamp_ms" }),
});

export const unavailableDeletionStatuses = [
  "deleted",
  "absent",
  "unknown",
] as const;

export const sessionTable = sqliteTable(
  "session",
  {
    id: text().notNull().primaryKey(),
    shop: text().notNull(),
    state: text().notNull(),
    isOnline: integer({ mode: "boolean" }).notNull().default(false),
    scope: text(),
    expires: text(),
    accessToken: text().notNull(),
    userId: blob({ mode: "bigint" }),
    firstName: text(),
    lastName: text(),
    email: text(),
    accountOwner: integer({ mode: "boolean" }),
    locale: text(),
    collaborator: integer({ mode: "boolean" }),
    emailVerified: integer({ mode: "boolean" }),
    refreshToken: text(),
    refreshTokenExpires: text(),
    // When the authentication that got the token began, so that a late uninstall
    // webhook spares the session of a reinstall. Empty in rows stored before it.
    updatedAt: integer({ mode: "timestamp_ms" })
      .$defaultFn(() => new Date())
      .$onUpdateFn(() => new Date()),
  },
  (table) => [index("session_shop_idx").on(table.shop)],
);

export const generatedCustomerTable = sqliteTable(
  "generated_customer",
  {
    shop: text().notNull(),
    runId: text().notNull(),
    position: integer().notNull(),
    createdAt: integer({ mode: "timestamp_ms" }).notNull(),
    customerId: text(),
    ...deletionFields(),
    status: text({
      enum: [
        "pending",
        "creating",
        "create_failed",
        "address_pending",
        "addressing",
        "address_failed",
        "address_unknown",
        "completed",
      ],
    }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.shop, table.runId, table.position] }),
  ],
);

export const generationJobTable = sqliteTable(
  "generation_job",
  {
    shop: text().notNull(),
    runId: text().notNull(),
    kind: text({ enum: ["customers", "orders", "products"] }).notNull(),
    status: text({
      enum: ["pending", "running", "completed", "partial_failed", "failed"],
    }).notNull(),
    mode: text({
      enum: ["generate", "retry-addresses", "reconcile"],
    }).notNull(),
    error: text({
      enum: [
        "store_access",
        "customer_access",
        "session",
        "processing",
        "throttled",
        "order_access",
        "missing_customer",
        "selected_customer",
        "customer_address",
        "address_restore",
        "missing_variant",
        "line_item_unavailable",
        "line_item_changed",
        "uninstalled",
        "email_erased",
        "product_access",
        "product_currency",
        "customer_redacted",
        "inputs_erased",
      ],
    }),
    queuedAt: integer({ mode: "timestamp_ms" }).notNull(),
    // When a worker last started or finished the run. Its inputs are kept for
    // a limited time from here. Empty in runs not processed since it was added.
    lastRunAt: integer({ mode: "timestamp_ms" }),
    // User-specified address for aliases. Cleared once no retry can need it.
    baseEmail: text(),
    // How customer emails are made. Kept for display after the address above
    // is cleared. Empty for runs recorded before it whose method is unknown.
    emailSource: text({ enum: ["example", "alias"] }),
    // Set when the uninstall webhook, a customer's redaction or the end of the
    // retention period erased the address before it was done.
    baseEmailErased: integer({ mode: "boolean" }).notNull().default(false),
    // Customer chosen for an order run. Empty when the worker picks one.
    customerId: text(),
    // Order the inputs were copied from and its customer, kept only to find
    // them again for a privacy request. Empty in runs recorded before #93.
    sourceOrderId: text(),
    sourceCustomerId: text(),
    // Variants and quantities copied from a source order or chosen by the
    // user. Empty for runs recorded before choosing, which used one variant
    // picked by the worker.
    lineItems: text({ mode: "json" }).$type<OrderLineItem[]>(),
    // Where the line items came from. Empty for runs recorded before it,
    // whose line items, if any, were copied.
    lineItemSource: text({ enum: orderLineItemSources }),
    // Processed date given to every order of the run. Empty for the current
    // time at creation.
    processedAt: integer({ mode: "timestamp_ms" }),
    // Additional details given to every order, as confirmed by the user.
    customAttributes: text({ mode: "json" }).$type<OrderAttribute[]>(),
    // Note given to every order, as confirmed by the user. Empty for none.
    note: text(),
    // Tags copied from a source order, added to the app's own tags.
    tags: text({ mode: "json" }).$type<string[]>(),
    // Metafields copied from a source order, as confirmed by the user.
    metafields: text({ mode: "json" }).$type<OrderMetafield[]>(),
    // Set when the uninstall webhook, a customer's redaction or the end of the
    // retention period erased the additional details, note, copied tags or
    // metafields, or the chosen customer. The name predates all but the first.
    customAttributesErased: integer({ mode: "boolean" })
      .notNull()
      .default(false),
    // Shipping address source for every order. Empty for no address.
    shippingAddress: text({ enum: orderShippingAddresses }),
    // Shipping method read from the store's delivery settings at submission.
    shippingLine: text({ mode: "json" }).$type<OrderShippingLine>(),
    // Default addresses of the customers before generated addresses replaced
    // them, each read once so that a resumed run restores the same ones.
    // Runs recorded before customers varied by order hold a single one.
    restoreAddress: text({ mode: "json" }).$type<
      OrderRestoreAddress | OrderRestoreAddress[]
    >(),
    // Title and price of a generated product, as confirmed by the user. The
    // price is a decimal string in the store currency recorded with it. The
    // currency is also recorded for the prices of chosen order line items.
    productTitle: text(),
    productPrice: text(),
    currencyCode: text(),
  },
  (table) => [
    primaryKey({ columns: [table.shop, table.runId] }),
    index("generation_job_queue_idx").on(table.status, table.queuedAt),
  ],
);

export const generatedOrderTable = sqliteTable(
  "generated_order",
  {
    shop: text().notNull(),
    runId: text().notNull(),
    position: integer().notNull(),
    orderId: text(),
    // Customer the order is made for, assigned before the first attempt so
    // that a resumed run keeps it. Empty in runs recorded before it.
    customerId: text(),
    ...deletionFields(),
    rejection: text({ mode: "json" }).$type<{
      code: string | null;
      field: string | null;
    }>(),
    attemptedAt: integer({ mode: "timestamp_ms" }),
    status: text({
      enum: ["pending", "creating", "create_failed", "completed"],
    }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.shop, table.runId, table.position] }),
    index("generated_order_shop_attempt_idx").on(table.shop, table.attemptedAt),
  ],
);

export const generatedProductTable = sqliteTable(
  "generated_product",
  {
    shop: text().notNull(),
    runId: text().notNull(),
    createdAt: integer({ mode: "timestamp_ms" }).notNull(),
    productId: text(),
    ...deletionFields(),
    rejection: text({ mode: "json" }).$type<{
      code: string | null;
      field: string | null;
    }>(),
    attemptedAt: integer({ mode: "timestamp_ms" }),
    // "creating" is an attempt whose result is unknown. "media_processing"
    // has a product whose image Shopify has not finished processing.
    status: text({
      enum: [
        "pending",
        "creating",
        "create_failed",
        "media_processing",
        "media_failed",
        "media_timeout",
        "completed",
      ],
    }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.shop, table.runId] })],
);

// Existing customers of a store that the user registered for test orders.
// Only the IDs are kept; names, emails and addresses stay in Shopify.
export const testCustomerTable = sqliteTable(
  "test_customer",
  {
    shop: text().notNull(),
    customerId: text().notNull(),
    registeredAt: integer({ mode: "timestamp_ms" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.shop, table.customerId] })],
);

// When a store uninstalled the app: shop/redact arrives days later and must
// spare what was recorded after a reinstall. Each uninstall has a deadline of
// its own, so a later one does not replace it.
export const shopUninstallTable = sqliteTable(
  "shop_uninstall",
  {
    shop: text().notNull(),
    uninstalledAt: integer({ mode: "timestamp_ms" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.shop, table.uninstalledAt] })],
);

/** Runs found by the email of a request; no position for the whole run. */
export type EmailMatch = { runId: string; position: number | null };

// Requests of customers to view their data, answered by the operator by hand.
// Never read by the generation features.
export const customerDataRequestTable = sqliteTable(
  "customer_data_request",
  {
    shop: text().notNull(),
    requestId: text().notNull(),
    receivedAt: integer({ mode: "timestamp_ms" }).notNull(),
    // The fields below identify the customer. They are cleared once the
    // request is completed or its data is erased.
    customerId: text(),
    // Only for requests without a customer ID.
    email: text(),
    orderIds: text({ mode: "json" }).$type<string[]>(),
    emailMatches: text({ mode: "json" }).$type<EmailMatch[]>(),
    // Data erased from the other tables before the request was answered.
    heldData: text({ mode: "json" }).$type<unknown[]>(),
    // The store uninstalled the app after the request: what was recorded
    // later, after a reinstall, is not part of the answer.
    dataUntil: integer({ mode: "timestamp_ms" }),
    // Latest time to erase the held data and the fields above, set by a
    // redaction that arrived before the answer.
    eraseBy: integer({ mode: "timestamp_ms" }),
    // The whole store was redacted: no trace is kept after the answer.
    shopRedacted: integer({ mode: "boolean" }).notNull().default(false),
    completedAt: integer({ mode: "timestamp_ms" }),
    // Set when the data was erased at the deadline without an answer.
    erasedAt: integer({ mode: "timestamp_ms" }),
  },
  (table) => [primaryKey({ columns: [table.shop, table.requestId] })],
);

// Webhook deliveries processed in the last day, to skip redeliveries. Only
// Shopify's ID of the delivery is kept, never the store or the payload.
export const webhookDeliveryTable = sqliteTable("webhook_delivery", {
  webhookId: text().notNull().primaryKey(),
  processedAt: integer({ mode: "timestamp_ms" }).notNull(),
});

export const auditActors = ["user", "operator", "system", "shopify"] as const;
export const auditActions = [
  "view",
  "search",
  "generate",
  "delete",
  "register",
  "unregister",
  "receive",
  "disclose",
  "complete",
  "erase",
] as const;
export const auditDataTypes = [
  "customer",
  "order",
  "run_input",
  "data_request",
  "shop",
] as const;
export const auditResults = [
  "accepted",
  "succeeded",
  "partial",
  "failed",
] as const;

// Who handled protected customer data, when and how it ended. The columns
// leave no place for the data itself, search terms or tokens.
export const auditLogTable = sqliteTable(
  "audit_log",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    at: integer({ mode: "timestamp_ms" }).notNull(),
    // Empty for a store of which nothing else is kept.
    shop: text(),
    actor: text({ enum: auditActors }).notNull(),
    // Shopify's ID of the signed-in user. Empty for the other actors.
    actorId: text(),
    action: text({ enum: auditActions }).notNull(),
    dataType: text({ enum: auditDataTypes }).notNull(),
    result: text({ enum: auditResults }).notNull(),
  },
  (table) => [index("audit_log_at_idx").on(table.at)],
);
