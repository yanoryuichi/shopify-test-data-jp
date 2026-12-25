import { createRequire } from "node:module";
import type { IncomingMessage } from "node:http";
import { isRouteErrorResponse } from "react-router";

type Morgan = {
  token(name: string, read: (request: IncomingMessage) => string): void;
};

/**
 * react-router-serve logs the URL of every request. Those of the embedded app
 * carry a session token in the query, so only the path is logged.
 */
export function logPathsOnly() {
  const fromApp = createRequire(import.meta.url);
  const fromServer = createRequire(
    fromApp.resolve("@react-router/serve/package.json"),
  );
  const morgan = fromServer("morgan") as Morgan;
  morgan.token("url", (request) => {
    const url =
      (request as { originalUrl?: string }).originalUrl ?? request.url ?? "";
    return url.split("?")[0];
  });
}

/**
 * Logs where an error happened but not its message: errors of the Shopify SDK
 * and the database may hold responses, inputs or tokens.
 */
export function logServerError(error: unknown) {
  if (isRouteErrorResponse(error)) {
    if (error.status >= 500) console.error(`Route error ${error.status}`);
    return;
  }
  if (!(error instanceof Error)) {
    console.error("Unexpected error");
    return;
  }
  const frames = (error.stack ?? "")
    .split("\n")
    .filter((line) => /^\s+at /.test(line));
  console.error([error.constructor.name, ...frames].join("\n"));
}
