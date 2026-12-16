/**
 * Dates as a page writes them (BW29): a day asked as `YYYY-MM-DD`, written in the format a field's
 * own placeholder or label names (`DD/MM/YYYY`, `MM-DD-YY`, `DD MMM YYYY`), and read back off what
 * the field shows afterwards. Pure: no page, no clock.
 */

const monthNames = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
] as const;

const shortMonths = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

interface Day {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** The day `YYYY-MM-DD` names, when it is one that exists. */
export function dayOfIso(text: string): Day | undefined {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(text.trim());
  if (!parts) return undefined;
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  const at = new Date(Date.UTC(year, month - 1, day));
  return at.getUTCFullYear() === year &&
    at.getUTCMonth() === month - 1 &&
    at.getUTCDate() === day
    ? { year, month, day }
    : undefined;
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * The day written in a format a page names: `dd`/`d` the day, `mm`/`m` the month's number, `mmm`
 * its short name, `yyyy`/`yy` the year, with the format's own separators. Undefined for a format
 * that does not name a day, a month and a year once each.
 */
export function formatDay(iso: string, format: string): string | undefined {
  const day = dayOfIso(iso);
  if (!day) return undefined;
  const tokens = format.match(/d{1,2}|m{1,3}|y{2,4}|[^dmy]+/giu) ?? [];
  const kinds = tokens.map((token) => token[0]?.toLowerCase() ?? "");
  for (const needed of ["d", "m", "y"]) {
    if (kinds.filter((kind) => kind === needed).length !== 1) return undefined;
  }
  return tokens
    .map((token) => {
      const lower = token.toLowerCase();
      if (lower === "dd") return pad(day.day);
      if (lower === "d") return String(day.day);
      if (lower === "mmm") return shortMonths[day.month - 1] ?? "";
      if (lower === "mm") return pad(day.month);
      if (lower === "m") return String(day.month);
      if (lower === "yyyy" || lower === "yyy") return String(day.year);
      if (lower === "yy") return String(day.year).slice(-2);
      return token;
    })
    .join("");
}

/**
 * Whether what a field shows names the day asked: as `YYYY-MM-DD`; in the format the field named;
 * with the month by name ("15 Jan 2027", "January 15, 2027", "Fri, 15 Jan"), the year where it
 * is written agreeing; or as numbers, day and month in either order, with the year. A read-back:
 * what the page shows decides, never what was sent.
 */
export function holdsDay(shown: string, iso: string, format?: string) {
  const day = dayOfIso(iso);
  if (!day) return false;
  const text = shown.replace(/\s+/gu, " ").trim();
  if (text === "") return false;
  if (text.includes(iso)) return true;
  if (format !== undefined) {
    const written = formatDay(iso, format);
    if (
      written !== undefined &&
      text.toLowerCase().includes(written.toLowerCase())
    )
      return true;
  }
  const lower = text.toLowerCase();
  const years = [...lower.matchAll(/\b(\d{4})\b/gu)].map((match) =>
    Number(match[1])
  );
  const yearAgrees = years.length === 0 || years.includes(day.year);
  const monthNamed = monthNames.findIndex((month) =>
    new RegExp(`\\b${month}[a-z]*\\.?(?![a-z])`, "u").test(lower)
  );
  if (monthNamed !== -1) {
    const withoutYears = lower.replace(/\b\d{4}\b/gu, " ");
    const days = [
      ...withoutYears.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\b/gu),
    ].map((match) => Number(match[1]));
    return monthNamed + 1 === day.month && days.includes(day.day) && yearAgrees;
  }
  const numeric = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/u.exec(lower);
  if (numeric) {
    const first = Number(numeric[1]);
    const second = Number(numeric[2]);
    const year = Number(numeric[3]);
    const fullYear = year < 100 ? 2000 + year : year;
    if (fullYear !== day.year) return false;
    // Either order: the format is unknown here, and the day was pressed by its own markup's date,
    // so this checks that the field took that day, whichever order the site writes it in.
    return (
      (first === day.day && second === day.month) ||
      (first === day.month && second === day.day)
    );
  }
  return false;
}
