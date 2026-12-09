// Product inputs, checked in the form and again on the server.

export const productTitleMaxLength = 100;
export const productPriceMax = 1_000_000;

/** Digits after the decimal point for the currency, such as 0 for JPY. */
export function currencyFractionDigits(currencyCode: string) {
  try {
    return (
      new Intl.NumberFormat("en", {
        style: "currency",
        currency: currencyCode,
      }).resolvedOptions().maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/** The trimmed title, or nothing when it is empty or too long. */
export function parseProductTitle(input: string) {
  const title = input.trim();
  const length = [...title].length;
  return length >= 1 && length <= productTitleMaxLength ? title : undefined;
}

/**
 * The price as a decimal string with the currency's digits, or nothing. It
 * must be at least the currency's smallest unit (1 for JPY) and at most
 * productPriceMax. Commas used as thousands separators are accepted.
 */
export function parseProductPrice(input: string, currencyCode: string) {
  const digits = currencyFractionDigits(currencyCode);
  const value = input.trim().replaceAll(",", "");
  const pattern = digits
    ? new RegExp(`^\\d{1,7}(\\.\\d{1,${digits}})?$`)
    : /^\d{1,7}$/;
  if (!pattern.test(value)) return;
  const amount = Number(value);
  if (amount < 10 ** -digits || amount > productPriceMax) return;
  return amount.toFixed(digits);
}

/** The initial price: 1,000 in JPY, and none in other currencies. */
export function defaultProductPrice(currencyCode: string) {
  return currencyCode === "JPY" ? "1000" : "";
}
