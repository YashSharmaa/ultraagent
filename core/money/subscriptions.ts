/**
 * Subscriptions found in a statement (decision MO10): a code job reads the whole statement on its
 * own machine (the bank skill's `review.py`, never cells typed by a model), and writes what it found
 * to a file whose shape is this: each subscription with its usual amount, the months it was
 * charged, its last charge, a price change, and the line of the statement it was read from. Our
 * code reads that file off the machine and checks every source line against the statement itself
 * before a row is kept, so a subscription on the card always has a line someone can look at.
 *
 * A subscription is cancelled only by the browser on its own site, after a yes that names it and
 * the site (founder N4, at `internal`); the site is the config's for a known service, or theirs.
 * Pure.
 */
import { z } from "zod";
import type { FramedWords } from "../control-plane/registry/framed";
import { seedPiece } from "../control-plane/registry/pieces";
import { formats } from "../ports/formats";
import { foldName } from "./model";

const month = z.string().regex(/^\d{4}-\d{2}$/u);
const day = formats.isoDate();

export const statementSubscriptionsSchema = z.strictObject({
  version: z.literal(1),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/u)
    .nullable(),
  subscriptions: z
    .array(
      z.strictObject({
        payee: z.string().trim().min(1).max(80),
        usual_minor: z.number().int().positive(),
        last_minor: z.number().int().positive(),
        last_date: day,
        months: z.array(month).min(2).max(60),
        charges: z.number().int().min(2).max(500),
        price_change: z
          .strictObject({
            from_minor: z.number().int().positive(),
            to_minor: z.number().int().positive(),
            month,
          })
          .nullable(),
        duplicate: z.boolean(),
        source: z.strictObject({
          file: z.string().trim().min(1).max(200),
          /** "line 34" in a CSV or a sheet, "page 2" in a PDF. */
          where: z.string().regex(/^(?:line|page) \d{1,7}$/u),
          text: z.string().max(300),
        }),
      })
    )
    .max(200),
});
type StatementSubscriptions = z.infer<typeof statementSubscriptionsSchema>;
export type StatementSubscription =
  StatementSubscriptions["subscriptions"][number];

/**
 * Whether a subscription's source line is in the statement as written: for a CSV or a sheet's
 * export, the very line; for a PDF page, the words somewhere on it. Whitespace is not a difference.
 */
const flat = (words: string) => words.replaceAll(/\s+/gu, " ").trim();
/** A page's words, whitespace taken out: two readers never space a PDF's line alike. */
const squeezed = (words: string) => words.replaceAll(/\s+/gu, "");

/**
 * Whether the line names the payee and shows the amount: a word of the payee of three letters or
 * more, and the amount's digits as a statement prints them, separators aside (finding 220).
 */
function lineNames(text: string, payee: string, minor: number) {
  const words = payee
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 3);
  const lower = text.toLowerCase();
  if (!words.some((word) => lower.includes(word))) return false;
  const digits = text.replaceAll(/[,\s'’]/gu, "");
  const whole = String(Math.floor(minor / 100));
  const fraction = String(minor % 100).padStart(2, "0");
  const amount = new RegExp(
    `(?<![\\d.])${whole}(?:\\.${fraction}${fraction === "00" ? "|(?![\\d.])" : ""})`,
    "u"
  );
  return amount.test(digits);
}

export function sourceLineHolds(input: {
  readonly where: string;
  readonly text: string;
  /** The statement's text: its lines, or a page's words. */
  readonly statement: string;
  /** When given, the line must name this payee too. */
  readonly payee?: string | undefined;
  /** When given, the line must show this amount too, in minor units. */
  readonly lastMinor?: number | undefined;
}) {
  const wanted = flat(input.text);
  if (wanted === "") return false;
  if (
    input.payee !== undefined &&
    input.lastMinor !== undefined &&
    !lineNames(wanted, input.payee, input.lastMinor)
  ) {
    return false;
  }
  const line = /^line (\d+)$/u.exec(input.where);
  if (line) {
    const lines = input.statement.split(/\r?\n/u);
    return flat(lines[Number(line[1]) - 1] ?? "") === wanted;
  }
  return squeezed(input.statement).includes(squeezed(wanted));
}

/** The site a service is cancelled on: the config's for one it knows, else none. */
export function cancelSiteOf(
  title: string,
  sites: Readonly<Record<string, string>>
) {
  const folded = foldName(title);
  const hit = Object.entries(sites).find(
    ([name]) => foldName(name) === folded || folded.startsWith(foldName(name))
  );
  return hit?.[1];
}

/** A bare host they named for a site: "netflix.com", never a path or a scheme. */
export function bareSite(value: string) {
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//u, "")
    .replace(/^www\./u, "")
    .split(/[/?#]/u)[0];
  return host !== undefined && /^(?:[a-z0-9-]+\.)+[a-z]{2,24}$/u.test(host)
    ? host
    : undefined;
}

/**
 * What the browser job is asked and told, in fixed words: the service, the site and the one thing
 * to do, each a seed's (registry batch 7b, decision PRG239), the service and the site framed as
 * the money desk's record of them. Its press that cancels goes through the commit gate and is asked
 * again, bound to the site and the button (N4); nothing here asks it to pay, sign up or change
 * anything else. What they asked is their yes in their own voice: the service and the site alone.
 */
export function cancelJobWords(input: {
  readonly title: FramedWords<"record">;
  readonly site: FramedWords<"record">;
}) {
  return {
    asked: [
      {
        seed: seedPiece("message/cancel.asked", {
          title: input.title,
          site: input.site,
        }),
      },
    ] as const,
    told: [
      {
        seed: seedPiece("message/cancel.told", {
          title: input.title,
          site: input.site,
        }),
      },
    ] as const,
  };
}
