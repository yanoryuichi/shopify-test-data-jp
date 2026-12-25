// Erases everything whose retention period is over. Run by the server at its
// start and every hour, and by the operator's commands. The periods are
// listed in docs/protected-customer-data.md.
import { eraseExpiredAuditLog } from "./audit-log.server.ts";
import { eraseExpiredDataRequests } from "./data-requests.server.ts";
import { eraseExpiredInputs } from "./generation-jobs.server.ts";
import { eraseUninstalledShops } from "./shop-data.server.ts";
import { eraseExpiredDeliveries } from "./webhook-deliveries.server.ts";

export function eraseExpiredData(now = new Date()) {
  // Before the requests: it gives those of the store their deadline.
  eraseUninstalledShops(now);
  eraseExpiredDataRequests(now);
  eraseExpiredInputs(now);
  eraseExpiredDeliveries(now);
  eraseExpiredAuditLog(now);
}
