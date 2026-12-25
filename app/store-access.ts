import * as v from "valibot";

/** Why a page of the app is not shown for a store. */
const storeAccessErrorSchema = v.object({
  storeAccess: v.picklist(["denied", "unknown"]),
});
export type StoreAccessError = v.InferOutput<typeof storeAccessErrorSchema>;

export const storeAccessStatus = { denied: 403, unknown: 503 } as const;

export const unknownStoreMessage =
  "開発ストアか確認できませんでした。しばらくしてから再度お試しください。";
export const storeReadMessages = {
  denied: "このアプリは開発ストア専用のため、データを表示できません。",
  unknown: unknownStoreMessage,
} as const;

/** Reads the reason from the data of a thrown route error, if it is one. */
export function parseStoreAccessError(data: unknown) {
  const result = v.safeParse(storeAccessErrorSchema, data);
  return result.success ? result.output.storeAccess : null;
}
