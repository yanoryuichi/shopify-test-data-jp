import type { OrderShippingLine } from "../db/schema";
import { formatJstLabel } from "../order-processed-at";
import { formatPrice } from "../order-products";
import type { RunConditions } from "../services/run-details.server";
import { AttributeList, NoteText } from "./order-inputs";
import { ChosenLinesTable } from "./order-products";
import { ConditionRow, FormRows } from "./run-view";

export const shippingAddressLabels = {
  customer: "テスト顧客の住所",
  generated: "注文ごとに架空の住所を生成（テスト用・配送不可）",
} as const;

export { formatPrice };

export const formatShippingLine = ({
  title,
  amount,
  currencyCode,
}: OrderShippingLine) =>
  `${title}（${formatPrice(amount, currencyCode)}、ストア設定の料金）`;

/** How customer emails were made. Runs that did not record it are unknown. */
export const emailSourceLabels = {
  example: "example.com（既定）",
  alias: "Gmail・Outlook.comの別名",
} as const;

type OrderConditions = Extract<RunConditions, { kind: "orders" }>;

/** Whether the default addresses replaced by generated ones were set back. */
function RestoreState({ conditions }: { conditions: OrderConditions }) {
  const { addressRestorePending, addressNotRestorable } = conditions;
  return (
    <s-stack gap="small-200">
      {addressRestorePending && (
        <s-text>
          元に戻す処理が未完了（実行の最後に戻します。停止した場合は処理の再開で再試行します）
        </s-text>
      )}
      {addressNotRestorable && (
        <s-text>
          元の既定の住所がない顧客は、生成した住所が既定の住所のまま残っています（元に戻せません）
        </s-text>
      )}
      {!addressRestorePending && !addressNotRestorable && (
        <s-text>元に戻しました（対象がない場合を含む）</s-text>
      )}
    </s-stack>
  );
}

/**
 * The confirmed conditions of a run, read-only. Values the job does not keep,
 * such as the address for email aliases, are not shown.
 */
export function RunConditionRows({
  conditions,
  total,
  shop,
}: {
  conditions: RunConditions | null;
  total: number;
  shop?: string;
}) {
  // Whether there was a value is no longer known once the inputs are erased.
  const none =
    conditions?.kind === "orders" && conditions.customAttributesErased
      ? "なし、または消去済み"
      : "なし";
  return (
    <FormRows>
      {conditions?.kind === "orders" && (
        <ConditionRow label="作成方法">
          {conditions.lineItemSource === "duplicate"
            ? "既存注文の複製"
            : "新規作成"}
        </ConditionRow>
      )}
      {conditions?.kind === "products" ? (
        <>
          <ConditionRow label="商品名">{conditions.title ?? "—"}</ConditionRow>
          <ConditionRow label="価格">
            {conditions.price && conditions.currencyCode
              ? formatPrice(conditions.price, conditions.currencyCode)
              : "—"}
          </ConditionRow>
          <ConditionRow label="通貨">
            {conditions.currencyCode ?? "—"}
          </ConditionRow>
        </>
      ) : (
        <ConditionRow label="件数">{`${total}件`}</ConditionRow>
      )}
      {conditions?.kind === "customers" && (
        <ConditionRow label="メール生成方法">
          {conditions.emailSource
            ? emailSourceLabels[conditions.emailSource]
            : "不明"}
        </ConditionRow>
      )}
      {conditions?.kind === "orders" && (
        <>
          <ConditionRow label="注文日時">
            {conditions.processedAt
              ? `${formatJstLabel(new Date(conditions.processedAt))}（全件同じ日時）`
              : "指定なし（注文生成時の日時）"}
          </ConditionRow>
          <ConditionRow label="テスト顧客">
            {conditions.customerSelected
              ? "指定したテスト顧客"
              : "自動で選択（注文ごとに別の顧客）"}
          </ConditionRow>
          {conditions.lineItemSource === "duplicate" ? (
            <>
              <ConditionRow label="商品構成">
                {`複製元の明細 ${conditions.lineItemCount}件（現在の商品価格）`}
              </ConditionRow>
              <ConditionRow label="引き継いだタグ">
                {conditions.tags.length ? conditions.tags.join(", ") : none}
              </ConditionRow>
              <ConditionRow label="メタフィールド">
                {conditions.metafields.length
                  ? conditions.metafields.join(", ")
                  : none}
              </ConditionRow>
            </>
          ) : (
            <>
              <ConditionRow label="商品構成">
                {conditions.lineItemSource === "selected" ? (
                  <ChosenLinesTable
                    lines={conditions.chosenLines}
                    currencyCode={conditions.currencyCode ?? "JPY"}
                  />
                ) : (
                  "既存の商品1点（自動で選択）"
                )}
              </ConditionRow>
            </>
          )}
          <ConditionRow label="配送先">
            {conditions.shippingAddress
              ? shippingAddressLabels[conditions.shippingAddress]
              : "指定なし"}
          </ConditionRow>
          {conditions.shippingAddress === "generated" && (
            <ConditionRow label="既定の住所">
              <RestoreState conditions={conditions} />
            </ConditionRow>
          )}
          {conditions.lineItemSource !== "duplicate" && (
            <ConditionRow label="配送方法">
              {conditions.shippingLine
                ? formatShippingLine(conditions.shippingLine)
                : "指定なし（送料なし）"}
            </ConditionRow>
          )}
          <ConditionRow label="追加の詳細">
            {conditions.customAttributes.length ? (
              <AttributeList attributes={conditions.customAttributes} />
            ) : (
              none
            )}
          </ConditionRow>
          <ConditionRow label="注文メモ">
            {conditions.note ? <NoteText note={conditions.note} /> : none}
          </ConditionRow>
        </>
      )}
      {shop && <ConditionRow label="対象ストア">{shop}</ConditionRow>}
    </FormRows>
  );
}
