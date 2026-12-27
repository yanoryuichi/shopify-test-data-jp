import {
  Form,
  Link,
  data,
  redirect,
  useLoaderData,
  useNavigation,
} from "react-router";
import * as v from "valibot";

import { customerRunIdSchema } from "../customer-generation";
import { recordUserAudit } from "../db/audit-log.server";
import { getCleanupRows } from "../db/generated-data-cleanup.server";
import { getGenerationJob } from "../db/generation-jobs.server";
import {
  cleanGeneratedDataAs,
  getCleanupPlan,
} from "../services/generated-data-cleanup.server";
import { getRunTargets } from "../services/generated-targets.server";
import {
  developmentStoreAction,
  developmentStoreLoader,
} from "../development-store-access.server";
import { AppPage } from "../components/app-page";
import { Card } from "../components/run-view";
import { pageIcon } from "../app-pages";
import { blockedCustomerHint } from "../run-status";
import { useStoreActionData } from "../use-store-response";

export { headers } from "../app-page.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

const targetSchema = v.object({
  runId: customerRunIdSchema,
  kind: v.picklist(["customers", "orders", "products"]),
});
const confirmationSchema = v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/));

export const loader = developmentStoreLoader(
  async ({ request }, { admin, session, sessionToken }) => {
    const url = new URL(request.url);
    const target = v.safeParse(
      targetSchema,
      Object.fromEntries(url.searchParams),
    );
    const backParams = new URLSearchParams(url.searchParams);
    backParams.delete("kind");
    backParams.delete("runId");
    const headers = { "Cache-Control": "private, no-store" };
    const back = { pathname: "/app/history", search: backParams.toString() };
    if (!target.success)
      return data({ back, details: null }, { status: 404, headers });

    const { kind, runId } = target.output;
    const { shop } = session;
    const job = getGenerationJob(shop, runId);
    if ((job && job.kind !== kind) || (!job && kind !== "customers")) {
      return data({ back, details: null }, { status: 404, headers });
    }
    const rows = getCleanupRows(shop, runId, kind);
    if (!rows.length)
      return data({ back, details: null }, { status: 404, headers });
    const plan = getCleanupPlan(shop, runId, kind);
    const readLabels = job?.status !== "pending" && job?.status !== "running";
    const [targets] = await getRunTargets(admin, shop, [{ runId, kind }], {
      readLabels,
    });
    // The targets are listed by ID even without names.
    if (kind !== "products")
      recordUserAudit(
        { session, sessionToken },
        "view",
        kind === "orders" ? "order" : "customer",
      );
    return data(
      {
        back,
        details: {
          shop,
          kind,
          runId,
          rows: targets,
          confirmation: plan?.confirmation,
          count: plan?.rows.length ?? 0,
        },
      },
      { headers },
    );
  },
);

export const action = developmentStoreAction(
  async ({ request }, { admin, session, sessionToken }) => {
    const form = await request.formData().catch(() => null);
    const target = v.safeParse(targetSchema, {
      runId: form?.get("runId"),
      kind: form?.get("kind"),
    });
    const confirmation = v.safeParse(
      confirmationSchema,
      form?.get("confirmation"),
    );
    if (!target.success || !confirmation.success) {
      return Response.json(
        { message: "削除対象を確認できませんでした。" },
        { status: 400 },
      );
    }
    const { kind, runId } = target.output;
    const result = await cleanGeneratedDataAs(
      { session, sessionToken },
      admin,
      [{ runId, kind, confirmation: confirmation.output }],
    );
    if (result !== "recorded") {
      const message =
        result === "busy"
          ? "このストアで生成または削除を処理中です。完了後に再度お試しください。"
          : "削除対象が変わったか、確認できなくなりました。生成履歴から開き直してください。";
      return Response.json({ message }, { status: 409 });
    }
    const url = new URL(request.url);
    url.searchParams.set("runId", runId);
    url.searchParams.set("kind", kind);
    return redirect(url.pathname + url.search, 303);
  },
);

const kindLabels = {
  customers: "テスト顧客",
  orders: "テスト注文",
  products: "テスト商品",
};

const deletionMessages = {
  absent: "Shopifyで削除済み",
  deleted: "削除済み",
  blocked: "削除条件を満たしていません",
  rejected: "Shopifyが削除を拒否しました",
  unknown: "削除可否または結果を確認できませんでした",
};

export default function Cleanup() {
  const { back, details } = useLoaderData<typeof loader>();
  const message = useStoreActionData<{ message: string }>()?.message;
  const busy = useNavigation().state !== "idle";
  return (
    <AppPage title="生成データの削除" icon={pageIcon("/app/history")}>
      <Card heading="削除対象と結果">
        <s-stack gap="base">
          <Link to={back}>生成履歴に戻る</Link>
          {message && <s-banner tone="critical">{message}</s-banner>}
          {details ? (
            <>
              <s-paragraph>対象ストア {details.shop}</s-paragraph>
              <s-paragraph>対象 {kindLabels[details.kind]}</s-paragraph>
              <s-unordered-list>
                {details.rows.map(({ label, position, deletionStatus }) => (
                  <s-list-item key={position}>
                    {position}件目 {label}{" "}
                    {deletionStatus
                      ? deletionMessages[deletionStatus]
                      : "未処理"}
                  </s-list-item>
                ))}
              </s-unordered-list>
              {details.kind === "customers" &&
                details.rows.some(
                  ({ deletionStatus }) => deletionStatus === "blocked",
                ) && <s-paragraph>{blockedCustomerHint}</s-paragraph>}
              {details.confirmation && (
                <Form method="post">
                  <input type="hidden" name="runId" value={details.runId} />
                  <input type="hidden" name="kind" value={details.kind} />
                  <input
                    type="hidden"
                    name="confirmation"
                    value={details.confirmation}
                  />
                  <s-stack gap="base">
                    <s-paragraph>
                      対象 {details.count}
                      件の削除を実行します。削除後は元に戻せません。
                    </s-paragraph>
                    {details.kind === "customers" && (
                      <s-paragraph>
                        テスト注文が残っている顧客は削除できません。関連するテスト注文は先に生成履歴から削除してください。
                      </s-paragraph>
                    )}
                    {details.kind === "products" && (
                      <s-paragraph>
                        商品と、商品のために生成した画像を削除します。この商品を使ったテスト注文は削除・変更しません。
                      </s-paragraph>
                    )}
                    <s-button
                      variant="primary"
                      tone="critical"
                      type="submit"
                      disabled={busy}
                      loading={busy}
                    >
                      {details.count}件の削除を実行
                    </s-button>
                  </s-stack>
                </Form>
              )}
            </>
          ) : (
            <s-paragraph>
              現在のストアで対象の生成履歴を確認できませんでした。削除した顧客と関連する注文の記録は、消去されている場合があります。
            </s-paragraph>
          )}
        </s-stack>
      </Card>
    </AppPage>
  );
}
