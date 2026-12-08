import * as v from "valibot";

import type { OrderAttribute } from "./db/schema";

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

/** What is copied from a source order until the user changes it. */
export const defaultInheritance = {
  attributes: true,
  note: true,
  tags: false,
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
