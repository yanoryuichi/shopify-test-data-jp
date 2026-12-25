import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createStaticHandler,
  createStaticRouter,
  isRouteErrorResponse,
  StaticRouterProvider,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
} from "react-router";
import { afterAll, beforeEach, expect, test, vi } from "vitest";

import {
  reserveCustomerRun,
  transitionCustomer,
} from "../app/db/generated-customers.server";
import { registerTestCustomer } from "../app/db/test-customers.server";
import { revalidateAfterOwnSubmissions } from "../app/revalidation";
import * as history from "../app/routes/app.history";
import * as testCustomers from "../app/routes/app.test-customers";
import { action as searchTestCustomers } from "../app/routes/app.test-customers_.search";
import { authenticate } from "../app/shopify.server";
import { StoreDeniedError } from "../app/use-store-response";
import { storePlan } from "./development-store";

const sqlite = vi.hoisted(() => ({ close: () => {} }));
// The answer a page's fetchers hold, as after a request from the open page.
const fetcherAnswer = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock("react-router", async (original) => ({
  ...(await original<typeof import("react-router")>()),
  useFetcher: () => ({
    state: "idle",
    data: fetcherAnswer.data,
    submit: () => {},
    load: () => {},
  }),
}));
vi.mock("../app/shopify.server", () => ({ authenticate: { admin: vi.fn() } }));
vi.mock("../app/db.server", async () => {
  const { default: SQLite } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
  const connection = new SQLite(":memory:");
  const db = drizzle(connection);
  migrate(db, { migrationsFolder: "drizzle" });
  sqlite.close = () => connection.close();
  return { default: db };
});
afterAll(() => sqlite.close());

type Handler = (
  args: LoaderFunctionArgs & ActionFunctionArgs,
) => Promise<unknown>;
// Every route below /app, so that a new one without the check fails here.
// The layout (app.tsx) returns no store data and is not included.
const routes = import.meta.glob<{ loader?: Handler; action?: Handler }>(
  "../app/routes/app.*.{ts,tsx}",
  { eager: true },
);
const handlers = Object.entries(routes)
  .filter(([file]) => !file.endsWith("/app.tsx"))
  .flatMap(([file, { loader, action }]) => [
    ...(loader ? [[`${file} loader`, "GET", loader] as const] : []),
    ...(action ? [[`${file} action`, "POST", action] as const] : []),
  ]);

const shop = "read-access.myshopify.com";
const runId = randomUUID();
const customerId = "gid://shopify/Customer/4242";
const [row] = reserveCustomerRun(shop, runId, 1);
transitionCustomer(row, "completed", customerId);
registerTestCustomer(shop, "gid://shopify/Customer/4343");

const graphql = vi.fn<AdminApiContext["graphql"]>();
beforeEach(() => {
  fetcherAnswer.data = undefined;
  vi.resetAllMocks();
  vi.mocked(authenticate.admin).mockResolvedValue({
    admin: { graphql },
    session: { shop },
  } as unknown as Awaited<ReturnType<typeof authenticate.admin>>);
});

/** Runs a handler and reads its status and body, returned or thrown. */
async function call(method: string, handler: Handler) {
  const url = new URL(
    `https://test.example/app?runId=${runId}&kind=customers&labels=1`,
  );
  const request = new Request(url, {
    method,
    ...(method === "POST" && {
      body: new URLSearchParams({
        term: "",
        filter: "all",
        orderNumber: "#1001",
      }),
    }),
  });
  const result = await handler({
    request,
    url,
  } as Parameters<Handler>[0]).catch((thrown: unknown) => thrown);
  if (result instanceof Response)
    return { status: result.status, body: await result.text() };
  const { data, init } = result as {
    data: unknown;
    init: { status?: number } | null;
  };
  return { status: init?.status, body: JSON.stringify(data) };
}

