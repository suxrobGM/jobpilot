// The consumer grammar accepts `2020`, `Sep 2020`/`September 2020` (case-insensitive),
// `2020-09-01`, and `Present`/`Current`/`Ongoing` ends. `YYYY-MM` is rejected consumer-side.

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

const YEAR = /^\d{4}$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const MON_YEAR = /^([A-Za-z]+)\s+(\d{4})$/;
const PRESENT = /^(present|current|ongoing)$/i;

function isMonthYear(text: string): boolean {
  const match = MON_YEAR.exec(text);
  if (!match) {
    return false;
  }
  const month = match[1].toLowerCase();
  return MONTHS.some((full) => month === full || (month.length === 3 && full.startsWith(month)));
}

function isValidDate(text: string): boolean {
  return YEAR.test(text) || ISO_DAY.test(text) || isMonthYear(text);
}

/** True when the free-text value fits the consumer date grammar. */
export function isExternalDate(text: string): boolean {
  return isValidDate(text.trim());
}

/** True when the value reads as an open-ended end date. */
export function isPresentMarker(text: string): boolean {
  return PRESENT.test(text.trim());
}

/**
 * The `(start - end)` range for one entry, or an error naming the entry when either date falls
 * outside the consumer grammar. A missing/empty end means the role is current.
 */
export function externalDateRange(
  start: string | undefined,
  end: string | undefined,
  entryLabel: string,
): { range: string } | { error: string } {
  const trimmedStart = (start ?? "").trim();
  const trimmedEnd = (end ?? "").trim();
  if (!isValidDate(trimmedStart)) {
    return { error: `${entryLabel}: start date '${start ?? ""}' cannot be expressed in the external date format` };
  }
  if (!trimmedEnd || isPresentMarker(trimmedEnd)) {
    return { range: `${trimmedStart} - Present` };
  }
  if (!isValidDate(trimmedEnd)) {
    return { error: `${entryLabel}: end date '${end}' cannot be expressed in the external date format` };
  }
  return { range: `${trimmedStart} - ${trimmedEnd}` };
}
