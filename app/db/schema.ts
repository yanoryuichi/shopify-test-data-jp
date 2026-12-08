import {
  blob,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

export type OrderLineItem = { variantId: string; quantity: number };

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
    kind: text({ enum: ["customers", "orders"] }).notNull(),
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
        "missing_variant",
        "uninstalled",
        "email_erased",
      ],
    }),
    queuedAt: integer({ mode: "timestamp_ms" }).notNull(),
    // User-specified address for aliases. Cleared once no retry can need it.
    baseEmail: text(),
    // Set when the uninstall webhook erased the address before it was done.
    baseEmailErased: integer({ mode: "boolean" }).notNull().default(false),
    // Customer chosen for an order run. Empty when the worker picks one.
    customerId: text(),
    // Variants and quantities copied from a source order. Empty for the
    // default single-variant orders. The source order itself is not stored.
    lineItems: text({ mode: "json" }).$type<OrderLineItem[]>(),
    // Processed date given to every order of the run. Empty for the current
    // time at creation.
    processedAt: integer({ mode: "timestamp_ms" }),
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