const outcomes = [
  ["not a development store", 403, async () => storePlan(false)],
  ["missing flag", 503, async () => storePlan(undefined)],
  [
    "failed request",
    503,
    async () => {
      throw new Error("network");
    },
  ],
  [
    "HTTP error copied by the SDK",
    503,
    async () => {
      throw Response.json("PRIVATE_UPSTREAM_ERROR", { status: 429 });
    },
  ],
] as const;

test("covers the pages and the lookups of the app", () => {
  expect(handlers.length).toBeGreaterThanOrEqual(19);
});

test.each(handlers)(
  "reads and returns no data unless the store is a development store (%s)",
  async (_name, method, handler) => {
    for (const [, status, answer] of outcomes) {
      graphql.mockReset().mockImplementation(answer);
      const result = await call(method, handler);
      expect(result.status).toBe(status);
      expect(result.body).not.toMatch(
        /gid:|4242|4343|read-access|PRIVATE_UPSTREAM_ERROR/,
      );
      expect(result.body).not.toContain(runId);
      // Every refusal tells why, so that an open page can react to it.
      expect(JSON.parse(result.body)).toMatchObject({
        storeAccess: status === 403 ? "denied" : "unknown",
      });
      // Only the store check itself is sent to Shopify.
      expect(graphql).toHaveBeenCalledTimes(1);
      expect(graphql.mock.calls[0][0]).toContain("query DevelopmentStorePlan");
    }
  },
);

test.each(handlers)(
  "keeps Shopify authentication responses (%s)",
  async (_name, method, handler) => {
    for (const response of [
      new Response(null, { status: 401 }),
      new Response(null, { status: 302, headers: { Location: "/auth" } }),
    ]) {
      graphql.mockReset().mockRejectedValue(response);
      expect((await call(method, handler)).status).toBe(response.status);
    }
  },
);

test("checks the store again on every read", async () => {
  const load = () => call("GET", history.loader as Handler);
  graphql.mockResolvedValueOnce(storePlan(true));
  expect((await load()).body).toContain(runId);
  graphql.mockResolvedValueOnce(storePlan(false));
  expect((await load()).status).toBe(403);
});

async function renderHistory() {
  const handler = createStaticHandler([
    {
      path: "/app/history",
      Component: history.default,
      ErrorBoundary: history.ErrorBoundary,
      loader: history.loader,
    },
  ]);
  const context = await handler.query(
    new Request("https://test.example/app/history"),
  );
  if (context instanceof Response) throw new Error("Expected a page");
  const error = Object.values(context.errors ?? {})[0];
  return {
    status: isRouteErrorResponse(error) ? error.status : 200,
    html: renderToStaticMarkup(
      createElement(StaticRouterProvider, {
        router: createStaticRouter(handler.dataRoutes, context),
        context,
        hydrate: false,
      }),
    ),
  };
}

test("shows the guidance page instead of the data", async () => {
  graphql.mockResolvedValueOnce(storePlan(false));
  const denied = await renderHistory();
  expect(denied.status).toBe(403);
  expect(denied.html).toContain("開発ストア専用のアプリです");
  expect(denied.html).not.toContain("再試行");
  expect(denied.html).not.toContain(shop);

  graphql.mockRejectedValueOnce(new Error("network"));
  const unknown = await renderHistory();
  expect(unknown.status).toBe(503);
  expect(unknown.html).toContain("開発ストアか確認できませんでした");
  expect(unknown.html).toContain("再試行");
  expect(unknown.html).not.toContain(shop);

  graphql.mockResolvedValueOnce(storePlan(true));
  const allowed = await renderHistory();
  expect(allowed.status).toBe(200);
  expect(allowed.html).toContain(shop);
});

