// Shows the access log of protected customer data. The weekly check is
// described in docs/protected-customer-data.md.
import { auditRetentionMs, getAuditLog } from "../app/db/audit-log.server.ts";
import { eraseExpiredData } from "../app/db/retention.server.ts";

const dayMs = 24 * 60 * 60_000;
const [days = "7", shop] = process.argv.slice(2);

if (/^[1-9]\d?$/.test(days) && Number(days) * dayMs <= auditRetentionMs) {
  eraseExpiredData();
  console.table(
    getAuditLog(new Date(Date.now() - Number(days) * dayMs), shop).map(
      ({ at, shop, actor, actorId, action, dataType, result }) => ({
        at: at.toISOString(),
        shop: shop ?? "(erased)",
        actor: actorId ? `${actor}:${actorId}` : actor,
        action,
        dataType,
        result,
      }),
    ),
  );
} else {
  console.error("Usage: npm run audit-log -- [days, 1 to 90] [shop]");
  process.exitCode = 1;
}
