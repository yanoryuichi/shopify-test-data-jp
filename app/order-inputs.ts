import * as v from "valibot";

import type { OrderAttribute, OrderMetafield } from "./db/schema";

/** Shopify's limit for `Order.note`. */
export const orderNoteMaxLength = 5000;
// Shopify documents no limits for additional details, so the app keeps its
// own to bound what a job stores. Shopify may still reject smaller values.
export const orderAttributesMax = 50;
export const orderAttributeKeyMaxLength = 255;
export const orderAttributeValueMaxLength = 5000;

export const orderNoteSchema = v.pipe(
  v.string(),
  v.maxLength(orderNoteMaxLength),
);

export type AttributeProblem =
  "blank" | "duplicate" | "key_length" | "value_length";

/** Problems of each row, by index. Keys are compared after trimming. */
export function attributeProblems(attributes: OrderAttribute[]) {
  const counts = new Map<string, number>();
  for (const { key } of attributes) {
    const trimmed = key.trim();
    counts.set(trimmed, (counts.get(trimmed) ?? 0) + 1);
  }
  return attributes.map(({ key, value }): AttributeProblem | null => {
    const trimmed = key.trim();
    if (!trimmed) return "blank";
    if ((counts.get(trimmed) ?? 0) > 1) return "duplicate";
    if (trimmed.length > orderAttributeKeyMaxLength) return "key_length";
    if (value.length > orderAttributeValueMaxLength) return "value_length";
    return null;
  });
}

/** The final list to create orders with; empty values are kept. */
export const orderAttributesSchema = v.pipe(
  v.array(v.object({ key: v.string(), value: v.string() })),
  v.maxLength(orderAttributesMax),
  v.check((attributes) => attributeProblems(attributes).every((p) => !p)),
  v.transform((attributes) =>
    attributes.map(({ key, value }) => ({ key: key.trim(), value })),
  ),
);

/**
 * Tags this app uses to find and delete its own orders: `testdata-jp` and the
 * per-order tags. Copying them would tie the new order to another run.
 */
export function isManagementTag(tag: string) {
  const lower = tag.trim().toLowerCase();
  return (
    lower === "testdata-jp" ||
    lower.startsWith("testdata-jp-") ||
    lower.startsWith("tdjp-")
  );
}

/** Splits the source tags into those copied and those never copied. */
export function inheritableTags(tags: string[]) {
  return {
    tags: tags.filter((tag) => !isManagementTag(tag)),
    excluded: tags.filter(isManagementTag),
  };
}

/** Metafields read from a source order in one request. */
export const sourceMetafieldsMax = 250;

export type MetafieldExclusion = "other_app" | "reference" | "too_many";

// References to people, companies and orders could tie a test order to a
// real buyer, or to the source and other real orders.
const excludedReferenceTypes = new Set(
  ["customer_reference", "company_reference", "order_reference"].flatMap(
    (type) => [type, `list.${type}`],
  ),
);

/** Why a metafield of a source order is never copied, or null. */
export function metafieldExclusion({
  namespace,
  type,
}: Pick<OrderMetafield, "namespace" | "type">): MetafieldExclusion | null {
  // Namespaces reserved for one app, this one included, come back resolved.
  if (namespace.startsWith("app--")) return "other_app";
  if (excludedReferenceTypes.has(type)) return "reference";
  return null;
}

/**
 * Splits the source metafields into those copied and those never copied.
 * When there are more than one request reads, none is copied.
 */
export function inheritableMetafields(
  metafields: OrderMetafield[],
  hasMore: boolean,
) {
  const copied: OrderMetafield[] = [];
  const excluded: (Pick<OrderMetafield, "namespace" | "key"> & {
    reason: MetafieldExclusion;
  })[] = [];
  for (const metafield of metafields) {
    const { namespace, key } = metafield;
    const reason = hasMore ? "too_many" : metafieldExclusion(metafield);
    if (reason) excluded.push({ namespace, key, reason });
    else copied.push(metafield);
  }
  return { metafields: copied, excluded };
}

/** Types whose copied value can be edited; the others are copied as read. */
export const editableMetafieldTypes = [
  "single_line_text_field",
  "multi_line_text_field",
  "number_integer",
  "number_decimal",
  "boolean",
  "date",
  "date_time",
  "json",
  "list.single_line_text_field",
  "list.number_integer",
  "list.number_decimal",
  "list.date",
  "list.date_time",
] as const;

export type EditableMetafieldType = (typeof editableMetafieldTypes)[number];

export function isEditableMetafieldType(
  type: string,
): type is EditableMetafieldType {
  return (editableMetafieldTypes as readonly string[]).includes(type);
}

// Shopify's limits: 128KB for `json`, 65,536 characters for most others.
export const metafieldJsonMaxBytes = 128 * 1024;
export const metafieldValueMaxLength = 65536;

