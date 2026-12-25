import type { Config } from "@react-router/dev/config";

// TLS ends at the proxy (the Shopify CLI tunnel or Fly.io), so the server sees
// http:// requests while browsers send an https:// Origin. Without this entry,
// React Router 7.18.3 and later reject every action with a 400.
// The value is fixed at build time, so production builds need SHOPIFY_APP_URL.
const appUrl = process.env.SHOPIFY_APP_URL;

export default {
  allowedActionOrigins: appUrl ? [new URL(appUrl).host] : undefined,
} satisfies Config;
