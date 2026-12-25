import type { LoaderFunctionArgs } from "react-router";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import * as indexRoute from "../app/routes/_index/route";
import { loader as loginLoader } from "../app/routes/auth.login";

function loaderArgs(path: string) {
  const url = new URL(path, "https://app.example");
  return {
    request: new Request(url),
    url,
    context: {},
    params: {},
  } as unknown as LoaderFunctionArgs;
}

test("shows the index page without any input for a shop domain", async () => {
  expect(await indexRoute.loader(loaderArgs("/"))).toBeNull();
  expect(indexRoute).not.toHaveProperty("action");

  const html = renderToStaticMarkup(createElement(indexRoute.default));
  expect(html).toContain("Shopify管理画面");
  expect(html).not.toMatch(/<(form|input|button)|myshopify\.com/);
});

test("forwards launches from Shopify to the app with all parameters", async () => {
  const query = "shop=test.myshopify.com&host=abc&embedded=1&hmac=def";
  const response = await indexRoute
    .loader(loaderArgs(`/?${query}`))
    .catch((thrown: unknown) => thrown);

  expect(response).toBeInstanceOf(Response);
  expect((response as Response).status).toBe(302);
  expect((response as Response).headers.get("Location")).toBe(`/app?${query}`);
});

test.each(["", "?shop=test.myshopify.com&host=abc"])(
  "redirects the login path to the index page (%s)",
  (search) => {
    const response = loginLoader(loaderArgs(`/auth/login${search}`));

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(`/${search}`);
  },
);
