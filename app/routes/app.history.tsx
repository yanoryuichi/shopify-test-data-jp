import { useEffect, useRef, useState } from "react";
import {
  data,
  Link,
  useActionData,
  useLoaderData,
  useNavigation,
  useRevalidator,
  useSearchParams,
  useSubmit,
  type LoaderFunctionArgs,
} from "react-router";
import * as v from "valibot";

import { RunTargets } from "../components/run-targets";
import { customerRunIdSchema } from "../customer-generation";
import { formatJstLabel } from "../order-processed-at";
import {
  cleanSelectedGeneratedData,
  getCleanupPlan,
} from "../services/generated-data-cleanup.server";
import { getRunTargets } from "../services/generated-targets.server";
import {
  getGenerationHistoryPage,
  historyPageSize,
} from "../services/generation-history.server";
import { authenticate } from "../shopify.server";
import { developmentStoreAction } from "../store-write-action.server";

export { headers } from "../app-page.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, session } = await authenticate.admin(request);
  const requestedPage = new URL(request.url).searchParams.get("page");
  const { runs, page, pageCount } = getGenerationHistoryPage(
    session.shop,
    requestedPage ? Number(requestedPage) : 1,
  );
  // Only the runs on this page are looked up and polled. Avoid repeated
  // lookups while the page is polling an active job.
  const targets = await getRunTargets(admin, session.shop, runs, {
    readLabels: !runs.some(
      ({ status }) => status === "pending" || status === "running",
    ),
  });
  return data(
    {
      shop: session.shop,
      runs: runs.map((run, index) => {
        const plan = getCleanupPlan(session.shop, run.runId, run.kind);
        return {
          ...run,
          targets: targets[index],
          // Recorded targets not yet removed; Shopify may still refuse some.
          deletable: plan
            ? { count: plan.rows.length, confirmation: plan.confirmation }
            : null,
        };
      }),
      page,
      pageCount,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

const targetSchema = v.pipe(
  v.string(),
  v.transform((value) => value.split(":")),
  v.tuple([
    v.picklist(["customers", "orders", "products"]),
    customerRunIdSchema,
    v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
  ]),
  v.transform(([kind, runId, confirmation]) => ({
    kind,
    runId,
    confirmation,
  })),
);
const targetsSchema = v.pipe(
  v.array(targetSchema),
  v.minLength(1),
  v.maxLength(historyPageSize),
);

type ActionResult = { message: string } | { recorded: number };
type CleanupSnapshot = {
  kind: keyof typeof kindLabels;
  runId: string;
  count: number;
  confirmation: string;
}[];

export const action = developmentStoreAction(
  async ({ request }, { admin, session }) => {
    const form = await request.formData().catch(() => null);
    const targets = v.safeParse(targetsSchema, form?.getAll("target") ?? []);
    if (!targets.success) {
      return Response.json(
        { message: "削除対象を確認できませんでした。" },
        { status: 400 },
      );
    }
    const result = await cleanSelectedGeneratedData(
      admin,
      session.shop,
      targets.output,
    );
    if (result !== "recorded") {
      const message =
        result === "busy"
          ? "このストアで生成または削除を処理中です。完了後に再度お試しください。"
          : "削除対象が変わったか、確認できなくなりました。一覧を確認して選び直してください。";
      return Response.json({ message }, { status: 409 });
    }
    return Response.json({ recorded: Date.now() });
  },
);

const kindLabels = { customers: "顧客", orders: "注文", products: "商品" };
const kindOrder = ["orders", "customers", "products"] as const;

const statuses = {
  pending: "実行待ち",
  running: "処理中",
  completed: "完了",
  partial_failed: "一部失敗",
  failed: "失敗",
};

const errors = {
  store_access: "開発ストアであることを確認できませんでした。",
  customer_access: "顧客データへのアクセスを確認できませんでした。",
  session: "Shopifyの認証を確認できませんでした。",
  processing: "処理を続行できませんでした。",
  throttled: "Shopify APIの利用制限に達しました。",
  order_access: "注文生成に必要なアクセス権限を確認できませんでした。",
  missing_customer: "利用できる生成済み顧客がいません。",
  selected_customer: "指定したテスト顧客を利用できませんでした。",
  customer_address: "テスト顧客に住所が登録されていませんでした。",
  address_restore: "テスト顧客の既定の住所を元に戻せませんでした。",
  missing_variant: "利用できる商品バリエーションがありません。",
  uninstalled: "アプリのアンインストールにより停止しました。",
  email_erased: "受信先メールアドレスを消去したため、再開できません。",
  product_access: "商品生成に必要なアクセス権限を確認できませんでした。",
  product_currency:
    "ストアの通貨が入力時から変わったため、作成しませんでした。",
};

const dateFormat = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "short",
  timeStyle: "medium",
  timeZone: "Asia/Tokyo",
});

