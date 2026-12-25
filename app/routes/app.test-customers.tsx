import { useEffect, useRef, useState } from "react";
import { data, useLoaderData, useNavigation, useSubmit } from "react-router";
import * as v from "valibot";

import { pageIcon } from "../app-pages";
import { AppPage } from "../components/app-page";
import { Card, ConditionRow, FormRow, FormRows } from "../components/run-view";
import { recordUserAudit } from "../db/audit-log.server";
import { getRecordedCustomerIds } from "../db/generated-customers.server";
import {
  customerGidPattern,
  getTestCustomers,
  isTestCustomer,
  registerTestCustomer,
  unregisterTestCustomer,
} from "../db/test-customers.server";
import { customerKindLabels, registrationNotice } from "../order-customers";
import { adminUrl, formatRunTime } from "../run-status";
import { readResourceLabels } from "../services/shopify/resource-labels.server";
import { storeCustomerExists } from "../services/shopify/store-customers.server";
import {
  developmentStoreAction,
  developmentStoreLoader,
} from "../development-store-access.server";
import { revalidateAfterOwnSubmissions } from "../revalidation";
import type { action as searchAction } from "./app.test-customers_.search";
import { useStoreActionData, useStoreFetcher } from "../use-store-response";

export { headers } from "../app-page.server";
export { AppPageErrorBoundary as ErrorBoundary } from "../components/app-page-error";

export const shouldRevalidate = revalidateAfterOwnSubmissions(
  "/app/test-customers",
);

const customerIdSchema = v.pipe(v.string(), v.regex(customerGidPattern));
const noStore = { "Cache-Control": "private, no-store" };

export const loader = developmentStoreLoader(
  async (_args, { admin, session, sessionToken }) => {
    const registrations = getTestCustomers(session.shop);
    // Names are read from Shopify for display and never stored.
    const labels = await readResourceLabels(
      admin,
      "customers",
      registrations.map(({ id }) => id),
    );
    if (registrations.length)
      recordUserAudit({ session, sessionToken }, "view", "customer");
    return data(
      {
        shop: session.shop,
        customers: registrations.map(({ id, registeredAt }) => ({
          id,
          registeredAt: registeredAt.toISOString(),
          name: labels.get(id)?.name ?? null,
          email: labels.get(id)?.email ?? null,
        })),
      },
      { headers: noStore },
    );
  },
);

type ActionResult = { message: string; tone: "success" | "critical" };

const result = (message: string, tone: ActionResult["tone"], status = 200) =>
  data<ActionResult>({ message, tone }, { status, headers: noStore });

export const action = developmentStoreAction(
  async ({ request }, { admin, session, sessionToken }) => {
    const form = await request.formData().catch(() => null);
    const intent = form?.get("intent");
    const customerId = v.safeParse(customerIdSchema, form?.get("customerId"));
    if (
      !customerId.success ||
      (intent !== "register" && intent !== "unregister")
    ) {
      return result("操作内容を確認できませんでした。", "critical", 400);
    }
    const id = customerId.output;
    const { shop } = session;

    if (intent === "unregister") {
      // Only the registration is removed; the customer stays in Shopify.
      const removed = unregisterTestCustomer(shop, id);
      recordUserAudit(
        { session, sessionToken },
        "unregister",
        "customer",
        removed ? "succeeded" : "failed",
      );
      return removed
        ? result("登録を解除しました。顧客本体は変更していません。", "success")
        : result("この顧客は登録されていません。", "critical", 404);
    }

    if (form?.get("confirmed") !== "true") {
      return result("登録前の注意事項を確認してください。", "critical", 400);
    }
    if (getRecordedCustomerIds(shop).includes(id)) {
      return result(
        "このアプリで生成した顧客は登録せずに注文生成で利用できます。",
        "critical",
        400,
      );
    }
    if (isTestCustomer(shop, id)) {
      return result("この顧客は登録済みです。", "success");
    }
    let exists: boolean;
    try {
      // The ID is checked against the authenticated store, so a customer of
      // another store is never registered.
      exists = await storeCustomerExists(admin, id);
    } catch (error) {
      if (error instanceof Response && error.status !== 403) throw error;
      recordUserAudit(
        { session, sessionToken },
        "register",
        "customer",
        "failed",
      );
      return result(
        "顧客を確認できませんでした。時間をおいて再度お試しください。",
        "critical",
        503,
      );
    }
    if (!exists) {
      recordUserAudit(
        { session, sessionToken },
        "register",
        "customer",
        "failed",
      );
      return result(
        "このストアで顧客が見つかりませんでした。検索し直してください。",
        "critical",
        404,
      );
    }
    registerTestCustomer(shop, id);
    recordUserAudit({ session, sessionToken }, "register", "customer");
    return result("テスト用の顧客として登録しました。", "success");
  },
);

