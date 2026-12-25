import { randomUUID } from "node:crypto";
import { useEffect, useRef, useState } from "react";
import {
  Form,
  data,
  redirect,
  useLoaderData,
  useNavigation,
  useRevalidator,
  useSubmit,
} from "react-router";
import * as v from "valibot";

import {
  Actions,
  Card,
  ConditionRow,
  FormRow,
  FormRows,
  Metrics,
  ProgressPanel,
  RunHeading,
  RunItemsTable,
} from "../components/run-view";
import {
  aliasEmailDomains,
  baseEmailMessage,
  customerBaseEmailSchema,
  customerCountSchema,
  customerEmailSourceSchema,
  customerRunEmail,
  customerRunIdSchema,
  maxCustomerCount,
} from "../customer-generation";
import { recordUserAudit } from "../db/audit-log.server";
import {
  enqueueCustomerJob,
  getGenerationJob,
  type GenerationJob,
} from "../db/generation-jobs.server";
import { summarizeCustomerRun } from "../services/customer-generation.server";
import {
  describeRunJob,
  holdsCustomerData,
  getRunItems,
} from "../services/run-details.server";
import {
  RunConditionRows,
  emailSourceLabels,
} from "../components/run-conditions";
import { runProgress, runState } from "../run-status";
import { checkCustomerGenerationAccess } from "../services/shopify/customer-write.server";
import {
  developmentStoreAction,
  developmentStoreLoader,
} from "../development-store-access.server";
import { AppPage } from "../components/app-page";
import { pageIcon } from "../app-pages";
import { useStoreActionData } from "../use-store-response";

export { headers } from "../app-page.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

