import { useEffect, useRef, useState } from "react";
import {
  data,
  useLoaderData,
  useNavigation,
  useRevalidator,
  useSearchParams,
  useSubmit,
} from "react-router";
import * as v from "valibot";

import { RunConditionRows } from "../components/run-conditions";
import {
  ConditionRow,
  FormRows,
  RunItemsTable,
  Card,
  StatusBadge,
  itemName,
} from "../components/run-view";
import { customerRunIdSchema } from "../customer-generation";
import {
  blockedCustomerHint,
  cleanupState,
  formatRunTime,
  isActiveStatus,
  jobErrorSummaries,
  kindIcons,
  pinConfirmation,
  runCounts,
  kindLabels,
  runState,
} from "../run-status";
import {
  cleanGeneratedDataAs,
  getCleanupPlan,
} from "../services/generated-data-cleanup.server";
import {
  getGenerationHistoryPage,
  historyPageSize,
} from "../services/generation-history.server";
import type { loader as detailsLoader } from "./app.history_.details";
import {
  developmentStoreAction,
  developmentStoreLoader,
} from "../development-store-access.server";
import { AppPage } from "../components/app-page";
import { pageIcon } from "../app-pages";
import { useStoreActionData, useStoreFetcher } from "../use-store-response";

export { headers } from "../app-page.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

