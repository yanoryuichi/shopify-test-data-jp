import { randomUUID } from "node:crypto";
import { useEffect, useRef, useState } from "react";
import {
  Form,
  data,
  redirect,
  useActionData,
  useLoaderData,
  useNavigation,
  useRevalidator,
  useSubmit,
  type LoaderFunctionArgs,
} from "react-router";
import * as v from "valibot";

import { RunTargets } from "../components/run-targets";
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
import {
  enqueueCustomerJob,
  getGenerationJob,
  type GenerationJob,
} from "../db/generation-jobs.server";
import { summarizeCustomerRun } from "../services/customer-generation.server";
import { getRunTargets } from "../services/generated-targets.server";
import { checkCustomerGenerationAccess } from "../services/shopify/customer-write.server";
import { authenticate } from "../shopify.server";
import { developmentStoreAction } from "../store-write-action.server";

export { headers } from "../app-page.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, session } = await authenticate.admin(request);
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
  const [targets = []] = result?.total
    ? await getRunTargets(
        admin,
        session.shop,
        [{ runId: result.runId, kind: "customers" }],
        { readLabels: job?.status !== "pending" && job?.status !== "running" },
      )
    : [];
  return data(
    {
      shop: session.shop,
      runId: randomUUID(),
      result: result?.total ? result : null,
      // Keep the stored base address out of the page data.
      job: job ? { status: job.status, error: job.error } : null,
      targets,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export const action = developmentStoreAction(
  async ({ request }, { admin, session }) => {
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
  email_erased:
    "アンインストール時に受信先メールアドレスを消去したため、未作成・結果不明の顧客は処理を再開・照合できません。",
};

export default function Customers() {
  const { shop, runId, result, job, targets } = useLoaderData<typeof loader>();
  const actionData = useActionData<{ message: string }>();
  const navigation = useNavigation();
  const { state: revalidationState, revalidate } = useRevalidator();
  const [count, setCount] = useState(String(maxCustomerCount));
  const [emailSource, setEmailSource] = useState("example");
  const [email, setEmail] = useState("");
  const submit = useSubmit();
  const modal = useRef<HTMLElementTagNameMap["s-modal"]>(null);
  const useAlias = emailSource === "alias";
  const parsedEmail = v.safeParse(customerBaseEmailSchema, email);
  const baseEmail = useAlias && parsedEmail.success ? parsedEmail.output : "";
  const validEmail = !useAlias || parsedEmail.success;
  const submitting = navigation.state !== "idle";
  const active = job?.status === "pending" || job?.status === "running";
  const busy = active || navigation.state !== "idle";
  const message = actionData?.message;
  const resultRunId = result?.runId;

  // The dialog stays open on errors and closes once the run appears.
  useEffect(() => {
    if (resultRunId) modal.current?.hideOverlay?.();
  }, [resultRunId]);

  useEffect(() => {
    if (!active || revalidationState !== "idle" || navigation.state !== "idle")
      return;
    const timer = window.setTimeout(() => void revalidate(), 1500);
    return () => window.clearTimeout(timer);
  }, [active, navigation.state, revalidate, revalidationState]);

  return (
    <s-page heading="顧客生成">
      <s-section heading="生成条件">
        <s-stack gap="base">
          <s-select
            label="生成件数"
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
          <s-select
            label="メールアドレス"
            value={emailSource}
            onChange={(event) => setEmailSource(event.currentTarget.value)}
            disabled={busy}
          >
            <s-option value="example">example.com（既定）</s-option>
            <s-option value="alias">
              Gmail・Outlook.com（Hotmail・Liveなど）の別名
            </s-option>
          </s-select>
          {useAlias && (
            <s-email-field
              label="受信先のメールアドレス"
              details={`対応ドメイン: ${aliasEmailDomains.join("、")}。「+」付きの宛先で受信できることを事前に確認してください。`}
              value={email}
              error={email && !validEmail ? baseEmailMessage : undefined}
              onInput={(event) => setEmail(event.currentTarget.value)}
              disabled={busy}
            />
          )}
          <s-button
            commandFor="confirm-customers"
            command="--show"
            disabled={busy || !validEmail}
          >
            内容を確認
          </s-button>
        </s-stack>
      </s-section>
      <s-modal
        ref={modal}
        id="confirm-customers"
        heading="顧客の生成内容を確認"
      >
        <s-stack gap="base">
          {message && <s-banner tone="critical">{message}</s-banner>}
          <s-paragraph>対象ストア {shop}</s-paragraph>
          <s-paragraph>
            日本語の氏名とテスト住所を持つ顧客を{count}件作成します。
          </s-paragraph>
          {validEmail && (
            <>
              <s-paragraph>生成するメールアドレスの例</s-paragraph>
              <s-unordered-list>
                {[...new Set([1, Number(count)])].map((position) => (
                  <s-list-item key={position}>
                    {customerRunEmail(runId, position, baseEmail)}
                  </s-list-item>
                ))}
              </s-unordered-list>
            </>
          )}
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
          loading={submitting}
          disabled={busy || !validEmail}
          onClick={() =>
            void submit(
              { intent: "generate", runId, count, emailSource, baseEmail },
              { method: "post" },
            )
          }
        >
          顧客を生成
        </s-button>
        <s-button
          slot="secondary-actions"
          commandFor="confirm-customers"
          command="--hide"
        >
          閉じる
        </s-button>
      </s-modal>
      <div aria-live="polite">
        {job?.status === "pending" && <s-paragraph>実行待ちです。</s-paragraph>}
        {job?.status === "running" && <s-paragraph>処理中です。</s-paragraph>}
        {message && <s-banner tone="critical">{message}</s-banner>}
        {job?.error && (
          <s-banner tone="critical">
            {jobMessages[job.error] ?? jobMessages.processing}
          </s-banner>
        )}
        {result?.emailErased && job?.error !== "email_erased" && (
          <s-banner tone="warning">{jobMessages.email_erased}</s-banner>
        )}
        {result && (
          <s-section
            heading={`${active ? "進捗" : "実行結果"}（${result.total}件）`}
          >
            <s-unordered-list>
              <s-list-item>住所まで登録済み {result.completed}件</s-list-item>
              <s-list-item>
                顧客のみ作成済み {result.addressFailed}件
              </s-list-item>
              <s-list-item>顧客作成失敗 {result.createFailed}件</s-list-item>
              <s-list-item>
                {active ? "顧客作成中・結果不明" : "顧客作成の結果不明"}{" "}
                {result.createUnknown}件
              </s-list-item>
              <s-list-item>
                {active ? "住所登録中・結果不明" : "住所登録の結果不明"}{" "}
                {result.addressUnknown}件
              </s-list-item>
              <s-list-item>未処理 {result.pending}件</s-list-item>
            </s-unordered-list>
            {targets.length > 0 && (
              <>
                <s-paragraph>作成した顧客</s-paragraph>
                <RunTargets targets={targets} />
              </>
            )}
            {!busy && job?.error && !result.emailErased && (
              <Form method="post">
                <input type="hidden" name="intent" value="resume" />
                <input type="hidden" name="runId" value={result.runId} />
                <s-button type="submit">処理を再開</s-button>
              </Form>
            )}
            {!busy &&
              (!job?.error || result.emailErased) &&
              result.retryableAddresses && (
                <Form method="post">
                  <input type="hidden" name="intent" value="retry-addresses" />
                  <input type="hidden" name="runId" value={result.runId} />
                  <s-button type="submit">住所登録を再試行</s-button>
                </Form>
              )}
            {!busy && !job?.error && result.reconcilable && (
              <Form method="post">
                <input type="hidden" name="intent" value="reconcile" />
                <input type="hidden" name="runId" value={result.runId} />
                <s-button type="submit">Shopifyで実行結果を照合</s-button>
              </Form>
            )}
          </s-section>
        )}
      </div>
    </s-page>
  );
}
