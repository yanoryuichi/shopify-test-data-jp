import {
  blob,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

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
