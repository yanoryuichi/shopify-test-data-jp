/**
 * A source order search result applies only while the field still holds the
 * order number that was searched. Editing the field, even while the search is
 * running, voids the result until a new search succeeds.
 */
export function currentSourceSearch<Result>(
  result: Result | undefined,
  searchedNumber: string | null,
  orderNumber: string,
  searching: boolean,
) {
  return !searching &&
    searchedNumber !== null &&
    searchedNumber === orderNumber.trim()
    ? result
    : undefined;
}
