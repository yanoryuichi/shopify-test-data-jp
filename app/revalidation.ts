import type { ShouldRevalidateFunction } from "react-router";

/**
 * Reloads a page after its own submissions only. Searches and other fetcher
 * submissions made from the page do not change what its loader returns, so
 * they neither repeat the store check nor put unsaved input at risk.
 */
export function revalidateAfterOwnSubmissions(
  path: string,
): ShouldRevalidateFunction {
  return ({ formAction, currentUrl, defaultShouldRevalidate }) =>
    formAction && new URL(formAction, currentUrl).pathname !== path
      ? false
      : defaultShouldRevalidate;
}