function CustomerName({ id, name }: { id: string; name: string | null }) {
  const url = adminUrl("customers", id);
  const label = name ?? `ID ${id.split("/").at(-1)}`;
  return url ? (
    <s-link
      href={url}
      target="_top"
      accessibilityLabel={`${label}をShopify管理画面で開く`}
    >
      {label}
    </s-link>
  ) : (
    label
  );
}

export default function TestCustomers() {
  const { shop, customers } = useLoaderData<typeof loader>();
  const actionData = useStoreActionData<ActionResult>();
  const busy = useNavigation().state !== "idle";
  const submit = useSubmit();
  const search = useStoreFetcher<typeof searchAction>();
  const searching = search.state !== "idle";
  const [term, setTerm] = useState("");
  const [candidate, setCandidate] = useState<{
    id: string;
    name: string;
    email: string | null;
  } | null>(null);
  const modal = useRef<HTMLElementTagNameMap["s-modal"]>(null);
  const registered = new Set(customers.map(({ id }) => id));
  const found = search.data?.customers ?? [];

  useEffect(() => {
    const current = modal.current;
    return () => current?.hideOverlay?.();
  }, []);

  // A completed registration closes the dialog.
  useEffect(() => {
    if (!busy) modal.current?.hideOverlay?.();
  }, [busy, actionData]);

  const runSearch = () =>
    void search.submit(
      { term },
      { method: "post", action: "/app/test-customers/search" },
    );

  return (
    <AppPage title="テスト顧客の登録" icon={pageIcon("/app/test-customers")}>
      <s-text color="subdued">
        このストアの既存顧客を、テスト注文の生成先として登録します。登録した顧客は、注文生成で顧客を指定したときにだけ使われ、自動の顧客選択には含まれません。
      </s-text>
      {actionData && (
        <s-banner tone={actionData.tone}>{actionData.message}</s-banner>
      )}
      <Card heading={`登録済みの既存顧客（${customers.length}人）`}>
        {customers.length ? (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">氏名</s-table-header>
              <s-table-header listSlot="labeled">メールアドレス</s-table-header>
              <s-table-header listSlot="labeled">登録日時</s-table-header>
              <s-table-header>操作</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {customers.map(({ id, name, email, registeredAt }) => (
                <s-table-row key={id}>
                  <s-table-cell>
                    <s-stack gap="small-200">
                      <CustomerName id={id} name={name} />
                      {!name && (
                        <s-text color="subdued">
                          氏名を取得できません。Shopifyで削除された可能性があります。
                        </s-text>
                      )}
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell>{email ?? "—"}</s-table-cell>
                  <s-table-cell>{formatRunTime(registeredAt)}</s-table-cell>
                  <s-table-cell>
                    <s-button
                      disabled={busy}
                      accessibilityLabel={`${name ?? "この顧客"}の登録を解除`}
                      onClick={() =>
                        void submit(
                          { intent: "unregister", customerId: id },
                          { method: "post" },
                        )
                      }
                    >
                      登録を解除
                    </s-button>
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        ) : (
          <s-paragraph>登録済みの既存顧客はいません。</s-paragraph>
        )}
        <s-text color="subdued">
          登録の解除では、アプリの登録情報だけを削除します。顧客本体と、これまでに生成した注文は変更しません。生成履歴からの削除でも、登録した顧客本体は削除しません。
        </s-text>
      </Card>
      <Card heading="既存顧客を検索して登録">
        <s-stack gap="base">
          <s-banner tone="warning">{registrationNotice}</s-banner>
          <FormRows>
            <FormRow label="顧客の検索" width="500px">
              <s-stack gap="small-200">
                <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="base">
                  <s-text-field
                    label="顧客の検索"
                    labelAccessibilityVisibility="exclusive"
                    value={term}
                    disabled={busy}
                    onInput={(event) => setTerm(event.currentTarget.value)}
                  />
                  <s-button
                    type="button"
                    icon="search"
                    loading={searching}
                    disabled={busy || searching}
                    onClick={runSearch}
                  >
                    顧客を検索
                  </s-button>
                </s-grid>
                <s-text color="subdued">
                  このストアの顧客を、氏名またはメールアドレスの先頭部分で検索します。空欄の場合は新しい順に表示します。
                </s-text>
              </s-stack>
            </FormRow>
          </FormRows>
          <div aria-live="polite">
            {!searching && search.data?.message && (
              <s-banner tone="critical">{search.data.message}</s-banner>
            )}
            {!searching && search.data && !search.data.message && (
              <s-paragraph>
                {found.length === 0
                  ? "該当する顧客がいません。"
                  : search.data.truncated
                    ? `該当する顧客のうち${found.length}人を表示しています。検索語で絞り込んでください。`
                    : `${found.length}人が該当しました。`}
              </s-paragraph>
            )}
          </div>
          {found.length > 0 && (
            <s-table>
              <s-table-header-row>
                <s-table-header listSlot="primary">氏名</s-table-header>
                <s-table-header listSlot="labeled">
                  メールアドレス
                </s-table-header>
                <s-table-header listSlot="secondary">区分</s-table-header>
                <s-table-header>操作</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {found.map((customer) => {
                  // The page's list is newer than the search after a change.
                  const kind =
                    customer.kind === "generated"
                      ? "generated"
                      : registered.has(customer.id)
                        ? "registered"
                        : "unregistered";
                  return (
                    <s-table-row key={customer.id}>
                      <s-table-cell>
                        <CustomerName id={customer.id} name={customer.name} />
                      </s-table-cell>
                      <s-table-cell>{customer.email ?? "—"}</s-table-cell>
                      <s-table-cell>
                        <s-badge tone={customerKindLabels[kind].tone}>
                          {customerKindLabels[kind].label}
                        </s-badge>
                      </s-table-cell>
                      <s-table-cell>
                        {kind === "unregistered" ? (
                          <s-button
                            commandFor="confirm-test-customer"
                            command="--show"
                            disabled={busy}
                            accessibilityLabel={`${customer.name}を登録`}
                            onClick={() => setCandidate(customer)}
                          >
                            登録
                          </s-button>
                        ) : (
                          "—"
                        )}
                      </s-table-cell>
                    </s-table-row>
                  );
                })}
              </s-table-body>
            </s-table>
          )}
        </s-stack>
      </Card>
      <s-modal
        ref={modal}
        id="confirm-test-customer"
        heading="テスト用の顧客として登録"
      >
        <s-stack gap="base">
          <FormRows>
            <ConditionRow label="対象ストア">{shop}</ConditionRow>
            <ConditionRow label="顧客">{candidate?.name ?? "—"}</ConditionRow>
            <ConditionRow label="メールアドレス">
              {candidate?.email ?? "—"}
            </ConditionRow>
          </FormRows>
          <s-banner tone="warning">{registrationNotice}</s-banner>
          <s-paragraph>
            登録すると、注文生成でこの顧客を指定できます。氏名・メールアドレス・住所はアプリに保存しません。
          </s-paragraph>
        </s-stack>
        <s-button
          slot="primary-action"
          variant="primary"
          loading={busy}
          disabled={busy || !candidate}
          onClick={() =>
            candidate &&
            void submit(
              {
                intent: "register",
                customerId: candidate.id,
                confirmed: "true",
              },
              { method: "post" },
            )
          }
        >
          確認して登録
        </s-button>
        <s-button
          slot="secondary-actions"
          commandFor="confirm-test-customer"
          command="--hide"
        >
          キャンセル
        </s-button>
      </s-modal>
    </AppPage>
  );
}
