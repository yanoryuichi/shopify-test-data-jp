// Repeats the erasure of a store for a webhook that a restored backup does not
// know about. The procedure is in docs/production.md.
import { recordAudit } from "../app/db/audit-log.server.ts";
import { eraseExpiredData } from "../app/db/retention.server.ts";
import { redactShop, uninstallShop } from "../app/db/shop-data.server.ts";

const [topic, shop = "", triggeredAt = ""] = process.argv.slice(2);

const erasures = {
  "app/uninstalled": { erase: uninstallShop, dataType: "run_input" },
  "shop/redact": { erase: redactShop, dataType: "shop" },
} as const;
const erasure = Object.hasOwn(erasures, topic ?? "")
  ? erasures[topic as keyof typeof erasures]
  : undefined;

// The time decides what is erased, so it has to name its time zone.
const isTime =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(
    triggeredAt,
  );
const at = new Date(isTime ? triggeredAt : Number.NaN);

if (
  erasure &&
  /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop) &&
  at.getTime() <= Date.now()
) {
  erasure.erase(shop, at);
  // An old uninstall may be past its deadline already, and no worker runs
  // while a backup is restored. Before the record, which has to stay.
  eraseExpiredData();
  recordAudit({
    shop,
    actor: "operator",
    action: "erase",
    dataType: erasure.dataType,
  });
  console.log(`Repeated ${topic} of ${at.toISOString()}.`);
} else {
  console.error(
    "Usage: npm run replay-erasure -- app/uninstalled | shop/redact <shop> <X-Shopify-Triggered-At>",
  );
  process.exitCode = 1;
}
