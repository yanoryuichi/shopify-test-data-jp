import { useRef } from "react";

import type { OrderAttribute, OrderMetafield } from "../db/schema";
import {
  attributeProblems,
  copiedMetafieldProblem,
  isEditableMetafieldType,
  metafieldJsonMaxBytes,
  metafieldValueMaxLength,
  orderAttributeKeyMaxLength,
  orderAttributesMax,
  orderAttributeValueMaxLength,
  orderNoteMaxLength,
  previewMetafieldValue,
  sourceMetafieldsMax,
  type AttributeProblem,
  type EditableMetafieldType,
  type MetafieldExclusion,
  type MetafieldValueProblem,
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

// The name, the value and the delete button, also on narrow screens, so that
// the column names above the rows stay right.
const attributeColumns = "2fr 3fr auto";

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
      <s-paragraph>
        Shopify管理画面の「追加の詳細」に表示される項目です。生成する全件に同じ内容を設定します。値は空欄にできます。
      </s-paragraph>
      {rows.length > 0 && (
        // Visible names of the columns. Each field keeps its own label for
        // assistive technology, so that an error under a field does not
        // move the other fields of its row.
        <s-grid gridTemplateColumns={attributeColumns} gap="base">
          <s-text type="strong" accessibilityVisibility="hidden">
            項目名
          </s-text>
          <s-text type="strong" accessibilityVisibility="hidden">
            値
          </s-text>
        </s-grid>
      )}
      {rows.map((row, index) => (
        <s-grid
          key={row.id}
          gridTemplateColumns={attributeColumns}
          gap="base"
          alignItems="start"
        >
          <s-text-field
            label={`項目名 ${index + 1}`}
            labelAccessibilityVisibility="exclusive"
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
            labelAccessibilityVisibility="exclusive"
            value={row.value}
            disabled={disabled}
            onInput={(event) =>
              update(row.id, { value: event.currentTarget.value })
            }
          />
          <s-button
            type="button"
            tone="critical"
            icon="delete"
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
        icon="plus"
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
      labelAccessibilityVisibility="exclusive"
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
  metafields: (OrderMetafield & { edited?: boolean })[];
}) {
  return (
    <s-unordered-list>
      {metafields.map(({ namespace, key, type, value, edited }) => (
        <s-list-item key={`${namespace}.${key}`}>
          {namespace}.{key}（{type}
          {edited ? "、編集済み" : ""}）:{" "}
          {previewMetafieldValue(value) || "（空欄）"}
        </s-list-item>
      ))}
    </s-unordered-list>
  );
}

/** The value and the choice to leave out, for each source metafield in order. */
export type MetafieldRow = { value: string; excluded: boolean };

export function metafieldRows(metafields: OrderMetafield[]): MetafieldRow[] {
  return metafields.map(({ value }) => ({ value, excluded: false }));
}

/** The final list to create orders with, and those the user left out. */
export function confirmedMetafields(
  metafields: OrderMetafield[],
  rows: MetafieldRow[],
) {
  const copied: (OrderMetafield & { edited: boolean })[] = [];
  const excluded: OrderMetafield[] = [];
  metafields.forEach((metafield, index) => {
    const row = rows[index] ?? { value: metafield.value, excluded: false };
    if (row.excluded) excluded.push(metafield);
    else
      copied.push({
        ...metafield,
        value: row.value,
        edited: row.value !== metafield.value,
      });
  });
  return { copied, excluded };
}

/** True when every metafield to copy has a valid value. */
export function metafieldsReady(
  metafields: OrderMetafield[],
  rows: MetafieldRow[],
) {
  return metafields.every((metafield, index) => {
    const row = rows[index];
    return (
      !row || row.excluded || !copiedMetafieldProblem(metafield, row.value)
    );
  });
}

// Shown after the type name, e.g. `json（例: {"key": "value"}）`.
const valueHints: Partial<Record<EditableMetafieldType, string>> = {
  number_integer: "整数。例: 10",
  number_decimal: "小数部9桁までの数値。例: 10.4",
  date: "YYYY-MM-DD。例: 2026-12-24",
  date_time:
    "YYYY-MM-DDTHH:MM:SS。例: 2026-12-24T12:30:00。タイムゾーンを省略するとGMT",
  json: '例: {"key": "value"}',
  "list.single_line_text_field": 'JSONの配列。例: ["値1", "値2"]',
  "list.number_integer": 'JSONの配列。例: ["10", "20"]',
  "list.number_decimal": 'JSONの配列。例: ["10.4", "20.5"]',
  "list.date": 'JSONの配列。例: ["2026-12-24", "2026-12-25"]',
  "list.date_time": 'JSONの配列。例: ["2026-12-24T12:30:00"]',
};

const formatMessages: Record<EditableMetafieldType, string> = {
  single_line_text_field: "改行を含めずに1行で入力してください。",
  multi_line_text_field: "値を入力してください。",
  number_integer: "整数を入力してください（±9,007,199,254,740,991の範囲）。",
  number_decimal: "数値を入力してください（整数部13桁・小数部9桁まで）。",
  boolean: "true または false を選んでください。",
  date: "日付をYYYY-MM-DDの形式で入力してください。",
  date_time: "日時をYYYY-MM-DDTHH:MM:SSの形式で入力してください。",
  json: "有効なJSONを入力してください。",
  "list.single_line_text_field": "JSONの配列を入力してください。",
  "list.number_integer": "JSONの配列を入力してください。",
  "list.number_decimal": "JSONの配列を入力してください。",
  "list.date": "JSONの配列を入力してください。",
  "list.date_time": "JSONの配列を入力してください。",
};

function valueMessage(
  type: EditableMetafieldType,
  problem: MetafieldValueProblem,
) {
  if (problem === "blank")
    return "値を入力してください。引き継がない場合は「引き継がない」を選んでください。";
  if (problem === "length")
    return type === "json"
      ? `${metafieldJsonMaxBytes / 1024}KB以内で入力してください。`
      : `${metafieldValueMaxLength.toLocaleString("ja-JP")}文字以内で入力してください。`;
  return formatMessages[type];
}

function MetafieldValueInput({
  metafield,
  value,
  onChange,
  disabled,
}: {
  metafield: OrderMetafield;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const { namespace, key, type } = metafield;
  const label = `${namespace}.${key}`;
  if (!isEditableMetafieldType(type))
    return (
      <s-stack gap="none">
        <s-text type="strong">{label}</s-text>
        <s-text color="subdued">
          {type}。この型は編集できません。複製元の値をそのまま引き継ぎます。
        </s-text>
        <s-text>{previewMetafieldValue(value) || "（空欄）"}</s-text>
      </s-stack>
    );
  const problem = copiedMetafieldProblem(metafield, value);
  const error =
    problem && problem !== "read_only"
      ? valueMessage(type, problem)
      : undefined;
  const details = valueHints[type] ? `${type}（${valueHints[type]}）` : type;
  if (type === "boolean")
    return (
      <s-select
        label={label}
        details={details}
        value={value}
        disabled={disabled}
        error={error}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        <s-option value="true">true</s-option>
        <s-option value="false">false</s-option>
      </s-select>
    );
  if (
    type === "multi_line_text_field" ||
    type === "json" ||
    type.startsWith("list.")
  )
    return (
      <s-text-area
        label={label}
        details={details}
        value={value}
        rows={3}
        disabled={disabled}
        error={error}
        onInput={(event) => onChange(event.currentTarget.value)}
      />
    );
  return (
    <s-text-field
      label={label}
      details={details}
      value={value}
      disabled={disabled}
      error={error}
      onInput={(event) => onChange(event.currentTarget.value)}
    />
  );
}

/** Edits the values of the metafields to copy, or leaves some out. */
export function MetafieldEditor({
  metafields,
  rows,
  onChange,
  disabled,
}: {
  metafields: OrderMetafield[];
  rows: MetafieldRow[];
  onChange: (rows: MetafieldRow[]) => void;
  disabled: boolean;
}) {
  const update = (index: number, change: Partial<MetafieldRow>) =>
    onChange(
      metafields.map((metafield, i) => {
        const row = rows[i] ?? { value: metafield.value, excluded: false };
        return i === index ? { ...row, ...change } : row;
      }),
    );
  return (
    <s-stack gap="small-200">
      <s-paragraph>
        値を編集すると、生成する全件に編集後の値を設定します。名前空間・キー・型は変更できません。引き継がない場合は「引き継がない」を選んでください（複製元の注文は変更しません）。
      </s-paragraph>
      {metafields.map((metafield, index) => {
        const row = rows[index] ?? { value: metafield.value, excluded: false };
        const label = `${metafield.namespace}.${metafield.key}`;
        return (
          <s-box key={label} padding="small" border="base" borderRadius="base">
            <s-stack gap="small-200">
              {row.excluded ? (
                <s-stack gap="none">
                  <s-text type="strong">{label}</s-text>
                  <s-text color="subdued">
                    {metafield.type}。引き継ぎません。
                  </s-text>
                </s-stack>
              ) : (
                <MetafieldValueInput
                  metafield={metafield}
                  value={row.value}
                  disabled={disabled}
                  onChange={(value) => update(index, { value })}
                />
              )}
              <s-stack direction="inline" gap="base">
                <s-checkbox
                  label="引き継がない"
                  accessibilityLabel={`${label}を引き継がない`}
                  checked={row.excluded}
                  disabled={disabled}
                  onChange={(event) =>
                    update(index, { excluded: event.currentTarget.checked })
                  }
                />
                {!row.excluded && row.value !== metafield.value && (
                  <s-button
                    type="button"
                    variant="tertiary"
                    disabled={disabled}
                    accessibilityLabel={`${label}を複製元の値に戻す`}
                    onClick={() => update(index, { value: metafield.value })}
                  >
                    複製元の値に戻す
                  </s-button>
                )}
              </s-stack>
            </s-stack>
          </s-box>
        );
      })}
    </s-stack>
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