export const loader = developmentStoreLoader(
  async ({ request }, { session }) => {
    const requestedPage = new URL(request.url).searchParams.get("page");
    const { runs, page, pageCount } = getGenerationHistoryPage(
      session.shop,
      requestedPage ? Number(requestedPage) : 1,
    );
    // The list shows what the app recorded. Names are read from Shopify only
    // in the detail dialog, so that polling an active job sends no lookup.
    return data(
      {
        shop: session.shop,
        runs: runs.map((run) => {
          const plan = getCleanupPlan(session.shop, run.runId, run.kind);
          return {
            ...run,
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
  },
);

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
  async ({ request }, { admin, session, sessionToken }) => {
    const form = await request.formData().catch(() => null);
    const targets = v.safeParse(targetsSchema, form?.getAll("target") ?? []);
    if (!targets.success) {
      return Response.json(
        { message: "削除対象を確認できませんでした。" },
        { status: 400 },
      );
    }
    const result = await cleanGeneratedDataAs(
      { session, sessionToken },
      admin,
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

const recordedMessage =
  "選択した生成データの削除を実行しました。結果は、一覧に残っている実行の「削除状態」と詳細で確認できます。削除した顧客と関連する注文の実行は、記録の消去に伴い表示されなくなる場合があります。";

const kindOrder = ["orders", "customers", "products"] as const;

type Run = ReturnType<typeof useLoaderData<typeof loader>>["runs"][number];
type DetailTarget = Pick<Run, "runId" | "kind">;

function runConditionsLabel(run: Run) {
  if (run.kind === "orders")
    return [run.duplicated ? "複製" : "新規", run.processedAt && "日時指定"]
      .filter(Boolean)
      .join("・");
  return "";
}

function CleanupNotes({
  kinds,
  single = false,
}: {
  kinds: ReadonlySet<string>;
  /** One run: its related orders cannot be chosen together. */
  single?: boolean;
}) {
  return (
    <>
      <s-paragraph>
        件数はアプリが生成を記録し、まだ削除していない対象です。注文→顧客→商品の順に削除します。Shopifyの削除条件などにより、削除できない対象があります。削除後は元に戻せません。
      </s-paragraph>
      {kinds.has("orders") && (
        <s-paragraph>注文はテスト注文の場合だけ削除します。</s-paragraph>
      )}
      {kinds.has("customers") && (
        <s-paragraph>
          {single
            ? "注文が残っている顧客は削除できません。関連するテスト注文は先に生成履歴から削除してください。"
            : "注文が残っている顧客は削除できません。関連する注文の生成実行も選ぶと、注文を先に削除します。"}
          顧客を削除すると、Shopifyからの消去要求により、その顧客と関連する注文の記録もアプリから消去されます。すべての記録が消去された実行は、生成履歴に表示されなくなります。
        </s-paragraph>
      )}
      {kinds.has("products") && (
        <s-paragraph>
          商品と、商品のために生成した画像を削除します。この商品を使ったテスト注文は削除・変更しません。
        </s-paragraph>
      )}
    </>
  );
}

const detailsUrl = ({ runId, kind }: DetailTarget, labels: boolean) =>
  `/app/history/details?${new URLSearchParams({ runId, kind, labels: labels ? "1" : "0" })}`;

/**
 * The detail of one run, opened from the list without leaving it. Deleting
 * the run's data is confirmed in the same dialog.
 */
function DetailDialog({
  target,
  onClosed,
}: {
  target: DetailTarget | null;
  onClosed: () => void;
}) {
  const detail = useStoreFetcher<typeof detailsLoader>();
  const cleanup = useStoreFetcher<ActionResult>();
  const modal = useRef<HTMLElementTagNameMap["s-modal"]>(null);
  const [labels, setLabels] = useState<
    ReadonlyMap<string, { label: string; email: string | null }>
  >(new Map());
  // What the confirmation shows and submits is fixed when it opens.
  const [confirming, setConfirming] = useState<ReturnType<
    typeof pinConfirmation<(typeof items)[number]>
  > | null>(null);
  const [outcome, setOutcome] = useState<ActionResult | null>(null);
  const handled = useRef<ActionResult | undefined>(undefined);
  const loaded = detail.data?.details;
  const details =
    loaded && target && loaded.runId === target.runId ? loaded : null;
  const active = isActiveStatus(details?.status);
  const deleting = cleanup.state !== "idle";
  const load = detail.load;

  // The guidance page for a refused store must not leave the dialog open.
  useEffect(() => {
    const current = modal.current;
    return () => current?.hideOverlay?.();
  }, []);

  // Names are read once when the dialog opens.
  useEffect(() => {
    setConfirming(null);
    setOutcome(null);
    setLabels(new Map());
    if (target) void load(detailsUrl(target, true));
  }, [target, load]);

  // Names read are kept for the status polls, which read none.
  useEffect(() => {
    if (!details) return;
    const read = details.items.flatMap(({ id, label, email }) =>
      id && label ? [[id, { label, email }] as const] : [],
    );
    if (read.length) setLabels((current) => new Map([...current, ...read]));
  }, [details]);

  // An active run is polled for its status only. Once it settles, the
  // names are read with the final status.
  const wasActive = useRef(false);
  useEffect(() => {
    if (!target || !details || detail.state !== "idle") return;
    if (active) {
      wasActive.current = true;
      const timer = window.setTimeout(
        () => void load(detailsUrl(target, false)),
        1500,
      );
      return () => window.clearTimeout(timer);
    }
    if (wasActive.current) {
      wasActive.current = false;
      void load(detailsUrl(target, true));
    }
  }, [active, details, detail.state, load, target]);

  useEffect(() => {
    if (cleanup.state !== "idle" || !cleanup.data) return;
    if (handled.current === cleanup.data) return;
    handled.current = cleanup.data;
    setOutcome(cleanup.data);
    if ("recorded" in cleanup.data) {
      setConfirming(null);
      if (target) void load(detailsUrl(target, true));
    }
  }, [cleanup.state, cleanup.data, load, target]);

  const items =
    details?.items.map((item) => ({
      ...item,
      ...(!item.label && item.id && labels.get(item.id)),
    })) ?? [];
  const state = details
    ? runState({
        status: details.status,
        error: details.error,
        unknown: details.unknown,
      })
    : null;
  const removed = details?.cleanup.removed ?? 0;
  const unresolved = details?.cleanup.unresolved ?? 0;
  const message = outcome && "message" in outcome ? outcome.message : undefined;
  // Shopify's redaction request erases the records of deleted customers.
  const erased =
    !!outcome &&
    "recorded" in outcome &&
    !!detail.data &&
    "missing" in detail.data;

  return (
    <s-modal
      ref={modal}
      id="history-detail"
      size="large"
      heading={confirming ? "生成データの削除確認" : "生成履歴の詳細"}
      onHide={onClosed}
    >
      {!target ? null : !details ? (
        detail.state !== "idle" || !detail.data ? (
          <s-stack direction="inline" gap="small-200" alignItems="center">
            <s-spinner accessibilityLabel="読み込み中" />
            <s-text>詳細を読み込んでいます。</s-text>
          </s-stack>
        ) : (
          <s-banner tone={erased ? "success" : "critical"}>
            {erased
              ? "削除を実行しました。顧客データの消去に伴い、この実行の記録も消去されたため、生成履歴には表示されなくなります。"
              : detail.data.message}
          </s-banner>
        )
      ) : confirming ? (
        <s-stack gap="base">
          {message && <s-banner tone="critical">{message}</s-banner>}
          <FormRows>
            <ConditionRow label="対象ストア">{details.shop}</ConditionRow>
            <ConditionRow label="対象実行">
              {`${kindLabels[details.kind]}生成 ${formatRunTime(details.at)}`}
            </ConditionRow>
            <ConditionRow label="削除対象">
              {`${kindLabels[details.kind]} ${confirming.count}件`}
            </ConditionRow>
            <ConditionRow label="対象一覧">
              <s-unordered-list>
                {confirming.targets.map((item) => (
                  <s-list-item key={item.position}>
                    {itemName(item)}
                    {item.email && `（${item.email}）`}
                  </s-list-item>
                ))}
              </s-unordered-list>
            </ConditionRow>
          </FormRows>
          <CleanupNotes kinds={new Set([details.kind])} single />
        </s-stack>
      ) : (
        <div aria-live="polite">
          <s-stack gap="base">
            <s-stack direction="inline" gap="base" alignItems="center">
              <s-icon type={kindIcons[details.kind]} />
              <s-heading>
                {kindLabels[details.kind]}生成 {formatRunTime(details.at)}
              </s-heading>
              {state && <StatusBadge label={state.label} tone={state.tone} />}
            </s-stack>
            {outcome && "recorded" in outcome && (
              <s-banner tone="success">
                削除を実行しました。対象ごとの結果は下の「削除状態」で確認できます。
              </s-banner>
            )}
            {/* Key counts in large type, not a heading of the outline. */}
            <s-heading accessibilityRole="presentation" fontSize="large-200">
              <s-stack direction="inline" gap="large-200">
                {runCounts({
                  kind: details.kind,
                  statuses: details.items.map(({ status }) => status),
                  active,
                  total: details.total,
                  completed: details.completed,
                }).map(({ label, value }) => (
                  <span key={label}>
                    {label} {value.toLocaleString("ja-JP")}件
                  </span>
                ))}
              </s-stack>
            </s-heading>
            {details.error && (
              <s-banner tone="critical">
                {jobErrorSummaries[details.error] ??
                  jobErrorSummaries.processing}
              </s-banner>
            )}
            <s-heading fontSize="large-100">生成条件</s-heading>
            <RunConditionRows
              conditions={details.conditions}
              total={details.total}
              shop={details.shop}
            />
            <s-heading fontSize="large-100">生成結果</s-heading>
            <RunItemsTable
              kind={details.kind}
              items={items}
              active={active}
              showDeletion
            />
            {(removed > 0 || unresolved > 0) && (
              <s-paragraph>
                削除結果: 削除済み {removed}件
                {unresolved > 0 &&
                  `・削除できなかった・未確認 ${unresolved}件（理由は各行の「削除状態」を参照）`}
              </s-paragraph>
            )}
            {details.kind === "customers" &&
              items.some(
                ({ deletionStatus }) => deletionStatus === "blocked",
              ) && <s-paragraph>{blockedCustomerHint}</s-paragraph>}
          </s-stack>
        </div>
      )}
      {confirming ? (
        <>
          <s-button
            slot="primary-action"
            variant="primary"
            tone="critical"
            loading={deleting}
            disabled={deleting}
            onClick={() => {
              if (!details) return;
              setOutcome(null);
              const form = new FormData();
              form.append(
                "target",
                `${details.kind}:${details.runId}:${confirming.confirmation}`,
              );
              void cleanup.submit(form, {
                method: "post",
                action: "/app/history",
              });
            }}
          >
            削除を実行
          </s-button>
          <s-button
            slot="secondary-actions"
            disabled={deleting}
            onClick={() => {
              setOutcome(null);
              setConfirming(null);
            }}
          >
            戻る
          </s-button>
        </>
      ) : (
        <>
          <s-button
            slot="primary-action"
            tone="critical"
            disabled={!details?.deletable || active || deleting}
            onClick={() => {
              if (!details?.deletable) return;
              setOutcome(null);
              setConfirming(pinConfirmation(details.deletable, items));
            }}
          >
            生成データを削除
          </s-button>
          <s-button
            slot="secondary-actions"
            commandFor="history-detail"
            command="--hide"
          >
            閉じる
          </s-button>
        </>
      )}
    </s-modal>
  );
}

export default function History() {
  const { shop, runs, page, pageCount } = useLoaderData<typeof loader>();
  const actionData = useStoreActionData<ActionResult>();
  const [, setSearchParams] = useSearchParams();
  const { state: navigationState } = useNavigation();
  const { state: revalidationState, revalidate } = useRevalidator();
  const submit = useSubmit();
  const modal = useRef<HTMLElementTagNameMap["s-modal"]>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [detail, setDetail] = useState<DetailTarget | null>(null);
  const active = runs.some(({ status }) => isActiveStatus(status));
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

  // The guidance page for a refused store must not leave the dialog open. The
  // dialog is there only while there are runs.
  const hasRuns = runs.length > 0;
  useEffect(() => {
    if (!hasRuns) return;
    const current = modal.current;
    return () => current?.hideOverlay?.();
  }, [hasRuns]);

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

  // Polling reads only the app's records; it sends no Shopify lookup.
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
    <AppPage title="生成履歴" icon={pageIcon("/app/history")}>
      {runs.length === 0 ? (
        <Card heading="生成履歴はありません">
          <s-stack gap="base">
            {recorded && !message && (
              <s-banner tone="success">{recordedMessage}</s-banner>
            )}
            <s-paragraph>
              顧客・商品・注文の生成を実行すると、結果がここに表示されます。
            </s-paragraph>
          </s-stack>
        </Card>
      ) : (
        <s-section accessibilityLabel="生成履歴一覧" padding="none">
          <s-box padding="base">
            <s-stack gap="base">
              {message && <s-banner tone="critical">{message}</s-banner>}
              {recorded && !message && (
                <s-banner tone="success">{recordedMessage}</s-banner>
              )}
              <s-stack direction="inline" gap="base" alignItems="center">
                <s-button
                  tone="critical"
                  icon="delete"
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
              <s-table-header listSlot="primary">
                実行日時（日本時間）
              </s-table-header>
              <s-table-header listSlot="secondary">種別</s-table-header>
              <s-table-header listSlot="labeled">件数・条件</s-table-header>
              <s-table-header listSlot="labeled">生成結果</s-table-header>
              <s-table-header listSlot="labeled">削除状態</s-table-header>
              <s-table-header>詳細</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {runs.map((run) => {
                const inProgress = isActiveStatus(run.status);
                const state = runState(run);
                const cleanup = inProgress ? null : cleanupState(run.cleanup);
                const conditions = runConditionsLabel(run);
                const time = formatRunTime(run.at);
                return (
                  <s-table-row key={run.runId}>
                    <s-table-cell>
                      <s-checkbox
                        label={`${kindLabels[run.kind]}の生成実行（${time}）を選択`}
                        labelAccessibilityVisibility="exclusive"
                        checked={!!run.deletable && selected.has(run.runId)}
                        disabled={busy || inProgress || !run.deletable}
                        onChange={(event) =>
                          toggle(run.runId, event.currentTarget.checked)
                        }
                      />
                    </s-table-cell>
                    <s-table-cell>
                      <time dateTime={run.at}>{time}</time>
                    </s-table-cell>
                    <s-table-cell>
                      <s-stack
                        direction="inline"
                        gap="small-200"
                        alignItems="center"
                      >
                        <s-icon type={kindIcons[run.kind]} size="small" />
                        <s-text>{kindLabels[run.kind]}</s-text>
                      </s-stack>
                    </s-table-cell>
                    <s-table-cell>
                      {run.total}件{conditions && `・${conditions}`}
                    </s-table-cell>
                    <s-table-cell>
                      <s-stack gap="small-200">
                        <StatusBadge label={state.label} tone={state.tone} />
                        <s-text color="subdued">
                          成功 {run.completed} / {run.total}件
                        </s-text>
                      </s-stack>
                    </s-table-cell>
                    <s-table-cell>
                      {cleanup ? (
                        <StatusBadge
                          label={cleanup.label}
                          tone={cleanup.tone}
                        />
                      ) : (
                        "—"
                      )}
                    </s-table-cell>
                    <s-table-cell>
                      <s-button
                        variant="tertiary"
                        commandFor="history-detail"
                        command="--show"
                        accessibilityLabel={`${kindLabels[run.kind]}の生成実行（${time}）の詳細を表示`}
                        onClick={() =>
                          setDetail({ runId: run.runId, kind: run.kind })
                        }
                      >
                        確認
                      </s-button>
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
              <FormRows>
                <ConditionRow label="対象ストア">{shop}</ConditionRow>
                <ConditionRow label="選択した生成実行">
                  {`${confirming?.length ?? 0}件`}
                </ConditionRow>
                <ConditionRow label="削除対象">
                  {counts
                    .map(({ kind, count }) => `${kindLabels[kind]} ${count}件`)
                    .join(" / ")}
                </ConditionRow>
              </FormRows>
              <CleanupNotes kinds={confirmingKinds} />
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
              キャンセル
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
      {/* Outside the list: it shows the result of deleting the last run. */}
      <DetailDialog target={detail} onClosed={() => setDetail(null)} />
    </AppPage>
  );
}
