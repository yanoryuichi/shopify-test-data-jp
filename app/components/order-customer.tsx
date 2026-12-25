import { useEffect, useRef, useState } from "react";

import {
  customerFilterLabels,
  customerFilters,
  customerKindLabels,
  markRegistered,
  nextCustomerCursor,
  receiveCustomerResults,
  registrationNotice,
  type CustomerFilter,
  type CustomerKind,
  type CustomerResults,
  type OrderCustomer,
} from "../order-customers";
import type { action as customerSearchAction } from "../routes/app.orders_.customers";
import { ConditionRow, FormRows } from "./run-view";
import { useStoreFetcher } from "../use-store-response";

export const chooseCustomerModalId = "choose-customer";
export const autoCustomerLabel = "自動で選択（注文ごとに別の顧客）";
const filterDescriptions: Record<CustomerFilter, string> = {
  target:
    "テスト顧客（生成済み・登録済み）を、氏名またはメールアドレスの一部で検索します。空欄の場合は登録済み、生成済みの順に新しいものから表示します。",
  normal:
    "テスト顧客ではない通常顧客を、氏名またはメールアドレスの先頭部分で検索します。空欄の場合は新しい順に表示します。注文生成に使うには、テスト顧客に登録してください。",
  all: "このストアのすべての顧客を、氏名またはメールアドレスの先頭部分で検索します。空欄の場合は新しい順に表示します。",
};

type RegistrationAnswer = { message: string; tone?: "success" | "critical" };

export function CustomerKindBadge({ kind }: { kind: CustomerKind }) {
  const { label, tone } = customerKindLabels[kind];
  return <s-badge tone={tone}>{label}</s-badge>;
}

/** A chosen customer: name, email address and kind. */
export function CustomerSummary({ customer }: { customer: OrderCustomer }) {
  return (
    <s-stack direction="inline" gap="small-200" alignItems="center">
      <s-text>{customer.name}</s-text>
      {customer.email && <s-text color="subdued">{customer.email}</s-text>}
      <CustomerKindBadge kind={customer.kind} />
    </s-stack>
  );
}

/**
 * The customer of the orders: the one chosen in the dialog, or none for the
 * automatic choice. Only the confirmed customer is shown on the form.
 */
export function OrderCustomerField({
  customer,
  onChange,
  disabled,
  shop,
}: {
  customer: OrderCustomer | null;
  onChange: (customer: OrderCustomer | null) => void;
  disabled: boolean;
  shop: string;
}) {
  const [opened, setOpened] = useState(0);
  return (
    <s-stack gap="small-200">
      <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="base">
        <s-box paddingBlockStart="small-200">
          {customer ? (
            <CustomerSummary customer={customer} />
          ) : (
            <s-text>{autoCustomerLabel}</s-text>
          )}
        </s-box>
        <s-stack direction="inline" gap="small-200">
          {customer && (
            <s-button
              variant="tertiary"
              disabled={disabled}
              onClick={() => onChange(null)}
            >
              選択を解除
            </s-button>
          )}
          <s-button
            commandFor={chooseCustomerModalId}
            command="--show"
            disabled={disabled}
            onClick={() => setOpened((count) => count + 1)}
          >
            {customer ? "テスト顧客を変更" : "テスト顧客を選択"}
          </s-button>
        </s-stack>
      </s-grid>
      <s-text color="subdued">
        テスト注文に指定できるのは、テスト顧客（生成済み・登録済み）だけです。テスト顧客ではない通常の顧客は、「テスト顧客を選択」で「通常顧客」を検索し、テスト顧客に登録すると指定できます。指定しない場合は、生成済みのテスト顧客から注文ごとに自動で選びます（配送先が「テスト顧客の住所」の場合は、既定の住所がある顧客から選びます）。登録済みのテスト顧客は、指定した場合だけ使われます。
      </s-text>
      <ChooseCustomerModal
        confirmed={customer}
        onChoose={onChange}
        openSignal={opened}
        shop={shop}
      />
    </s-stack>
  );
}

/**
 * Finds customers and chooses one. The choice is kept while the term, filter
 * or page changes and is applied only by "選択する"; closing keeps the
 * confirmed customer. Unregistered customers cannot be chosen, but can be
 * registered here after the same notice and confirmation as on the
 * registration page (#79).
 */
