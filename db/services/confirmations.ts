/**
 * The rows in `schema/confirmations.ts`: what a link opened, held until its owner sends the code
 * the page showed from their own chat. A link can be forwarded, and the code is what tells the
 * person who pressed it from the person it was sent to: it is shown only on the page the press
 * opened, and only the owner's chat can send it here. It takes its database handle, as the other
 * operator services do.
 */
import { createHash, randomInt, randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { connectorProviders, credentialKindOf } from "@core/ports/connector";
import type { ConnectStage } from "@core/turn/connect-step";
import { appConnectAttempts, appConnections } from "../schema/app-connections";
import { linkConfirmations } from "../schema/confirmations";
import { connectorAccounts, connectorAttempts } from "../schema/connectors";
import type { AuditDatabase } from "./audit/ledger";

/** Long enough to read the code, find the chat and send it, and no longer. */
export const confirmMinutes = 10;
/** Codes from the owner's chat that match nothing before what waits is let go. */
const mostMisses = 5;

/**
 * The word a code is sent with. Six digits alone are a PIN code, an OTP or an amount as often as
 * they are this, so a number without the word is an ordinary message, and never a miss.
 */
const codeWord = "LINK";

/**
 * What a code looks like when it is all a message says: the word, then six digits, maybe split.
 * Or the same as a Telegram start link's payload, `/start LINK-123456`, which the page's own
 * button sends from their chat so nothing has to be typed (decision RH11).
 */
const codeAlone = new RegExp(
  String.raw`^\s*(?:\/start(?:@\w+)?\s+)?${codeWord}\s*[:#_-]?\s*(\d{3})[\s_-]?(\d{3})\s*[.!]?\s*$`,
  "iu"
);

/** A code as a Telegram start link carries it: letters, digits, `_` and `-` only. */
export function startPayloadOf(code: string) {
  return `${codeWord}-${code}`;
}

export function codeIn(words: string) {
  const found = codeAlone.exec(words);
  return found ? `${found[1] ?? ""}${found[2] ?? ""}` : undefined;
}

/**
 * A code that came by a page's start link (`/start LINK-123456`, RH11), which the chat sent for them
 * when they tapped it: never words they typed, so it is not left in their chat as theirs (SXSY4-4).
 */
export function sentByStartLink(words: string) {
  return /^\s*\/start(?:@\w+)?\s/iu.test(words) && codeIn(words) !== undefined;
}

/** How a code is shown, and so sent: the word, then two groups of three, easiest to read and type. */
export function shownCode(code: string) {
  return `${codeWord} ${code.slice(0, 3)} ${code.slice(3)}`;
}

/** Keyed to the row and the person, so one hash says nothing about another row's code. */
function codeHashOf(id: string, userId: string, code: string) {
  return createHash("sha256")
    .update(`link-confirmation\u0000${id}\u0000${userId}\u0000${code}`)
    .digest("hex");
}

type Kind = (typeof linkConfirmations.$inferInsert)["kind"];

/** Hold what a link opened. The code goes to the page that opened it and nowhere else. */
export async function holdForConfirmation<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly id?: string | undefined;
    readonly userId: string;
    readonly kind: Kind;
    readonly now: number;
    readonly sessionId?: string | undefined;
    readonly provider?: string | undefined;
    readonly subjectHash?: string | undefined;
    readonly market?: string | undefined;
    readonly sealedGrant?: string | undefined;
  }
) {
  const id = input.id ?? randomUUID();
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await database.insert(linkConfirmations).values({
    id,
    userId: input.userId,
    kind: input.kind,
    codeHash: codeHashOf(id, input.userId, code),
    expiresAt: new Date(input.now + confirmMinutes * 60_000),
    sessionId: input.sessionId ?? null,
    provider: input.provider ?? null,
    subjectHash: input.subjectHash ?? null,
    market: input.market ?? null,
    sealedGrant: input.sealedGrant ?? null,
  });
  return { id, code, minutes: confirmMinutes };
}

export type HeldRow = typeof linkConfirmations.$inferSelect;

/**
 * A code that arrived in a person's own chat. It confirms the one thing of theirs that is waiting
 * with that code, once, inside its time. A code that matches nothing of theirs counts against
 * everything of theirs that waits, and after five, what waits is let go, so the owner of a chat
 * cannot guess the code shown to whoever pressed a link they forwarded. Nobody else's chat can
 * confirm anything here: the rows are looked up by the person the chat belongs to.
 */
