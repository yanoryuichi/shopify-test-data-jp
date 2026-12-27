import { AsyncLocalStorage } from "node:async_hooks";

import "@shopify/shopify-app-react-router/adapters/node";
import {
  ApiVersion,
  AppDistribution,
  LogSeverity,
  shopifyApp,
} from "@shopify/shopify-app-react-router/server";
import { DrizzleSessionStorageSQLite } from "@shopify/shopify-app-session-storage-drizzle";
import db from "./db.server";
import { sessionTable } from "./db/schema";
import {
  deleteRefusedSession,
  settleStoredSession,
  wasUninstalledSince,
} from "./db/sessions.server";

// When the authentication under way began. It may get a token just before an
// uninstall and store it after.
const authenticationStart = new AsyncLocalStorage<Date>();
const timed =
  <Args extends unknown[], Result>(authenticate: (...args: Args) => Result) =>
  (...args: Args) =>
    authenticationStart.run(new Date(), authenticate, ...args);

/**
 * Keeps no session of before an uninstall.
 *
 * When Shopify refuses an access token, the SDK stores its session again
 * without the token. It is deleted instead: if the app is still installed, the
 * next request gets a new token. A token asked for before an uninstall is not
 * stored after it, where it would look like that of a reinstall.
 */
class SessionStorage extends DrizzleSessionStorageSQLite {
  async storeSession(
    session: Parameters<DrizzleSessionStorageSQLite["storeSession"]>[0],
  ) {
    const { id, shop, accessToken } = session;
    if (!accessToken) {
      deleteRefusedSession(id, session.refreshToken);
      return true;
    }
    const requestedAt = authenticationStart.getStore() ?? new Date();
    if (wasUninstalledSince(shop, requestedAt)) return true;
    await super.storeSession(session);
    // The notice of an uninstall may have come meanwhile, or may still come.
    settleStoredSession({ id, shop, accessToken }, requestedAt);
    return true;
  }
}

const config = {
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",
  apiVersion: ApiVersion.July26,
  scopes: process.env.SCOPES?.split(","),
  appUrl: process.env.SHOPIFY_APP_URL || "",
  authPathPrefix: "/auth",
  sessionStorage: new SessionStorage(db, sessionTable),
  distribution: AppDistribution.AppStore as const,
  // The default also logs the store of every request.
  logger: { level: LogSeverity.Warning },
  future: {
    expiringOfflineAccessTokens: true,
  },
  ...(process.env.SHOP_CUSTOM_DOMAIN
    ? { customShopDomains: [process.env.SHOP_CUSTOM_DOMAIN] }
    : {}),
};
const shopify = shopifyApp(config);

const noSessions: NonNullable<
  Parameters<typeof shopifyApp>[0]["sessionStorage"]
> = {
  storeSession: async () => true,
  loadSession: async () => undefined,
  deleteSession: async () => true,
  deleteSessions: async () => true,
  findSessionsByShop: async () => [],
};

export default shopify;
export const apiVersion = ApiVersion.July26;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = {
  ...shopify.authenticate,
  admin: timed(shopify.authenticate.admin),
  webhook: timed(shopify.authenticate.webhook),
};
/**
 * Verifies a webhook without loading the store's session. The usual one also
 * refreshes an expired token, which fails once the app is uninstalled and
 * would turn a genuine delivery into an error.
 */
export const authenticateWebhookOnly = shopifyApp({
  ...config,
  sessionStorage: noSessions,
}).authenticate.webhook;
export const unauthenticated = {
  ...shopify.unauthenticated,
  admin: timed(shopify.unauthenticated.admin),
};
export const registerWebhooks = shopify.registerWebhooks;
export const sessionStorage = shopify.sessionStorage;
