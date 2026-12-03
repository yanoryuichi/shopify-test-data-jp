import type { ActionFunctionArgs } from "react-router";

import { checkDevelopmentStore } from "./services/shopify/development-store.server";
import { authenticate } from "./shopify.server";

type AdminContext = Awaited<ReturnType<typeof authenticate.admin>>;

export function developmentStoreAction<Result>(
  execute: (args: ActionFunctionArgs, context: AdminContext) => Result,
) {
  return async (args: ActionFunctionArgs) => {
    const context = await authenticate.admin(args.request);
    const access = await checkDevelopmentStore(context.admin);

    if (access === "denied") {
      return Response.json(
        { message: "生成・削除は開発ストアでのみ実行できます。" },
        { status: 403 },
      );
    }

    if (access === "unknown") {
      return Response.json(
        {
          message:
            "開発ストアか確認できませんでした。しばらくしてから再度お試しください。",
        },
        { status: 503 },
      );
    }

    return execute(args, context);
  };
}

export const action = developmentStoreAction(() =>
  Response.json({ message: "この機能は準備中です。" }, { status: 501 }),
);
