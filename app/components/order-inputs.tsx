import { useRef } from "react";

import type { OrderAttribute, OrderMetafield } from "../db/schema";
import {
  attributeProblems,
  orderAttributeKeyMaxLength,
  orderAttributesMax,
  orderAttributeValueMaxLength,
  orderNoteMaxLength,
  previewMetafieldValue,
  sourceMetafieldsMax,
  type AttributeProblem,
  type MetafieldExclusion,
} from "../order-inputs";

export type AttributeRow = OrderAttribute & { id: number };

const problemMessages: Record<AttributeProblem, string> = {
  blank: "項目名を入力してください。",
  duplicate: "同じ項目名があります。項目名を変えるか、行を削除してください。",
  key_length: `項目名は${orderAttributeKeyMaxLength}文字以内で入力してください。`,
  value_length: `値は${orderAttributeValueMaxLength}文字以内で入力してください。`,
};

/** Gives rows stable React keys; the counter lives as long as the form. */
export function useAttributeRows() {
  const next = useRef(0);
  return (attributes: OrderAttribute[]): AttributeRow[] =>
    attributes.map(({ key, value }) => ({ id: next.current++, key, value }));
}

/** True when the rows can be submitted as they are. */
export function attributesReady(rows: AttributeRow[]) {
  return (
    rows.length <= orderAttributesMax &&
    attributeProblems(rows).every((problem) => !problem)
  );
}

export function AttributeEditor({
  rows,
  onChange,
  makeRows,
  disabled,
}: {
  rows: AttributeRow[];
  onChange: (rows: AttributeRow[]) => void;
  makeRows: (attributes: OrderAttribute[]) => AttributeRow[];
  disabled: boolean;
}) {
  const problems = attributeProblems(rows);
  const update = (id: number, change: Partial<OrderAttribute>) =>
    onChange(rows.map((row) => (row.id === id ? { ...row, ...change } : row)));
  return (
    <s-stack gap="small-200">
      <s-heading>追加の詳細</s-heading>
      <s-paragraph>
        Shopify管理画面の「追加の詳細」に表示される項目です。生成する全件に同じ内容を設定します。値は空欄にできます。
      </s-paragraph>
      {rows.map((row, index) => (
        <s-grid key={row.id} gridTemplateColumns="1fr 1fr auto" gap="base">
          <s-text-field
            label={`項目名 ${index + 1}`}
            value={row.key}
            disabled={disabled}
            error={
              problems[index] ? problemMessages[problems[index]] : undefined
            }
            onInput={(event) =>
              update(row.id, { key: event.currentTarget.value })
            }
          />
          <s-text-field
            label={`値 ${index + 1}`}
            value={row.value}
            disabled={disabled}
            onInput={(event) =>
              update(row.id, { value: event.currentTarget.value })
            }
          />
          <s-button
            type="button"
            tone="critical"
            disabled={disabled}
            accessibilityLabel={`${index + 1}行目の追加の詳細を削除`}
            onClick={() => onChange(rows.filter(({ id }) => id !== row.id))}
          >
            削除
          </s-button>
        </s-grid>
      ))}
      {rows.length > orderAttributesMax && (
        <s-banner tone="critical">
          追加の詳細は{orderAttributesMax}件までです。
        </s-banner>
      )}
      <s-button
        type="button"
        disabled={disabled || rows.length >= orderAttributesMax}
        onClick={() =>
          onChange([...rows, ...makeRows([{ key: "", value: "" }])])
        }
      >
        項目を追加
      </s-button>
    </s-stack>
  );
}

export function NoteField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  return (
    <s-text-area
      label="注文メモ"
      details={`空欄の場合は注文メモなしで作成します。${orderNoteMaxLength}文字まで入力できます。生成する全件に同じ内容を設定します。`}
      value={value}
      rows={3}
      maxLength={orderNoteMaxLength}
      disabled={disabled}
      error={
        value.length > orderNoteMaxLength
          ? `注文メモは${orderNoteMaxLength}文字以内で入力してください。`
          : undefined
      }
      onInput={(event) => onChange(event.currentTarget.value)}
    />
  );
}

export function AttributeList({
  attributes,
}: {
  attributes: OrderAttribute[];
}) {
  return (
    <s-unordered-list>
      {attributes.map(({ key, value }, index) => (
        <s-list-item key={index}>
          {key}: {value || "（空欄）"}
        </s-list-item>
      ))}
    </s-unordered-list>
  );
}

/** Metafields to copy, with long values shortened. */
export function MetafieldList({
  metafields,
}: {
  metafields: OrderMetafield[];
}) {
  return (
    <s-unordered-list>
      {metafields.map(({ namespace, key, type, value }) => (
        <s-list-item key={`${namespace}.${key}`}>
          {namespace}.{key}（{type}）:{" "}
          {previewMetafieldValue(value) || "（空欄）"}
        </s-list-item>
      ))}
    </s-unordered-list>
  );
}

const exclusionLabels: Record<MetafieldExclusion, string> = {
  other_app: "他のアプリ専用の名前空間",
  reference: "顧客・会社・注文への参照",
  too_many: `${sourceMetafieldsMax}件を超えている`,
};

/** Metafields never copied, by name and reason; values are not shown. */
export function ExcludedMetafields({
  excluded,
  tooMany,
}: {
  excluded: (Pick<OrderMetafield, "namespace" | "key"> & {
    reason: MetafieldExclusion;
  })[];
  tooMany: boolean;
}) {
  if (tooMany)
    return (
      <s-paragraph>
        複製元のメタフィールドが{sourceMetafieldsMax}
        件を超えているため、メタフィールドは引き継げません。
      </s-paragraph>
    );
  if (!excluded.length) return null;
  return (
    <>
      <s-paragraph>引き継がないメタフィールド</s-paragraph>
      <s-unordered-list>
        {excluded.map(({ namespace, key, reason }) => (
          <s-list-item key={`${namespace}.${key}`}>
            {namespace}.{key}（{exclusionLabels[reason]}のため）
          </s-list-item>
        ))}
      </s-unordered-list>
    </>
  );
}

/** Shows a note with its line breaks, which plain text would collapse. */
export function NoteText({ note }: { note: string }) {
  return (
    <s-box padding="small" background="subdued" borderRadius="base">
      <s-stack gap="none">
        {note.split("\n").map((line, index) => (
          <s-text key={index}>{line || "\u00a0"}</s-text>
        ))}
      </s-stack>
    </s-box>
  );
}