export async function confirmByCode<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly code: string; readonly now: Date }
): Promise<
  | { readonly outcome: "none" }
  | { readonly outcome: "wrong"; readonly released: number }
  | { readonly outcome: "confirmed"; readonly row: HeldRow }
> {
  const waiting = await database
    .select()
    .from(linkConfirmations)
    .where(
      and(
        eq(linkConfirmations.userId, input.userId),
        isNull(linkConfirmations.confirmedAt),
        gt(linkConfirmations.expiresAt, input.now)
      )
    );
  if (waiting.length === 0) return { outcome: "none" };
  const match = waiting.find(
    (row) => row.codeHash === codeHashOf(row.id, input.userId, input.code)
  );
  if (match) {
    // One update, so of two copies of the same message one confirms and the other finds nothing.
    const [confirmed] = await database
      .update(linkConfirmations)
      .set({ confirmedAt: input.now })
      .where(
        and(
          eq(linkConfirmations.id, match.id),
          isNull(linkConfirmations.confirmedAt),
          gt(linkConfirmations.expiresAt, input.now)
        )
      )
      .returning();
    return confirmed
      ? { outcome: "confirmed", row: confirmed }
      : { outcome: "none" };
  }
  await database
    .update(linkConfirmations)
    .set({ misses: sql`${linkConfirmations.misses} + 1` })
    .where(
      and(
        eq(linkConfirmations.userId, input.userId),
        isNull(linkConfirmations.confirmedAt)
      )
    );
  const released = await database
    .delete(linkConfirmations)
    .where(
      and(
        eq(linkConfirmations.userId, input.userId),
        isNull(linkConfirmations.confirmedAt),
        sql`${linkConfirmations.misses} >= ${mostMisses}`
      )
    )
    .returning({ id: linkConfirmations.id });
  return { outcome: "wrong", released: released.length };
}

/**
 * Whether a code would confirm something of this person's, read without spending it (SXSY4-3):
 * `none`, nothing of theirs waits; `matches`, a row waits for this very code, with the chat its
 * link went to (the subject of that chat, or none for a row that names none); `other`, rows wait
 * and this code is none of theirs. Telegram's signed opening carries the code from the page to
 * their chat this way, and is held to the chat the link went to before the code is sent on.
 */
export async function waitingCodeState<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: { readonly userId: string; readonly code: string; readonly now: Date }
): Promise<
  | { readonly state: "none" }
  | { readonly state: "other" }
  | { readonly state: "matches"; readonly subjectHash: string | null }
> {
  const waiting = await database
    .select({
      id: linkConfirmations.id,
      codeHash: linkConfirmations.codeHash,
      subjectHash: linkConfirmations.subjectHash,
    })
    .from(linkConfirmations)
    .where(
      and(
        eq(linkConfirmations.userId, input.userId),
        isNull(linkConfirmations.confirmedAt),
        gt(linkConfirmations.expiresAt, input.now)
      )
    );
  if (waiting.length === 0) return { state: "none" };
  const match = waiting.find(
    (row) => row.codeHash === codeHashOf(row.id, input.userId, input.code)
  );
  return match
    ? { state: "matches", subjectHash: match.subjectHash }
    : { state: "other" };
}

/**
 * A browser session opened by a code from the owner's own chat typed into that browser (a web
 * sign-in, FCO1): the code already proved the chat, so its row is held and confirmed in one step.
 */
export async function holdConfirmedSession<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly sessionId: string;
    readonly now: number;
  }
) {
  const held = await holdForConfirmation(database, {
    userId: input.userId,
    kind: "vault",
    sessionId: input.sessionId,
    now: input.now,
  });
  await database
    .update(linkConfirmations)
    .set({ confirmedAt: new Date(input.now) })
    .where(eq(linkConfirmations.id, held.id));
}

/** Whether a browser session a link opened has been confirmed from its owner's chat. */
export async function sessionConfirmed<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, sessionId: string) {
  const [row] = await database
    .select({ id: linkConfirmations.id })
    .from(linkConfirmations)
    .where(
      and(
        eq(linkConfirmations.sessionId, sessionId),
        eq(linkConfirmations.kind, "vault"),
        isNotNull(linkConfirmations.confirmedAt)
      )
    )
    .limit(1);
  return row !== undefined;
}