export default function History() {
  const { shop, runs, page, pageCount } = useLoaderData<typeof loader>();
  const actionData = useActionData<ActionResult>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { state: navigationState } = useNavigation();
  const { state: revalidationState, revalidate } = useRevalidator();
  const submit = useSubmit();
  const modal = useRef<HTMLElementTagNameMap["s-modal"]>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const active = runs.some(
    ({ status }) => status === "pending" || status === "running",
  );
  const busy = navigationState !== "idle";
  // Rows that stopped being deletable, e.g. after a reload, drop out.
  const selectedRuns = runs.filter(
    (run) => selected.has(run.runId) && run.deletable,
  );
  // What the dialog shows and submits is fixed when it opens, so a reload
  // while it is open cannot change the confirmed targets. If they changed,
  // the server rejects the stale confirmation.
  const [confirming, setConfirming] = useState<CleanupSnapshot | null>(null);
  const counts = kindOrder
    .map((kind) => ({
      kind,
      count: (confirming ?? [])
        .filter((target) => target.kind === kind)
        .reduce((sum, target) => sum + target.count, 0),
    }))
    .filter(({ count }) => count > 0);
  const confirmingKinds = new Set(confirming?.map(({ kind }) => kind));
  const message =
    actionData && "message" in actionData ? actionData.message : undefined;
  const recorded =
    actionData && "recorded" in actionData ? actionData.recorded : undefined;

  // Selection is limited to the page shown.
  useEffect(() => {
    setSelected(new Set());
    setConfirming(null);
    modal.current?.hideOverlay?.();
  }, [page]);

  // The dialog stays open on errors and closes once the deletion is recorded.
  useEffect(() => {
    if (!recorded) return;
    setSelected(new Set());
    setConfirming(null);
    modal.current?.hideOverlay?.();
  }, [recorded]);

  const toggle = (runId: string, checked: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(runId);
      else next.delete(runId);
      return next;
    });

  const confirmSelected = () =>
    setConfirming(
      selectedRuns.flatMap(({ kind, runId, deletable }) =>
        deletable ? [{ kind, runId, ...deletable }] : [],
      ),
    );

  const deleteConfirmed = () => {
    if (!confirming?.length) return;
    const form = new FormData();
    for (const { kind, runId, confirmation } of confirming)
      form.append("target", `${kind}:${runId}:${confirmation}`);
    void submit(form, { method: "post" });
  };

  useEffect(() => {
    if (!active || revalidationState !== "idle" || navigationState !== "idle")
      return;
    const timer = window.setTimeout(() => void revalidate(), 1500);
    return () => window.clearTimeout(timer);
  }, [active, navigationState, revalidationState, revalidate]);

  const goToPage = (target: number) => {
    if (navigationState !== "idle") return;
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.set("page", String(target));
      return next;
    });
  };

  return (
    <s-page heading="生成履歴">
      {runs.length === 0 ? (
        <s-section heading="生成履歴はまだありません">
          <s-paragraph>
            顧客・商品・注文の生成を実行すると、結果がここに表示されます。
          </s-paragraph>
        </s-section>
      ) : (
        <s-section accessibilityLabel="生成履歴一覧" padding="none">
          <s-box padding="base">
            <s-stack gap="base">
              {message && <s-banner tone="critical">{message}</s-banner>}
              {recorded && !message && (
                <s-banner tone="success">
                  選択した生成データの削除を実行しました。結果は各行の「削除」欄で確認できます。
                </s-banner>
              )}
              <s-stack direction="inline" gap="base" alignItems="center">
                <s-button
                  tone="critical"
                  commandFor="confirm-bulk-cleanup"
                  command="--show"
                  disabled={busy || active || selectedRuns.length === 0}
                  onClick={confirmSelected}
                >
                  選択した生成データを削除
                </s-button>
                <s-text color="subdued">
                  {selectedRuns.length > 0
                    ? `${selectedRuns.length}件の生成実行を選択中`
                    : "削除する生成実行を選択してください（表示中のページのみ）"}
                </s-text>
              </s-stack>
            </s-stack>
          </s-box>
          <s-table
            paginate={pageCount > 1}
            loading={navigationState === "loading"}
            hasPreviousPage={page > 1}
            hasNextPage={page < pageCount}
            onPreviousPage={() => goToPage(page - 1)}
            onNextPage={() => goToPage(page + 1)}
          >
            <s-table-header-row>
              <s-table-header>選択</s-table-header>
              <s-table-header listSlot="primary">生成対象</s-table-header>
              <s-table-header listSlot="labeled">
                最新の実行受付（日本時間）
              </s-table-header>
              <s-table-header listSlot="labeled">生成条件</s-table-header>
              <s-table-header listSlot="labeled">
                注文番号・顧客・商品
              </s-table-header>
              <s-table-header listSlot="secondary">状態</s-table-header>
              <s-table-header listSlot="labeled">進捗・結果</s-table-header>
              <s-table-header listSlot="labeled">エラー概要</s-table-header>
              <s-table-header listSlot="labeled">削除</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {runs.map((run) => {
                const isCustomer = run.kind === "customers";
                const isProduct = run.kind === "products";
                const inProgress =
                  run.status === "pending" || run.status === "running";
                const cleanupParams = new URLSearchParams(searchParams);
                cleanupParams.set("runId", run.runId);
                cleanupParams.set("kind", run.kind);
                const rowErrors = [
                  run.failed > 0 && "作成に失敗した項目があります。",
                  !inProgress &&
                    run.addressFailed > 0 &&
                    "住所が未登録の顧客があります。",
                  !inProgress &&
                    run.unknown > 0 &&
                    "結果を確認できない項目があります。",
                  !inProgress &&
                    run.imageIssues > 0 &&
                    "商品画像の処理を確認できませんでした。",
                ].filter(Boolean);
                return (
                  <s-table-row key={run.runId}>
                    <s-table-cell>
                      <s-checkbox
                        label={`${kindLabels[run.kind]}の生成実行（${dateFormat.format(new Date(run.at))}）を選択`}
                        labelAccessibilityVisibility="exclusive"
                        checked={!!run.deletable && selected.has(run.runId)}
                        disabled={busy || inProgress || !run.deletable}
                        onChange={(event) =>
                          toggle(run.runId, event.currentTarget.checked)
                        }
                      />
                    </s-table-cell>
                    <s-table-cell>{kindLabels[run.kind]}</s-table-cell>
                    <s-table-cell>
                      <time dateTime={run.at}>
                        {dateFormat.format(new Date(run.at))}
                      </time>
                    </s-table-cell>
                    <s-table-cell>
                      指定 {run.total}件
                      <br />
                      {isCustomer
                        ? "日本語の氏名・テスト住所"
                        : isProduct
                          ? "テスト商品・商品名の文字画像"
                          : run.duplicated
                            ? "テスト注文・注文番号から複製"
                            : "テスト注文・商品1点／注文"}
                      {run.kind === "orders" && run.processedAt && (
                        <>
                          <br />
                          注文日時 {formatJstLabel(new Date(run.processedAt))}
                        </>
                      )}
                    </s-table-cell>
                    <s-table-cell>
                      {run.targets.length > 0 ? (
                        <RunTargets targets={run.targets} />
                      ) : (
                        "—"
                      )}
                    </s-table-cell>
                    <s-table-cell>{statuses[run.status]}</s-table-cell>
                    <s-table-cell>
                      {isCustomer ? "住所まで登録済み" : "作成済み"}{" "}
                      {run.completed}件
                      <br />
                      作成失敗 {run.failed}件・未処理 {run.pending}件
                      {run.imageIssues > 0 && (
                        <>
                          <br />
                          画像の処理を確認できず {run.imageIssues}件
                        </>
                      )}
                      {run.addressFailed > 0 && (
                        <>
                          <br />
                          顧客のみ作成済み {run.addressFailed}件
                        </>
                      )}
                      {run.unknown > 0 && (
                        <>
                          <br />
                          {inProgress ? "処理中・結果不明" : "結果不明"}{" "}
                          {run.unknown}件
                        </>
                      )}
                    </s-table-cell>
                    <s-table-cell>
                      {run.error
                        ? (errors[run.error] ?? errors.processing)
                        : rowErrors.join("") || "—"}
                    </s-table-cell>
                    <s-table-cell>
                      {!inProgress && run.cleanup.total > 0 ? (
                        <s-stack gap="small">
                          {run.cleanup.removed > 0 && (
                            <s-text>削除済み {run.cleanup.removed}件</s-text>
                          )}
                          {run.cleanup.unresolved > 0 && (
                            <s-text>
                              削除できなかった・未確認 {run.cleanup.unresolved}
                              件
                            </s-text>
                          )}
                          <Link
                            to={{
                              pathname: "/app/history/cleanup",
                              search: cleanupParams.toString(),
                            }}
                          >
                            {run.cleanup.total > run.cleanup.removed
                              ? "削除内容を確認"
                              : "削除結果を確認"}
                          </Link>
                        </s-stack>
                      ) : (
                        "—"
                      )}
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
          <s-modal
            ref={modal}
            id="confirm-bulk-cleanup"
            heading="選択した生成データの削除を確認"
          >
            <s-stack gap="base">
              {message && <s-banner tone="critical">{message}</s-banner>}
              <s-paragraph>対象ストア {shop}</s-paragraph>
              <s-paragraph>
                選択した生成実行 {confirming?.length ?? 0}件
              </s-paragraph>
              <s-unordered-list>
                {counts.map(({ kind, count }) => (
                  <s-list-item key={kind}>
                    {kindLabels[kind]} {count}件
                  </s-list-item>
                ))}
              </s-unordered-list>
              <s-paragraph>
                件数はアプリが生成を記録し、まだ削除していない対象です。注文→顧客→商品の順に削除します。Shopifyの削除条件などにより、削除できない対象があります。削除後は元に戻せません。
              </s-paragraph>
              {confirmingKinds.has("orders") && (
                <s-paragraph>
                  注文はテスト注文の場合だけ削除します。
                </s-paragraph>
              )}
              {confirmingKinds.has("customers") && (
                <s-paragraph>
                  注文が残っている顧客は削除できません。関連する注文の生成実行も選ぶと、注文を先に削除します。
                </s-paragraph>
              )}
              {confirmingKinds.has("products") && (
                <s-paragraph>
                  商品と、商品のために生成した画像を削除します。この商品を使ったテスト注文は削除・変更しません。
                </s-paragraph>
              )}
            </s-stack>
            <s-button
              slot="primary-action"
              variant="primary"
              tone="critical"
              loading={busy}
              disabled={busy || active || !confirming?.length}
              onClick={deleteConfirmed}
            >
              削除を実行
            </s-button>
            <s-button
              slot="secondary-actions"
              commandFor="confirm-bulk-cleanup"
              command="--hide"
            >
              閉じる
            </s-button>
          </s-modal>
          {pageCount > 1 && (
            <s-box padding="base">
              <s-text color="subdued">
                {page} / {pageCount} ページ
              </s-text>
            </s-box>
          )}
        </s-section>
      )}
    </s-page>
  );
}
