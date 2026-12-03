import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { openSqliteDatabase } from "../app/db/sqlite.server.mjs";

const migrationsFolder = fileURLToPath(new URL("../drizzle/", import.meta.url));
const sqlite = openSqliteDatabase({ create: true });

try {
  migrate(drizzle(sqlite), { migrationsFolder });
} finally {
  sqlite.close();
}
