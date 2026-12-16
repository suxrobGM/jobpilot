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
const ISO_MONTH = /^(\d{4})-(\d{2})$/;
const MON_YEAR = /^([A-Za-z]+)\s+(\d{4})$/;
const PRESENT = /^(present|current|ongoing)$/i;

const MONTH_ABBR = MONTHS.map((m) => m[0].toUpperCase() + m.slice(1, 3));

/**
 * `YYYY-MM` is unsupported consumer-side but expressible: month precision converts to `Mon YYYY`
 * rather than hard-blocking real stored data. Anything else passes through verbatim.
 */
function expressibleDate(text: string): string | null {
  const isoMonth = ISO_MONTH.exec(text);
  if (isoMonth) {
    const monthIndex = Number.parseInt(isoMonth[2], 10) - 1;
    if (monthIndex < 0 || monthIndex > 11) {
      return null;
    }
    return `${MONTH_ABBR[monthIndex]} ${isoMonth[1]}`;
  }
  if (isValidDate(text)) {
    return text;
  }
  return null;
}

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

function isPresentMarker(text: string): boolean {
  return PRESENT.test(text.trim());
}

/**
 * The `(start - end)` range for one entry, or an error naming the entry when either date falls
 * outside the consumer grammar. A missing/empty end means the role is current. Month-precision
 * ISO dates convert to `Mon YYYY` rather than blocking.
 */
export function externalDateRange(
  start: string | undefined,
  end: string | undefined,
  entryLabel: string,
): { range: string } | { error: string } {
  const trimmedStart = (start ?? "").trim();
  const trimmedEnd = (end ?? "").trim();
  const startOut = expressibleDate(trimmedStart);
  if (startOut === null) {
    return {
      error: `${entryLabel}: start date '${start ?? ""}' cannot be expressed in the external date format`,
    };
  }
  if (!trimmedEnd || isPresentMarker(trimmedEnd)) {
    return { range: `${startOut} - Present` };
  }
  const endOut = expressibleDate(trimmedEnd);
  if (endOut === null) {
    return {
      error: `${entryLabel}: end date '${end}' cannot be expressed in the external date format`,
    };
  }
  return { range: `${startOut} - ${endOut}` };
}
