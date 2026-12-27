import { data } from "react-router";
import * as v from "valibot";

import { customerRunIdSchema } from "../customer-generation";
import { recordUserAudit } from "../db/audit-log.server";
import { getGenerationJob } from "../db/generation-jobs.server";
import { getCleanupPlan } from "../services/generated-data-cleanup.server";
import { getGenerationRun } from "../services/generation-history.server";
import {
  describeRunJob,
  holdsCustomerData,
  getRunItems,
} from "../services/run-details.server";
import { developmentStoreRead } from "../development-store-access.server";

const querySchema = v.object({
  runId: customerRunIdSchema,
  kind: v.picklist(["customers", "orders", "products"]),
  labels: v.optional(v.picklist(["0", "1"]), "0"),
});

const headers = { "Cache-Control": "private, no-store" };

const failure = (message: string, status: number) =>
  data({ message, details: null }, { status, headers });

/**
 * One run of the history, for its detail dialog. Names are read from Shopify
 * only with labels=1, when the dialog opens or the run settles, so that
 * polling the status sends no lookup. They are never stored.
 */
export const loader = developmentStoreRead(
  failure,
  async ({ request }, { admin, session, sessionToken }) => {
    const query = v.safeParse(
      querySchema,
      Object.fromEntries(new URL(request.url).searchParams),
    );
    const run = query.success
      ? getGenerationRun(session.shop, query.output.runId)
      : undefined;
    if (!query.success || !run || run.kind !== query.output.kind)
      return data(
        {
          message:
            "生成履歴の詳細を表示できませんでした。一覧を確認してください。",
          details: null,
          // Told apart from a failed read, for a run erased by its deletion.
          missing: true,
        },
        { status: 404, headers },
      );

    const { shop } = session;
    const { runId, kind } = run;
    const active = run.status === "pending" || run.status === "running";
    const named = query.output.labels === "1" && !active;
    const items = await getRunItems(named ? admin : null, shop, runId, kind);
    const conditions = describeRunJob(getGenerationJob(shop, runId));
    // Also when polled: the IDs and inputs come from the app's own records.
    if (kind !== "products" && holdsCustomerData(items, conditions))
      recordUserAudit(
        { session, sessionToken },
        "view",
        kind === "orders" ? "order" : "customer",
      );
    const plan = getCleanupPlan(shop, runId, kind);
    return data(
      {
        message: null,
        details: {
          ...run,
          shop,
          conditions,
          items,
          // Recorded targets not yet removed; Shopify may still refuse some.
          deletable: plan
            ? {
                count: plan.rows.length,
                confirmation: plan.confirmation,
                // The targets the confirmation covers, to list them with it.
                positions: plan.rows.map(({ position }) => position),
              }
            : null,
        },
      },
      { headers },
    );
  },
);