export const loader = developmentStoreLoader(
  async ({ request }, { admin, session, sessionToken }) => {
    const requestedRunId = v.safeParse(
      customerRunIdSchema,
      new URL(request.url).searchParams.get("runId"),
    );
    const result = requestedRunId.success
      ? summarizeCustomerRun(session.shop, requestedRunId.output)
      : null;
    const job = result?.total
      ? getGenerationJob(session.shop, result.runId)
      : null;
    // Names are read only once the run stopped, not on every poll.
    const named = job?.status !== "pending" && job?.status !== "running";
    const items = result?.total
      ? await getRunItems(
          named ? admin : null,
          session.shop,
          result.runId,
          "customers",
        )
      : [];
    // The method of making emails only; never the address.
    const conditions = describeRunJob(job);
    // Also when polled: the IDs come from the app's own records.
    if (holdsCustomerData(items, conditions))
      recordUserAudit({ session, sessionToken }, "view", "customer");
    return data(
      {
        shop: session.shop,
        runId: randomUUID(),
        result: result?.total ? result : null,
        // Keep the stored base address out of the page data.
        job: job
          ? {
              status: job.status,
              error: job.error,
              at: job.queuedAt.toISOString(),
            }
          : null,
        conditions,
        items,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  },
);

export const action = developmentStoreAction(
  async ({ request }, { admin, session, sessionToken }) => {
    const form = await request.formData().catch((): null => null);
    const runId = v.safeParse(customerRunIdSchema, form?.get("runId"));
    const intent = form?.get("intent");
    if (
      !runId.success ||
      (intent !== "generate" &&
        intent !== "retry-addresses" &&
        intent !== "resume" &&
        intent !== "reconcile")
    ) {
      return Response.json(
        { message: "実行内容を確認できませんでした。" },
        { status: 400 },
      );
    }

    const count = v.safeParse(customerCountSchema, form?.get("count"));
    if (intent === "generate" && !count.success) {
      return Response.json(
        { message: `件数は1〜${maxCustomerCount}件で指定してください。` },
        { status: 400 },
      );
    }

    const emailSource = v.safeParse(
      customerEmailSourceSchema,
      form?.get("emailSource") ?? "example",
    );
    const baseEmail = v.safeParse(
      customerBaseEmailSchema,
      form?.get("baseEmail"),
    );
    if (
      intent === "generate" &&
      (!emailSource.success ||
        (emailSource.output === "alias" && !baseEmail.success))
    ) {
      return Response.json({ message: baseEmailMessage }, { status: 400 });
    }

    const access = await checkCustomerGenerationAccess(admin);
    if (access === "denied") {
      return Response.json(
        {
          message:
            "顧客データへのアクセスが拒否されました。Shopify Dev Dashboardで保護対象顧客データの設定と、アプリの顧客書き込み権限を確認してください。",
        },
        { status: 403 },
      );
    }
    if (access === "unknown") {
      return Response.json(
        { message: "顧客データへのアクセスを確認できませんでした。" },
        { status: 503 },
      );
    }

    if (intent === "generate") {
      if (count.success) {
        enqueueCustomerJob(session.shop, runId.output, {
          mode: intent,
          count: count.output,
          baseEmail:
            emailSource.output === "alias" && baseEmail.success
              ? baseEmail.output
              : undefined,
        });
      }
    } else {
      enqueueCustomerJob(session.shop, runId.output, { mode: intent });
    }

    const result = summarizeCustomerRun(session.shop, runId.output);
    if (!result.total) {
      return Response.json(
        { message: "生成履歴が見つかりませんでした。" },
        { status: 404 },
      );
    }
    recordUserAudit(
      { session, sessionToken },
      "generate",
      "customer",
      "accepted",
    );
    const url = new URL(request.url);
    url.searchParams.set("runId", result.runId);
    return redirect(url.pathname + url.search, 303);
  },
);

const jobMessages: Partial<
  Record<NonNullable<GenerationJob["error"]>, string>
> = {
  session:
    "Shopifyの認証を確認できませんでした。アプリを開き直してから再開してください。",
  store_access: "開発ストアであることを確認できず、処理を停止しました。",
  customer_access: "顧客データへのアクセスを確認できず、処理を停止しました。",
  processing: "処理を続行できませんでした。記録済みの進捗から再開できます。",
  throttled:
    "Shopify APIの利用制限に達しました。しばらく待ってから処理を再開してください。",
  uninstalled: "アプリのアンインストールにより処理を停止しました。",
  customer_redacted:
    "顧客データの消去要求により処理を停止し、対象の顧客に関する記録を消去しました。",
  email_erased:
    "保持期間（最終実行から30日）の経過、アンインストール、または顧客データの消去要求により受信先メールアドレスを消去したため、未作成・結果不明の顧客は処理を再開・照合できません。",
};

type LoaderData = ReturnType<typeof useLoaderData<typeof loader>>;

function CustomerForm({
  shop,
  runId,
  message,
}: {
  shop: string;
  runId: string;
  message?: string;
}) {
  const navigation = useNavigation();
  const [count, setCount] = useState(String(maxCustomerCount));
  const [emailSource, setEmailSource] = useState("example");
  const [email, setEmail] = useState("");
  const submit = useSubmit();
  const modal = useRef<HTMLElementTagNameMap["s-modal"]>(null);
  const useAlias = emailSource === "alias";
  const parsedEmail = v.safeParse(customerBaseEmailSchema, email);
  const baseEmail = useAlias && parsedEmail.success ? parsedEmail.output : "";
  const validEmail = !useAlias || parsedEmail.success;
  const busy = navigation.state !== "idle";

  // The page shows the run instead once it is accepted.
  useEffect(() => {
    const current = modal.current;
    return () => current?.hideOverlay?.();
  }, []);

  return (
    <>
      <Card heading="生成条件">
        <s-stack gap="large">
          {message && <s-banner tone="critical">{message}</s-banner>}
          <FormRows>
            <FormRow label="生成件数" width="120px">
              <s-select
                label="生成件数"
                labelAccessibilityVisibility="exclusive"
                value={count}
                onChange={(event) => setCount(event.currentTarget.value)}
                disabled={busy}
              >
                {Array.from(
                  { length: maxCustomerCount },
                  (_, index) => index + 1,
                ).map((value) => (
                  <s-option key={value} value={String(value)}>
                    {value}件
                  </s-option>
                ))}
              </s-select>
            </FormRow>
            <FormRow label="メール生成方法" width="400px">
              <s-select
                label="メール生成方法"
                labelAccessibilityVisibility="exclusive"
                value={emailSource}
                onChange={(event) => setEmailSource(event.currentTarget.value)}
                disabled={busy}
              >
                <s-option value="example">example.com（既定）</s-option>
                <s-option value="alias">
                  Gmail・Outlook.com（Hotmail・Liveなど）の別名
                </s-option>
              </s-select>
            </FormRow>
            {useAlias && (
              <FormRow label="受信先のメールアドレス" width="500px">
                <s-stack gap="small-200">
                  <s-email-field
                    label="受信先のメールアドレス"
                    labelAccessibilityVisibility="exclusive"
                    details={`対応ドメイン: ${aliasEmailDomains.join("、")}。「+」付きの宛先で受信できることを事前に確認してください。`}
                    value={email}
                    error={email && !validEmail ? baseEmailMessage : undefined}
                    onInput={(event) => setEmail(event.currentTarget.value)}
                    disabled={busy}
                  />
                  <s-banner tone="warning">
                    ご自身が管理している、またはテスト利用の許可を得ているメールアドレスのみ指定してください。Shopify
                    Flowや外部アプリの設定によっては、指定した受信先にメールが届く可能性があります。
                  </s-banner>
                </s-stack>
              </FormRow>
            )}
          </FormRows>
          <Actions>
            <s-button
              variant="primary"
              commandFor="confirm-customers"
              command="--show"
              disabled={busy || !validEmail}
            >
              内容を確認
            </s-button>
          </Actions>
        </s-stack>
      </Card>
      <s-modal
        ref={modal}
        id="confirm-customers"
        heading="顧客の生成内容を確認"
      >
        <s-stack gap="base">
          {message && <s-banner tone="critical">{message}</s-banner>}
          <FormRows>
            <ConditionRow label="対象ストア">{shop}</ConditionRow>
            <ConditionRow label="生成件数">{`${count}件`}</ConditionRow>
            <ConditionRow label="メール生成方法">
              {emailSourceLabels[useAlias ? "alias" : "example"]}
            </ConditionRow>
            {validEmail && (
              <ConditionRow label="メールアドレスの例">
                <s-stack gap="none">
                  {[...new Set([1, Number(count)])].map((position) => (
                    <s-text key={position}>
                      {customerRunEmail(runId, position, baseEmail)}
                    </s-text>
                  ))}
                </s-stack>
              </ConditionRow>
            )}
          </FormRows>
          <s-paragraph>
            日本語の氏名とテスト住所を持つ顧客を{count}件作成します。
          </s-paragraph>
          {useAlias && (
            <s-banner tone="warning">
              ご自身が管理している、またはテスト利用の許可を得ているメールアドレスのみ指定してください。
              Shopify
              Flowや外部アプリの設定によっては、指定した受信先にメールが届く可能性があります。入力したアドレスは、処理の再開や照合が不要になるまでアプリに一時保存します。
            </s-banner>
          )}
        </s-stack>
        <s-button
          slot="primary-action"
          variant="primary"
          loading={busy}
          disabled={busy || !validEmail}
          onClick={() =>
            void submit(
              { intent: "generate", runId, count, emailSource, baseEmail },
              { method: "post" },
            )
          }
        >
          生成を実行
        </s-button>
        <s-button
          slot="secondary-actions"
          commandFor="confirm-customers"
          command="--hide"
        >
          キャンセル
        </s-button>
      </s-modal>
    </>
  );
}

function RecoveryButton({
  intent,
  runId,
  children,
}: {
  intent: string;
  runId: string;
  children: string;
}) {
  return (
    <Form method="post">
      <input type="hidden" name="intent" value={intent} />
      <input type="hidden" name="runId" value={runId} />
      <s-button type="submit" variant="primary">
        {children}
      </s-button>
    </Form>
  );
}

function CustomerRun({
  shop,
  job,
  result,
  items,
  conditions,
  message,
}: Pick<LoaderData, "shop" | "job" | "items" | "conditions"> & {
  result: NonNullable<LoaderData["result"]>;
  message?: string;
}) {
  const navigation = useNavigation();
  const active = job?.status === "pending" || job?.status === "running";
  const busy = active || navigation.state !== "idle";
  const unknown = result.createUnknown + result.addressUnknown;
  // Runs recorded before jobs existed have no job status.
  const status =
    job?.status ??
    (result.completed === result.total
      ? "completed"
      : result.completed || result.addressFailed || result.addressUnknown
        ? "partial_failed"
        : "failed");
  const state = runState({ status, error: job?.error ?? null, unknown });
  const progress = runProgress(
    "customers",
    items.map(({ status }) => status),
  );
  const breakdown = [
    { label: "顧客のみ作成済み（住所未登録）", value: result.addressFailed },
    { label: "顧客作成失敗", value: result.createFailed },
    {
      label: active ? "顧客作成中・結果不明" : "顧客作成の結果不明",
      value: result.createUnknown,
    },
    {
      label: active ? "住所登録中・結果不明" : "住所登録の結果不明",
      value: result.addressUnknown,
    },
    { label: "未処理", value: result.pending },
  ].filter(({ value }) => value > 0);
  const canResume = !busy && !!job?.error && !result.emailErased;
  const canRetryAddresses =
    !busy && (!job?.error || result.emailErased) && result.retryableAddresses;
  const canReconcile = !busy && !job?.error && result.reconcilable;

  return (
    <>
      <s-section>
        <div aria-live="polite">
          <s-stack gap="base">
            <RunHeading icon={state.icon} tone={state.tone} time={job?.at}>
              {active
                ? job?.status === "pending"
                  ? "顧客の生成を待っています"
                  : "顧客を生成しています"
                : state.tone === "success"
                  ? "顧客の生成が完了しました"
                  : `顧客の生成結果: ${state.label}`}
            </RunHeading>
            {message && <s-banner tone="critical">{message}</s-banner>}
            {job?.error && (
              <s-banner tone="critical">
                {jobMessages[job.error] ?? jobMessages.processing}
              </s-banner>
            )}
            {result.emailErased && job?.error !== "email_erased" && (
              <s-banner tone="warning">{jobMessages.email_erased}</s-banner>
            )}
            {active ? (
              <ProgressPanel
                label="顧客生成の進捗"
                processed={progress.processed}
                total={progress.total}
                details={
                  <s-text color="subdued">
                    成功 {progress.succeeded}件・処理中 {progress.inProgress}
                    件・未処理 {progress.pending}件
                  </s-text>
                }
              />
            ) : (
              <Metrics
                metrics={[
                  { label: "生成依頼", value: result.total },
                  {
                    label: "住所登録済み",
                    value: result.completed,
                    tone: "success",
                  },
                  {
                    label: "失敗・要確認",
                    value: result.total - result.completed,
                    tone: "critical",
                  },
                ]}
              />
            )}
            {breakdown.length > 0 && (
              <s-stack direction="inline" gap="base">
                {breakdown.map(({ label, value }) => (
                  <s-text key={label}>
                    {label} <s-text type="strong">{value}件</s-text>
                  </s-text>
                ))}
              </s-stack>
            )}
          </s-stack>
        </div>
      </s-section>
      <Card heading="生成条件">
        <RunConditionRows
          conditions={conditions}
          total={result.total}
          shop={shop}
        />
      </Card>
      <Card heading={`生成された顧客（${result.total}件）`}>
        <RunItemsTable kind="customers" items={items} active={active} />
      </Card>
      <Actions>
        {canResume && (
          <RecoveryButton intent="resume" runId={result.runId}>
            処理を再開
          </RecoveryButton>
        )}
        {canRetryAddresses && (
          <RecoveryButton intent="retry-addresses" runId={result.runId}>
            住所登録を再試行
          </RecoveryButton>
        )}
        {canReconcile && (
          <RecoveryButton intent="reconcile" runId={result.runId}>
            Shopifyで実行結果を照合
          </RecoveryButton>
        )}
        <s-button
          href="/app/customers"
          variant={
            canResume || canRetryAddresses || canReconcile
              ? "secondary"
              : "primary"
          }
          disabled={busy}
        >
          新しく顧客を生成
        </s-button>
        <s-button href="/app/history">生成履歴</s-button>
      </Actions>
    </>
  );
}

export default function Customers() {
  const { shop, runId, result, job, items, conditions } =
    useLoaderData<typeof loader>();
  const message = useStoreActionData<{ message: string }>()?.message;
  const navigation = useNavigation();
  const { state: revalidationState, revalidate } = useRevalidator();
  const active = job?.status === "pending" || job?.status === "running";

  useEffect(() => {
    if (!active || revalidationState !== "idle" || navigation.state !== "idle")
      return;
    const timer = window.setTimeout(() => void revalidate(), 1500);
    return () => window.clearTimeout(timer);
  }, [active, navigation.state, revalidate, revalidationState]);

  return (
    <AppPage title="顧客生成" icon={pageIcon("/app/customers")}>
      {result ? (
        <CustomerRun
          shop={shop}
          job={job}
          result={result}
          items={items}
          conditions={conditions}
          message={message}
        />
      ) : (
        <CustomerForm shop={shop} runId={runId} message={message} />
      )}
    </AppPage>
  );
}