/** Spent and lapsed rows, for the retention job. A confirmed session's row goes with its session. */
export async function purgeEndedConfirmations<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, now: Date) {
  const rows = await database
    .delete(linkConfirmations)
    .where(
      and(
        lte(linkConfirmations.expiresAt, now),
        sql`(${linkConfirmations.kind} = 'connector' OR ${linkConfirmations.confirmedAt} IS NULL)`
      )
    )
    .returning({ id: linkConfirmations.id });
  return rows.length;
}

/** A grant that was confirmed has been saved, and its sealed copy goes at once. */
export async function forgetHeldGrant<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(database: AuditDatabase<TQuery, TSchema>, id: string) {
  await database
    .delete(linkConfirmations)
    .where(
      and(eq(linkConfirmations.id, id), eq(linkConfirmations.kind, "connector"))
    );
}

/** A code page or a link of theirs, and where it stands. */
interface LinkState {
  readonly kind: "connector" | "app";
  /** The code's own row, for a code page (`link_confirmations.id`). */
  readonly heldId?: string | undefined;
  readonly provider: string | null;
  readonly market: string | null;
  readonly createdAt: Date;
  /** A key typed on our page, not a sign-in at the vendor (CK15, CK18). */
  readonly byKey: boolean;
  /**
   * `code`: a code shown, waiting; `link`: sent and not yet pressed; `signing`: pressed and its
   * sign-in (or its key's check) not yet back, within its time (CK9); `refused`: a key link whose
   * key the vendor refused (CK15, CK21); `unchecked`: a key link whose check ended without judging
   * the key (CK21); `used`: an app's key link pressed with no code from it (CK22); `ended`: none
   * of these, and not done.
   */
  readonly stands: Exclude<ConnectStage, "lapsed"> | "ended" | "done";
}

/** Whether a connector is one whose link takes a key on our page (`credentialKindOf`). */
const takesKey = (provider: string) =>
  connectorProviders.some(
    (one) => one === provider && credentialKindOf[one] === "key"
  );

function newestOf(rows: readonly LinkState[]) {
  return rows.toSorted(
    (one, other) => other.createdAt.getTime() - one.createdAt.getTime()
  )[0];
}

function stepOf(row: LinkState) {
  if (row.provider === null || row.market === null || row.stands === "done") {
    return undefined;
  }
  return {
    stage: row.stands === "ended" ? ("lapsed" as const) : row.stands,
    kind: row.kind,
    heldId: row.heldId,
    provider: row.provider,
    market: row.market,
    byKey: row.byKey,
  };
}

/**
 * Where a link stands (CK9): not pressed and within its time, `link`; pressed, with its sign-in
 * still able to come back (`signingUntil`, the same bound the sign-in's own return is held to),
 * `signing`; anything else `ended`.
 */
function linkStands(row: {
  readonly openedAt: Date | null;
  readonly expiresAt: Date;
  readonly signingUntil: number | undefined;
  readonly now: number;
}): LinkState["stands"] {
  if (row.openedAt === null) {
    return row.expiresAt.getTime() > row.now ? "link" : "ended";
  }
  return row.signingUntil !== undefined && row.signingUntil > row.now
    ? "signing"
    : "ended";
}

/**
 * Where their newest connect link stands, read from state alone (decisions CK2, CK9, CK15, CK17),
 * so a message that says they finished can be told the one step left. `code`: a page showed a code
 * that has not come back from their chat, within its time (with that code's row as `heldId`).
 * `link`: a link sent and not yet pressed, within its time. `signing`: one pressed whose sign-in
 * has not come back, within its own time: a Google link's attempt not finished, an app's attempt
 * opened, or a key still being checked. A pressed sign-in link stays usable within its time until a
 * sign-in on it comes back (OIB2), so it may be opened again. `refused`: a key link whose key the vendor refused, as the key page recorded it (CK21);
 * `unchecked`: one whose check ended any other way, or recorded nothing, since a key is said to
 * have failed only on the vendor's own refusal. `used`: an app's key link pressed with no code
 * from it, checked or not taken (CK22). `lapsed`: one that ran out, was cancelled or was spent
 * without connecting anything, within `lapsedMs` of its end, with nothing of that provider
 * connected or held since. Undefined otherwise. A waiting code is the step left unless a link of
 * theirs made after it is still open (CK17): their own newer sign-in on the vendor's screen is what
 * they mean, and the older code still waits, to run out by itself. Only this person's rows are
 * read, so nothing here is about anyone else's chat.
 */