function ChooseCustomerModal({
  confirmed,
  onChoose,
  openSignal,
  shop,
}: {
  confirmed: OrderCustomer | null;
  onChoose: (customer: OrderCustomer) => void;
  openSignal: number;
  shop: string;
}) {
  const modal = useRef<HTMLElementTagNameMap["s-modal"]>(null);
  const [term, setTerm] = useState("");
  const [filter, setFilter] = useState<CustomerFilter>("target");
  const [pending, setPending] = useState<OrderCustomer | null>(confirmed);
  // The unregistered customer whose registration is being confirmed.
  const [candidate, setCandidate] = useState<OrderCustomer | null>(null);
  const [registered, setRegistered] = useState<string | null>(null);
  const [registrationError, setRegistrationError] = useState<string | null>(
    null,
  );
  const search = useStoreFetcher<typeof customerSearchAction>();
  const searching = search.state !== "idle";
  const [results, setResults] = useState<CustomerResults | null>(null);
  // The latest request, with the search it was for. A fetcher drops the
  // answer of a submission that a newer one replaced, so an older answer
  // never overwrites a newer one.
  const request = useRef<{
    more: boolean;
    term: string;
    filter: CustomerFilter;
  } | null>(null);

  const submit = search.submit;
  // A next page is asked for with the cursor of the same search only.
  type Run = (term: string, filter: CustomerFilter, after?: string) => void;
  const run = useRef<Run>(() => {});
  run.current = (nextTerm, nextFilter, after) => {
    request.current = { more: !!after, term: nextTerm, filter: nextFilter };
    void submit(
      { term: nextTerm, filter: nextFilter, after: after ?? "" },
      { method: "post", action: "/app/orders/customers" },
    );
  };

  // The guidance page for a refused store must not leave the dialog open.
  useEffect(() => {
    const current = modal.current;
    return () => current?.hideOverlay?.();
  }, []);

  // Each opening starts from the confirmed customer. The first one lists
  // the customers orders can be made for.
  const opened = useRef(0);
  const confirmedRef = useRef(confirmed);
  confirmedRef.current = confirmed;
  useEffect(() => {
    if (!openSignal || openSignal === opened.current) return;
    const first = opened.current === 0;
    opened.current = openSignal;
    setPending(confirmedRef.current);
    setCandidate(null);
    setRegistered(null);
    setRegistrationError(null);
    if (first) run.current("", "target");
  }, [openSignal]);

  const data = search.data;
  useEffect(() => {
    if (!data || search.state !== "idle" || !request.current) return;
    const answered = request.current;
    request.current = null;
    setResults((current) => receiveCustomerResults(current, answered, data));
  }, [data, search.state]);
  // More of the shown results: of the search that was run, whatever the
  // conditions being edited.
  const moreCursor = nextCustomerCursor(results, searching);
  // The conditions being edited differ from those of the shown results.
  const edited =
    !!results && (results.term !== term.trim() || results.filter !== filter);
  const runSearch = () => run.current(term.trim(), filter);
  const runSearchRef = useRef(runSearch);
  runSearchRef.current = runSearch;
  // Enter in the field searches, but not while a Japanese word is being
  // converted. The field's types have no key events, so the listener is
  // added to the element; key events of its inner input reach it.
  const searchField = useRef<HTMLElementTagNameMap["s-search-field"]>(null);
  useEffect(() => {
    const field = searchField.current;
    if (!field) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter" && !event.isComposing) runSearchRef.current();
    };
    field.addEventListener("keydown", onKeyDown);
    return () => field.removeEventListener("keydown", onKeyDown);
  }, [candidate]);

  const registration = useStoreFetcher<RegistrationAnswer>();
  const registering = registration.state !== "idle";
  // The customer of the registration waiting for its answer.
  const submitted = useRef<OrderCustomer | null>(null);
  const registrationData = registration.data;
  useEffect(() => {
    if (!registrationData || registration.state !== "idle") return;
    const customer = submitted.current;
    submitted.current = null;
    if (!customer) return;
    if (registrationData.tone !== "success") {
      setRegistrationError(registrationData.message);
      return;
    }
    // Registered: the customer can be chosen, and is chosen now.
    setResults((current) =>
      current
        ? {
            ...current,
            customers: markRegistered(current.customers, customer.id),
          }
        : current,
    );
    setPending({ ...customer, kind: "registered", selectable: true });
    setCandidate(null);
    setRegistered(customer.id);
  }, [registrationData, registration.state]);

  const startRegistration = (customer: OrderCustomer | null) => {
    setRegistrationError(null);
    setRegistered(null);
    setCandidate(customer);
  };
  const register = () => {
    if (!candidate) return;
    submitted.current = candidate;
    setRegistrationError(null);
    void registration.submit(
      { intent: "register", customerId: candidate.id, confirmed: "true" },
      { method: "post", action: "/app/test-customers" },
    );
  };

  const choose = () => {
    if (!pending) return;
    onChoose(pending);
    modal.current?.hideOverlay?.();
  };

  const customers = results?.customers ?? [];

  return (
    <s-modal
      ref={modal}
      id={chooseCustomerModalId}
      heading={candidate ? "テスト用の顧客として登録" : "テスト顧客を選択"}
      size="large"
    >
      {candidate ? (
        <s-stack gap="base">
          {registrationError && (
            <s-banner tone="critical">{registrationError}</s-banner>
          )}
          <FormRows>
            <ConditionRow label="対象ストア">{shop}</ConditionRow>
            <ConditionRow label="顧客">{candidate.name}</ConditionRow>
            <ConditionRow label="メールアドレス">
              {candidate.email ?? "—"}
            </ConditionRow>
          </FormRows>
          <s-banner tone="warning">{registrationNotice}</s-banner>
          <s-paragraph>
            登録すると、注文生成でこの顧客を指定できます。登録した顧客は、指定した場合だけ使われ、自動の顧客選択には含まれません。氏名・メールアドレス・住所はアプリに保存しません。登録は「テスト顧客の登録」で確認・解除できます。
          </s-paragraph>
        </s-stack>
      ) : (
        <s-stack gap="base">
          <s-box
            padding="base"
            border="base"
            borderRadius="base"
            background="subdued"
          >
            <s-stack gap="base">
              <s-heading>検索条件</s-heading>
              <s-search-field
                label="氏名・メールアドレス"
                placeholder="氏名・メールアドレス"
                value={term}
                onInput={(event) => setTerm(event.currentTarget.value)}
                ref={searchField}
              />
              <s-stack gap="small-200">
                <s-text type="strong">検索対象</s-text>
                <s-stack direction="inline" gap="small-200">
                  {customerFilters.map((value) => (
                    <s-clickable-chip
                      key={value}
                      color={value === filter ? "strong" : "base"}
                      accessibilityLabel={`検索対象: ${customerFilterLabels[value]}${value === filter ? "（選択中）" : ""}`}
                      onClick={() => setFilter(value)}
                    >
                      {value === filter && (
                        <s-icon slot="graphic" type="check" />
                      )}
                      {customerFilterLabels[value]}
                    </s-clickable-chip>
                  ))}
                </s-stack>
                <s-text color="subdued">{filterDescriptions[filter]}</s-text>
              </s-stack>
              <s-stack direction="inline">
                <s-button
                  icon="search"
                  loading={searching}
                  disabled={searching}
                  onClick={runSearch}
                >
                  検索
                </s-button>
              </s-stack>
            </s-stack>
          </s-box>
          <s-text color="subdued">
            テスト注文の生成にはテスト顧客が必要です。テスト顧客は、このアプリで生成した顧客（生成済み）と、テスト用に登録した既存顧客（登録済み）です。通常顧客（未登録の既存顧客）も、「通常顧客」で検索してテスト顧客に登録できます。
          </s-text>
          <s-divider />
          <s-heading>検索結果</s-heading>
          <div aria-live="polite">
            {searching && !results && <s-spinner accessibilityLabel="検索中" />}
            {results?.message && (
              <s-banner tone="critical">{results.message}</s-banner>
            )}
            {registered && (
              <s-banner tone="success">
                テスト用の顧客として登録し、選択しました。「選択する」で確定してください。
              </s-banner>
            )}
            {results && !results.message && (
              <s-text color="subdued">
                {`検索対象「${customerFilterLabels[results.filter]}」・${results.term ? `「${results.term}」` : "検索語なし"}の結果を${customers.length}人表示しています。`}
                {results.nextCursor && "続きは「さらに表示」で読み込みます。"}
                {edited &&
                  "検索条件が変更されています。「検索」で結果を更新します。"}
              </s-text>
            )}
            {results && !results.message && customers.length === 0 && (
              <s-paragraph>
                {results.filter === "target"
                  ? "該当するテスト顧客がいません。顧客生成でテスト顧客を作成するか、検索対象を「通常顧客」にして検索し、既存顧客をテスト顧客に登録してください。"
                  : results.nextCursor
                    ? "読み込んだ範囲に該当する顧客がいません。続きは「さらに表示」で読み込みます。"
                    : results.filter === "normal"
                      ? "該当する通常顧客がいません。"
                      : "該当する顧客がいません。"}
              </s-paragraph>
            )}
          </div>
          {customers.length > 0 && (
            <s-table loading={searching}>
              <s-table-header-row>
                <s-table-header listSlot="primary">氏名</s-table-header>
                <s-table-header listSlot="labeled">
                  メールアドレス
                </s-table-header>
                <s-table-header listSlot="secondary">テスト顧客</s-table-header>
                <s-table-header>操作</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {customers.map((customer) => (
                  <s-table-row key={customer.id}>
                    <s-table-cell>
                      {/* One radio a row, all bound to the one choice. */}
                      <s-choice-list
                        label={`${customer.name}を選択`}
                        labelAccessibilityVisibility="exclusive"
                        values={
                          pending?.id === customer.id ? [customer.id] : []
                        }
                        disabled={searching}
                        onChange={(event) => {
                          if (
                            customer.selectable &&
                            event.currentTarget.values[0] === customer.id
                          )
                            setPending(customer);
                        }}
                      >
                        <s-choice
                          value={customer.id}
                          disabled={!customer.selectable}
                        >
                          {customer.name}
                          {!customer.selectable && (
                            <s-text slot="details">
                              {customer.kind === "unregistered"
                                ? "テスト顧客ではないため選択できません"
                                : "住所の登録が完了していないなどの理由で、注文生成に使えません"}
                            </s-text>
                          )}
                        </s-choice>
                      </s-choice-list>
                    </s-table-cell>
                    <s-table-cell>{customer.email ?? "—"}</s-table-cell>
                    <s-table-cell>
                      <CustomerKindBadge kind={customer.kind} />
                    </s-table-cell>
                    <s-table-cell>
                      {customer.kind === "unregistered" ? (
                        <s-button
                          accessibilityLabel={`${customer.name}をテスト顧客に登録`}
                          onClick={() => startRegistration(customer)}
                        >
                          テスト顧客に登録
                        </s-button>
                      ) : (
                        "—"
                      )}
                    </s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          )}
          {results?.nextCursor && !results.message && (
            <s-stack direction="inline" justifyContent="center">
              <s-button
                loading={searching}
                disabled={!moreCursor}
                onClick={() => {
                  // The search that was run, never the conditions being
                  // edited.
                  if (moreCursor)
                    run.current(results.term, results.filter, moreCursor);
                }}
              >
                さらに表示
              </s-button>
            </s-stack>
          )}
          <s-divider />
          <s-stack gap="small-200">
            <s-text type="strong">選択中の顧客</s-text>
            {pending ? (
              <CustomerSummary customer={pending} />
            ) : (
              <s-text color="subdued">未選択（{autoCustomerLabel}）</s-text>
            )}
          </s-stack>
        </s-stack>
      )}
      {candidate ? (
        <>
          <s-button
            slot="primary-action"
            variant="primary"
            loading={registering}
            disabled={registering}
            onClick={register}
          >
            確認して登録
          </s-button>
          <s-button
            slot="secondary-actions"
            disabled={registering}
            onClick={() => startRegistration(null)}
          >
            戻る
          </s-button>
        </>
      ) : (
        <>
          <s-button
            slot="primary-action"
            variant="primary"
            disabled={!pending}
            onClick={choose}
          >
            選択する
          </s-button>
          <s-button
            slot="secondary-actions"
            commandFor={chooseCustomerModalId}
            command="--hide"
          >
            キャンセル
          </s-button>
        </>
      )}
    </s-modal>
  );
}
