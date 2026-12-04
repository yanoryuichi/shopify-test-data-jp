import { drizzle } from "drizzle-orm/better-sqlite3";
import { openSqliteDatabase } from "./db/sqlite.server.mjs";

declare global {
  // eslint-disable-next-line no-var
  var sqliteConnection: ReturnType<typeof openSqliteDatabase> | undefined;
}

const sqlite =
  globalThis.sqliteConnection ??
  openSqliteDatabase({ create: process.env.NODE_ENV !== "production" });

if (process.env.NODE_ENV !== "production") {
  globalThis.sqliteConnection = sqlite;
}

export default drizzle(sqlite);