export async function connectStepOf<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: AuditDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly now: Date;
    readonly lapsedMs: number;
    /**
     * How long after a press a provider's sign-in may still come back, as `finishConnectAttempt`
     * holds it (`connectLinkMinutes`).
     */
    readonly signInMs: number;
    /** How long a key typed on our page is tried at the vendor (`keyCheckMs`, CK15). */
    readonly keyCheckMs: number;
  }
): Promise<
  | {
      readonly stage: ConnectStage;
      readonly kind: "connector" | "app";
      /** The waiting code's row, at `code`. */
      readonly heldId?: string | undefined;
      /** The provider's id (`google`), or the app's. */
      readonly provider: string;
      readonly market: string;
      /** Its link takes a key on our page, not a sign-in (CK18). */
      readonly byKey: boolean;
    }
  | undefined
> {
  const since = new Date(input.now.getTime() - input.lapsedMs);
  const [held, links, appLinks, accounts, apps, appSignIns] = await Promise.all(
    [
      database
        .select({
          id: linkConfirmations.id,
          kind: linkConfirmations.kind,
          provider: linkConfirmations.provider,
          market: linkConfirmations.market,
          expiresAt: linkConfirmations.expiresAt,
          confirmedAt: linkConfirmations.confirmedAt,
          createdAt: linkConfirmations.createdAt,
        })
        .from(linkConfirmations)
        .where(
          and(
            eq(linkConfirmations.userId, input.userId),
            inArray(linkConfirmations.kind, ["connector", "app"]),
            gt(linkConfirmations.expiresAt, since)
          )
        ),
      database
        .select({
          provider: connectorAttempts.provider,
          market: connectorAttempts.market,
          expiresAt: connectorAttempts.expiresAt,
          openedAt: connectorAttempts.openedAt,
          finishedAt: connectorAttempts.finishedAt,
          keyOutcome: connectorAttempts.keyOutcome,
          createdAt: connectorAttempts.createdAt,
        })
        .from(connectorAttempts)
        .where(
          and(
            eq(connectorAttempts.userId, input.userId),
            gt(connectorAttempts.expiresAt, since)
          )
        ),
      database
        .select({
          provider: appConnectAttempts.app,
          market: appConnectAttempts.market,
          connectKind: appConnectAttempts.connectKind,
          expiresAt: appConnectAttempts.expiresAt,
          openedAt: appConnectAttempts.openedAt,
          createdAt: appConnectAttempts.createdAt,
        })
        .from(appConnectAttempts)
        .where(
          and(
            eq(appConnectAttempts.userId, input.userId),
            gt(appConnectAttempts.expiresAt, since)
          )
        ),
      database
        .select({
          provider: connectorAccounts.provider,
          updatedAt: connectorAccounts.updatedAt,
        })
        .from(connectorAccounts)
        .where(
          and(
            eq(connectorAccounts.userId, input.userId),
            eq(connectorAccounts.status, "active"),
            gt(connectorAccounts.updatedAt, since)
          )
        ),
      database
        .select({
          provider: appConnections.app,
          activatedAt: appConnections.activatedAt,
        })
        .from(appConnections)
        .where(
          and(
            eq(appConnections.userId, input.userId),
            eq(appConnections.state, "active"),
            gt(appConnections.activatedAt, since)
          )
        ),
      // An app's sign-in still out at the service: held, its browser's cookie not yet back, within
      // its hold, as `takeHeldByCookie` takes it.
      database
        .select({
          provider: appConnections.app,
          createdAt: appConnections.createdAt,
          holdUntil: appConnections.holdUntil,
        })
        .from(appConnections)
        .where(
          and(
            eq(appConnections.userId, input.userId),
            eq(appConnections.state, "held"),
            isNotNull(appConnections.cookieHash),
            gt(appConnections.holdUntil, input.now)
          )
        ),
    ]
  );
  const now = input.now.getTime();
  // Each code page and each link as one shape: what it was for, and where it stands.
  const shown = held.map((row): LinkState => ({
    kind: row.kind === "app" ? "app" : "connector",
    heldId: row.id,
    provider: row.provider,
    market: row.market,
    createdAt: row.createdAt,
    byKey: row.kind === "connector" && takesKey(row.provider ?? ""),
    stands:
      row.confirmedAt !== null
        ? "done"
        : row.expiresAt.getTime() > now
          ? "code"
          : "ended",
  }));
  const sent = [
    // A provider's sign-in comes back to `finishConnectAttempt`, which takes it within
    // `signInMs` of the press, once. A key is tried within `keyCheckMs` of its press, and one it
    // did not take is finished there with why (`finishKeyAttempt`, CK15, CK21): `refused` only on
    // the vendor's refusal, so anything else is `unchecked`. One it took holds a code.
    ...links.map((row): LinkState => {
      const byKey = takesKey(row.provider);
      return {
        kind: "connector",
        provider: row.provider,
        market: row.market,
        createdAt: row.createdAt,
        byKey,
        stands:
          row.finishedAt === null
            ? linkStands({
                ...row,
                signingUntil:
                  row.openedAt === null
                    ? undefined
                    : row.openedAt.getTime() +
                      (byKey ? input.keyCheckMs : input.signInMs),
                now,
              })
            : !byKey
              ? "ended"
              : row.keyOutcome === "refused"
                ? "refused"
                : "unchecked",
      };
    }),
    // An app's comes back to its held row, while that is held: its hold is the sign-in's own time.
    // An app's key link holds no row until its key is taken, and then a code: pressed with neither,
    // it is `used`, whether its key is still being checked or was not taken (CK22).
    ...appLinks.map((row): LinkState => {
      const until = appSignIns
        .filter(
          (one) =>
            one.provider === row.provider &&
            one.createdAt.getTime() >= row.createdAt.getTime()
        )
        .map((one) => one.holdUntil?.getTime() ?? 0);
      return {
        kind: "app",
        provider: row.provider,
        market: row.market,
        createdAt: row.createdAt,
        byKey: row.connectKind === "key",
        stands:
          row.connectKind === "key" && row.openedAt !== null
            ? "used"
            : linkStands({
                ...row,
                signingUntil:
                  until.length === 0 ? undefined : Math.max(...until),
                now,
              }),
      };
    }),
  ];
  // Whether that provider came in at or after `after`, or had a code held after it: a link whose
  // sign-in came back (a key taken, an app's sign-in) has moved on, whatever its own row says.
  const cameInSince = (row: LinkState, after: number) =>
    row.kind === "connector"
      ? accounts.some(
          (one) =>
            (one.provider === row.provider ||
              one.provider.startsWith(`${row.provider ?? ""}#`)) &&
            one.updatedAt.getTime() >= after
        )
      : apps.some(
          (one) =>
            one.provider === row.provider &&
            (one.activatedAt?.getTime() ?? 0) >= after
        );
  const heldAfter = (row: LinkState, after: number) =>
    shown.some(
      (one) => one.provider === row.provider && one.createdAt.getTime() > after
    );
  const movedOn = (row: LinkState) =>
    cameInSince(row, row.createdAt.getTime()) ||
    heldAfter(row, row.createdAt.getTime());
  // A code shown and not yet back, within its time, is the step left, unless a link of theirs made
  // after it is still open, pressed or not, within its own time, and has not moved on (CK17): then
  // that newer one is. A newer one that ended does not stand before a code that waits.
  const code = newestOf(shown.filter((row) => row.stands === "code"));
  const link = newestOf(
    sent.filter(
      (row) =>
        (row.stands === "link" || row.stands === "signing") && !movedOn(row)
    )
  );
  const open =
    code === undefined ||
    (link !== undefined && link.createdAt.getTime() > code.createdAt.getTime())
      ? link
      : code;
  if (open !== undefined) return stepOf(open);
  // The newest that ended without connecting, unless that provider came in, or was held, since.
  const ended = newestOf(
    [...shown, ...sent].filter(
      (row) =>
        row.stands === "ended" ||
        row.stands === "refused" ||
        row.stands === "unchecked" ||
        row.stands === "used"
    )
  );
  if (ended?.provider == null) return undefined;
  return movedOn(ended) ? undefined : stepOf(ended);
}
