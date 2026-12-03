import {
  blob,
  index,
  integer,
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