export type MetafieldValueProblem = "blank" | "format" | "length";

const integerLimit = 9007199254740991n;

function isCalendarDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function isDateTime(value: string) {
  const match =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):(\d{2}))?$/.exec(
      value,
    );
  if (!match || !isCalendarDate(match[1])) return false;
  const [hour, minute, second = "0", offsetHour = "0", offsetMinute = "0"] =
    match.slice(2);
  return (
    Number(hour) < 24 &&
    Number(minute) < 60 &&
    Number(second) < 60 &&
    Number(offsetHour) < 24 &&
    Number(offsetMinute) < 60
  );
}

function parsesAsJson(value: string) {
  try {
    return { value: JSON.parse(value) as unknown };
  } catch {
    return null;
  }
}

/** What is wrong with an entered value of an editable type, or null. */
export function metafieldValueProblem(
  type: EditableMetafieldType,
  value: string,
): MetafieldValueProblem | null {
  if (!value.trim()) return "blank";
  if (
    type === "json"
      ? new TextEncoder().encode(value).length > metafieldJsonMaxBytes
      : value.length > metafieldValueMaxLength
  )
    return "length";
  switch (type) {
    case "single_line_text_field":
      // LF, CR and CRLF are refused; only multi-line text may break lines.
      return /[\r\n]/.test(value) ? "format" : null;
    case "multi_line_text_field":
      return null;
    case "number_integer":
      return /^[+-]?\d+$/.test(value) &&
        BigInt(value) <= integerLimit &&
        BigInt(value) >= -integerLimit
        ? null
        : "format";
    case "number_decimal":
      return /^[+-]?\d{1,13}(\.\d{1,9})?$/.test(value) ? null : "format";
    case "boolean":
      return value === "true" || value === "false" ? null : "format";
    case "date":
      return isCalendarDate(value) ? null : "format";
    case "date_time":
      return isDateTime(value) ? null : "format";
    case "json":
      return parsesAsJson(value) ? null : "format";
    default:
      // Lists: Shopify checks the items against the definition.
      return Array.isArray(parsesAsJson(value)?.value) ? null : "format";
  }
}

/**
 * Checks a metafield to copy against the one read from the source order. An
 * unchanged value is Shopify's own and is not checked again.
 */
export function copiedMetafieldProblem(
  source: OrderMetafield,
  value: string,
): MetafieldValueProblem | "read_only" | null {
  if (value === source.value) return null;
  if (!isEditableMetafieldType(source.type)) return "read_only";
  return metafieldValueProblem(source.type, value);
}

/**
 * Checks the final list of metafields to copy, as the user confirmed it,
 * against those the source order offers now. Metafields may be left out and
 * values of editable types changed; nothing else may differ.
 */
export function confirmMetafields(
  source: OrderMetafield[],
  confirmed: OrderMetafield[],
):
  | { metafields: OrderMetafield[]; problem?: never }
  | { problem: "changed" | "invalid" } {
  const seen = new Set<string>();
  let changed = false;
  for (const { namespace, key, type, value } of confirmed) {
    const id = JSON.stringify([namespace, key]);
    if (seen.has(id)) return { problem: "invalid" };
    seen.add(id);
    const read = source.find(
      (metafield) => metafield.namespace === namespace && metafield.key === key,
    );
    if (!read || read.type !== type) {
      changed = true;
      continue;
    }
    const problem = copiedMetafieldProblem(read, value);
    if (problem === "read_only") changed = true;
    else if (problem) return { problem: "invalid" };
  }
  if (changed) return { problem: "changed" };
  return {
    metafields: confirmed.map(({ namespace, key, type, value }) => ({
      namespace,
      key,
      type,
      value,
    })),
  };
}

/** Characters of a metafield value shown before it is shortened. */
export const metafieldPreviewLength = 100;

/** One line of a metafield value for the screen, shortened when long. */
export function previewMetafieldValue(value: string) {
  const characters = Array.from(value.replace(/\s+/g, " ").trim());
  return characters.length > metafieldPreviewLength
    ? `${characters.slice(0, metafieldPreviewLength).join("")}…`
    : characters.join("");
}

/** What is copied from a source order until the user changes it. */
export const defaultInheritance = {
  attributes: true,
  note: true,
  tags: false,
  metafields: false,
} as const;

export type Inheritance = {
  -readonly [K in keyof typeof defaultInheritance]: boolean;
};

/**
 * The inputs for a newly chosen source order. Choices made for an earlier
 * source are dropped, so that tags are never copied unless chosen again.
 */
export function initialDuplicateInputs(source: {
  attributes: OrderAttribute[];
  note: string;
}) {
  const inherit: Inheritance = { ...defaultInheritance };
  return {
    inherit,
    attributes: inherit.attributes ? source.attributes : [],
    note: inherit.note ? source.note : "",
  };
}