/** Renders the open page of registered customers, with their names shown. */
async function openTestCustomers(actionData?: unknown) {
  const handler = createStaticHandler([
    {
      id: "page",
      path: "/app/test-customers",
      Component: testCustomers.default,
      ErrorBoundary: testCustomers.ErrorBoundary,
      loader: testCustomers.loader,
    },
  ]);
  graphql.mockResolvedValueOnce(storePlan(true)).mockResolvedValueOnce(
    Response.json({
      data: {
        nodes: [
          {
            id: "gid://shopify/Customer/4343",
            firstName: "花子",
            lastName: "山田",
            displayName: "花子 山田",
            defaultEmailAddress: { emailAddress: "hanako@example.com" },
          },
        ],
      },
    }),
  );
  const context = await handler.query(
    new Request("https://test.example/app/test-customers"),
  );
  if (context instanceof Response) throw new Error("Expected a page");
  if (actionData) context.actionData = { page: actionData };
  return (error?: Error) => {
    const shown = error ? { ...context, errors: { page: error } } : context;
    return renderToStaticMarkup(
      createElement(StaticRouterProvider, {
        router: createStaticRouter(handler.dataRoutes, shown),
        context: shown,
        hydrate: false,
      }),
    );
  };
}

test("replaces an open page once a lookup tells that the store is refused", async () => {
  const render = await openTestCustomers();
  expect(render()).toContain("hanako@example.com");
  const search = async () => {
    const url = new URL("https://test.example/app/test-customers/search");
    const request = new Request(url, {
      method: "POST",
      body: new URLSearchParams({ term: "" }),
    });
    return (
      await searchTestCustomers({ request, url } as Parameters<
        typeof searchTestCustomers
      >[0])
    ).data;
  };

  // A check that failed only adds a message to the page.
  graphql.mockRejectedValueOnce(new Error("network"));
  fetcherAnswer.data = await search();
  expect(render()).toContain("hanako@example.com");
  expect(render()).toContain("開発ストアか確認できませんでした");

  // The server renderer has no error boundaries: it reports the error that
  // the route's boundary receives in the browser.
  graphql.mockResolvedValueOnce(storePlan(false));
  fetcherAnswer.data = await search();
  expect(() => render()).toThrow(StoreDeniedError);
  const guidance = render(new StoreDeniedError());
  expect(guidance).toContain("開発ストア専用のアプリです");
  expect(guidance).not.toContain("hanako@example.com");
});

test("replaces an open page once its own submission is refused", async () => {
  const submit = async () => {
    const url = new URL("https://test.example/app/test-customers");
    const request = new Request(url, { method: "POST" });
    const answer = await testCustomers.action({
      request,
      url,
    } as Parameters<typeof testCustomers.action>[0]);
    return (answer as Response).json();
  };
  graphql.mockRejectedValueOnce(new Error("network"));
  const failed = await openTestCustomers(await submit());
  expect(failed()).toContain("hanako@example.com");

  graphql.mockResolvedValueOnce(storePlan(false));
  const denied = await openTestCustomers(await submit());
  expect(() => denied()).toThrow(StoreDeniedError);
});

test("reads every answer through the hooks that react to a refusal", () => {
  const sources = import.meta.glob<string>("../app/**/*.tsx", {
    eager: true,
    query: "?raw",
    import: "default",
  });
  expect(Object.keys(sources).length).toBeGreaterThan(10);
  for (const [file, source] of Object.entries(sources))
    expect(source, file).not.toMatch(/\buse(Fetcher|ActionData)\b/);
});

test("reloads a page after its own submissions but not after its searches", () => {
  const shouldRevalidate = revalidateAfterOwnSubmissions("/app/orders");
  const after = (formAction?: string) =>
    shouldRevalidate({
      currentUrl: new URL("https://test.example/app/orders?host=x"),
      formAction,
      defaultShouldRevalidate: true,
    } as Parameters<typeof shouldRevalidate>[0]);
  expect(after("/app/orders/customers")).toBe(false);
  expect(after("/app/test-customers")).toBe(false);
  expect(after("/app/orders?host=x")).toBe(true);
  // Polling and navigation submit nothing.
  expect(after()).toBe(true);
});
