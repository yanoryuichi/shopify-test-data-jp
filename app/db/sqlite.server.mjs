import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { env } from "node:process";
import Database from "better-sqlite3";

export function openSqliteDatabase({ create = false } = {}) {
  const path = resolve(env.SQLITE_DB_PATH || "data/app.sqlite");

  if (create) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  }

  const database = new Database(path, { fileMustExist: !create });
  // Overwrites deleted content, so erased personal data leaves the file.
  database.pragma("secure_delete = ON");
  return database;
}
