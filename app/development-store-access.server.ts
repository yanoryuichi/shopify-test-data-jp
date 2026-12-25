import {
  data,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
} from "react-router";

import { checkDevelopmentStore } from "./services/shopify/development-store.server";
import { authenticate } from "./shopify.server";
import {
  storeAccessStatus,
  storeReadMessages,
  unknownStoreMessage,
  type StoreAccessError,
} from "./store-access";

type AdminContext = Awaited<ReturnType<typeof authenticate.admin>>;
type RouteArgs = LoaderFunctionArgs | ActionFunctionArgs;

const headers = { "Cache-Control": "private, no-store" };

// The store is checked on every request. A remembered answer could keep
// showing data after a development store becomes a regular one.
async function authenticateStore(request: Request) {
  const context = await authenticate.admin(request);
  return { context, access: await checkDevelopmentStore(context.admin) };
}

/** An action that writes, run only for development stores. */
export function developmentStoreAction<Result>(
  execute: (args: ActionFunctionArgs, context: AdminContext) => Result,
) {
  return async (args: ActionFunctionArgs) => {
    const { context, access } = await authenticateStore(args.request);
    if (access !== "allowed") {
      return Response.json(
        {
          storeAccess: access,
          message:
            access === "denied"
              ? "生成・削除は開発ストアでのみ実行できます。"
              : unknownStoreMessage,
        },
        { status: storeAccessStatus[access] },
      );
    }

    return execute(args, context);
  };
}

/**
 * The loader of a page. Other stores get the error page of the route, which
 * tells that the app is for development stores, instead of any data.
 */
export function developmentStoreLoader<Result>(
  execute: (args: LoaderFunctionArgs, context: AdminContext) => Result,
) {
  return async (args: LoaderFunctionArgs) => {
    const { context, access } = await authenticateStore(args.request);
    if (access !== "allowed") {
      throw data<StoreAccessError>(
        { storeAccess: access },
        { status: storeAccessStatus[access], headers },
      );
    }

    return execute(args, context);
  };
}

/**
 * A loader or action that a page reads through a fetcher. Other stores get
 * the route's own empty answer with a message and the reason. The page shows
 * the guidance page for "denied" (useStoreFetcher), but keeps its unsaved
 * input when the check only failed. The error is not thrown here: one of a
 * fetcher's own route would reach the root, not the page's error boundary.
 */
export function developmentStoreRead<Refused extends object, Result>(
  refuse: (message: string, status: number) => ReturnType<typeof data<Refused>>,
  execute: (args: RouteArgs, context: AdminContext) => Result,
) {
  return async (args: RouteArgs) => {
    const { context, access } = await authenticateStore(args.request);
    if (access !== "allowed") {
      const refused = refuse(
        storeReadMessages[access],
        storeAccessStatus[access],
      );
      return data(
        { ...refused.data, storeAccess: access },
        refused.init ?? undefined,
      );
    }

    return execute(args, context);
  };
}
