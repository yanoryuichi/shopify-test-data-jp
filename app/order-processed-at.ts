// Processed dates are entered and shown in Japan time, which has no DST.
const jstOffsetMs = 9 * 60 * 60 * 1000;
const inputPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** Formats a date as `YYYY-MM-DDTHH:mm` in Japan time. */
export function formatJstInput(date: Date) {
  return new Date(date.getTime() + jstOffsetMs).toISOString().slice(0, 16);
}

/**
 * Reads `YYYY-MM-DDTHH:mm` as Japan time. Returns null unless the value names
 * an existing date and time, such as 2026-02-31 or 24:00.
 */
export function parseJstInput(value: string) {
  const match = inputPattern.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  const date = new Date(
    Date.UTC(year, month - 1, day, hour, minute) - jstOffsetMs,
  );
  return formatJstInput(date) === value ? date : null;
}

/** Formats a date such as `2026/09/10 12:00（日本時間）`. */
export function formatJstLabel(date: Date) {
  const [day, time] = formatJstInput(date).split("T");
  return `${day.replaceAll("-", "/")} ${time}（日本時間）`;
}
