import { useActionData, useFetcher } from "react-router";

import { parseStoreAccessError } from "./store-access";

/** Thrown while rendering, so that the route's error page replaces it. */
export class StoreDeniedError extends Error {
  constructor() {
    super("The store is not a development store.");
    this.name = "StoreDeniedError";
  }
}

// A store can stop being a development store while a page is open. Once an
// answer tells so, the data already shown must go too. A check that failed
// ("unknown") is only reported by its message and keeps unsaved input.
function rejectDenied(answer: unknown) {
  if (parseStoreAccessError(answer) === "denied") throw new StoreDeniedError();
}

/** useFetcher for the app's routes: a refused store gets the guidance page. */
export function useStoreFetcher<Data>() {
  const fetcher = useFetcher<Data>();
  rejectDenied(fetcher.data);
  return fetcher;
}

/** useActionData for the app's pages, with the same rule. */
export function useStoreActionData<Data>() {
  const answer = useActionData<Data>();
  rejectDenied(answer);
  return answer;
}
