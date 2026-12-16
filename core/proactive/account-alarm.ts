/**
 * The vendor account alarm (decisions BAL1 to BAL6). On 2026-12-07 the model vendor's account ran
 * out of credit for about eighty minutes: the server opened its incident by itself and nobody was
 * told. This is the one mail an operator gets for it, from the same evidence that opens that
 * incident (`onAccountFailure` in the gate, with the kind the vendor's answer named), and one more
 * when the account takes a paid call again.
 *
 * - One vendor account, one alert: every adapter on that account (its models, its guard, its
 *   reader) is one cause, so a burst of failures from all of them is one mail.
 * - The bound: at most one "out" mail for a vendor account in `quietMs`, and one "back" mail once
 *   a call sent after its last failure is answered. Mails alternate, so a "back" never goes
 *   without an "out" before it, and a failure seen again inside the bound waits for the next
 *   failure after it, so what an operator was told last catches up with what is true.
 * - Only to the one operator address the settings hold. Empty, nothing is sent and nothing is
 *   kept: the incident, `/ops` and `pnpm ctl doctor` are as they were.
 * - Fixed words of ours, filled with a vendor's id, port ids and times alone: no key, nothing a
 *   person wrote and nothing from a chat can reach the body, because nothing of theirs is an input.
 *
 * Pure: the clock, the mail, the plane's reading and the claims are handed in. Which mail went is
 * the claims' to keep (decision RAP4): the composition root keeps them in the database the
 * operators' other mails claim theirs in, so two processes, or one restarted, send one "out" for
 * an episode, and the "back" goes from whichever process sees the answer first. What a process
 * keeps itself only spares the database a claim on every call.
 */
import type { PortId } from "../control-plane/types";
import type { AccountFailureKind } from "../ports/llm";

/** One alarm mail: fixed words, and a key the mail door sends once. */
export interface AccountAlarmMail {
  readonly subject: string;
  readonly text: string;
  readonly idempotencyKey: string;
}

export interface AccountAlarmInput {
  /** The operator address from `accountAlarm.mailTo` in the settings. Empty, nothing is sent. */
  readonly mailTo: string;
  /** At most one "out" mail for one vendor account in this long (`accountAlarm.quietMinutes`). */
  readonly quietMs: number;
  /**
   * The vendor account an adapter calls on, where it is the deployment's own key; else none. The
   * host a call went to names another vendor's account where the adapter spends that one's (RAP3).
   */
  readonly vendorOf: (adapter: string, host?: string) => string | undefined;
  /** The ports the running stacks use that vendor's account for: what its failure degrades. */
  readonly portsOf: (vendor: string) => readonly PortId[];
  readonly now: () => number;
  /** One mail to the one address, through the product's own mail door. Rejects when it could not. */
  readonly send: (to: string, mail: AccountAlarmMail) => Promise<void>;
  /** Which of a vendor's mails went, kept where every process reads it (RAP4). */
  readonly claims: AccountAlarmClaims;
  /** A line of codes when a mail could not go. */
  readonly log?: ((line: string) => void) | undefined;
}

/**
 * What a claim answered. Taken: the claim's time it replaced, to give back if the mail cannot go,
 * and when the episode's "out" was claimed. Not taken: whether an "out" still waits for its "back",
 * and when it was claimed.
 */
type AccountAlarmClaim =
  | {
      readonly taken: true;
      readonly before: number;
      readonly outAt: number;
    }
  | {
      readonly taken: false;
      readonly outstanding: boolean;
      readonly outAt: number;
    };

/**
 * A vendor's "out" and "back" mails, claimed once among every process (RAP4). An "out" is taken
 * only where none was in the last `quietMs` and none waits for its "back"; a "back" only where an
 * "out" waits for it and the answered call was sent after that "out" was claimed.
 */
export interface AccountAlarmClaims {
  readonly claimOut: (
    vendor: string,
    at: number,
    quietMs: number
  ) => Promise<AccountAlarmClaim>;
  readonly claimBack: (
    vendor: string,
    at: number,
    sentAt: number
  ) => Promise<AccountAlarmClaim>;
  /** A mail taken at `at` that could not go is owed again: its claim goes back to `before`. */
  readonly release: (
    vendor: string,
    mail: "out" | "back",
    at: number,
    before: number
  ) => Promise<void>;
}

/** How long a mail that could not go, or a claim not taken, waits before the next try. */
const retryMs = 60_000;

interface VendorState {
  /** What the last mail this process knows of said, or nothing yet. */
  told: "out" | "back" | undefined;
  /** The kind the newest failure named. */
  kind: AccountFailureKind;
  /** When this episode's first failure was seen, for "since". */
  firstFailedAt: number | undefined;
  lastFailedAt: number;
  /** No "out" claim before this. */
  nextOutAt: number;
  /** This process's own "out" is being claimed or is on its way: no "back" until it has gone. */
  outPending: boolean;
}

/** What an operator reads for each port the account serves. Fixed words; a port with none reads as its id. */
const portWords: Readonly<Partial<Record<PortId, string>>> = {
  llm: "model calls (each route moves to the next vendor in its chain, where it has one)",
  "content-screen":
    "the content screen (a read it cannot check is marked unscreened, never clean)",
  "memory-search": "memory search",
  ocr: "reading pictures and scanned pages",
  "page-read": "reading pages",
  search: "web search",
  voice: "voice notes",
  sound: "made sound",
  image: "made pictures",
};

const kindWords: Readonly<
  Record<
    AccountFailureKind,
    {
      readonly subject: string;
      readonly what: string;
      readonly was: string;
      readonly fix: string;
    }
  >
> = {
  out_of_credit: {
    subject: "out of credit",
    what: "has run out of credit",
    was: "ran out of credit",
    fix: "Add credit to the account in the vendor's console.",
  },
  key_refused: {
    subject: "key refused",
    what: "refuses our key",
    was: "refused our key",
    fix: "Check the key in your secrets store and in the vendor's console.",
  },
  refused: {
    subject: "refusing our calls",
    what: "refuses our calls (the key, or the account behind it)",
    was: "refused our calls",
    fix: "Check the key in your secrets store, and the account's credit and standing in the vendor's console.",
  },
};

/** The "back" mail's words where another process saw the failure, and this one not its kind. */
const unknownWas = "could not take our calls";

/** A moment as an operator reads it on a phone: `2026-12-07 14:25 UTC`. */
function utcMinute(at: number) {
  return `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function degradedLine(ports: readonly PortId[]) {
  return ports.length === 0
    ? "Degraded: every call on that account."
    : `Degraded: ${ports.map((port) => portWords[port] ?? port).join("; ")}.`;
}

/** The "out" mail's words (decision BAL3): which account, since when, what is degraded, what to do. */
export function accountOutMail(input: {
  readonly vendor: string;
  readonly kind: AccountFailureKind;
  readonly since: number;
  readonly ports: readonly PortId[];
  readonly idempotencyKey: string;
}): AccountAlarmMail {
  const words = kindWords[input.kind];
  return {
    subject: `Operator alert: ${input.vendor} account ${words.subject}`,
    text: [
      `The ${input.vendor} account ${words.what}, since ${utcMinute(input.since)}.`,
      degradedLine(input.ports),
      `What to do: ${words.fix} Calls move back by themselves once it answers, and one more mail says so.`,
      "pnpm ctl doctor names the open incident until someone closes it.",
    ].join("\n"),
    idempotencyKey: input.idempotencyKey,
  };
}

/** The "back" mail's words: the account answers again, how long it was out, what is left to do. */
export function accountBackMail(input: {
  readonly vendor: string;
  readonly kind: AccountFailureKind | undefined;
  readonly since: number;
  readonly at: number;
  readonly idempotencyKey: string;
}): AccountAlarmMail {
  const minutes = Math.max(1, Math.round((input.at - input.since) / 60_000));
  const was = input.kind === undefined ? unknownWas : kindWords[input.kind].was;
  return {
    subject: `Operator alert cleared: ${input.vendor} account answers again`,
    text: [
      `The ${input.vendor} account answers again as of ${utcMinute(input.at)}.`,
      `It ${was} from ${utcMinute(input.since)}, about ${String(minutes)} min.`,
      'Calls move back by themselves. pnpm ctl doctor names the incident; pnpm ctl incident close <id> --reason "..." closes it.',
    ].join("\n"),
    idempotencyKey: input.idempotencyKey,
  };
}

/** A failure's name as a log line may carry it: its class, never its words. */
function codeOf(cause: unknown) {
  return cause instanceof Error ? cause.name : "unknown";
}

/** One process's alarm: `failed` from the incident's own evidence, `answered` from a paid call that went through. */
export function createAccountAlarm(input: AccountAlarmInput) {
  const vendors = new Map<string, VendorState>();
  /** When this process may next ask whether a vendor's "back" is owed: one claim a minute. */
  const backProbes = new Map<string, number>();
  const log = input.log ?? (() => undefined);
  const { claims } = input;

  /** One mail through the door: whether it went. */
  async function delivered(mail: AccountAlarmMail) {
    try {
      await input.send(input.mailTo, mail);
      return true;
    } catch (cause) {
      log(`[account alarm] not mailed: ${codeOf(cause)}`);
      return false;
    }
  }

  async function giveBack(
    vendor: string,
    mail: "out" | "back",
    at: number,
    before: number
  ) {
    try {
      await claims.release(vendor, mail, at, before);
    } catch (cause) {
      log(`[account alarm] claim not given back: ${codeOf(cause)}`);
    }
  }

  /** The "out" mail's key: the vendor's and the bound's window its claim fell in. */
  function outKeyOf(vendor: string, outAt: number) {
    return `account-out-${vendor}-${String(Math.floor(outAt / input.quietMs))}`;
  }

  /** Claims this vendor's "out" and sends it, or learns that another process told the operator. */
  async function tellOut(
    vendor: string,
    state: VendorState,
    at: number,
    kind: AccountFailureKind
  ) {
    const since = state.firstFailedAt ?? at;
    const claim = await claims.claimOut(vendor, at, input.quietMs);
    if (!claim.taken) {
      state.outPending = false;
      if (claim.outstanding) {
        // Another process told the operator, and no "back" has gone since.
        state.told = "out";
        state.firstFailedAt = Math.min(since, claim.outAt);
      } else {
        state.nextOutAt = Math.max(
          state.nextOutAt,
          claim.outAt + input.quietMs
        );
      }
      return;
    }
    const before = state.told;
    state.told = "out";
    state.nextOutAt = at + input.quietMs;
    const went = await delivered(
      accountOutMail({
        vendor,
        kind,
        since,
        ports: input.portsOf(vendor),
        idempotencyKey: outKeyOf(vendor, at),
      })
    );
    if (!went) {
      // Given back before anything here says the "out" is done, so no "back" is claimed for it.
      await giveBack(vendor, "out", at, claim.before);
      state.told = before;
      state.nextOutAt = input.now() + retryMs;
    }
    state.outPending = false;
  }

  /** A vendor named an account failure on a call of this adapter's, to this host. */
  function failed(
    adapter: string,
    kind: AccountFailureKind | undefined,
    host?: string
  ) {
    if (input.mailTo === "" || kind === undefined) return;
    const vendor = input.vendorOf(adapter, host);
    if (vendor === undefined) return;
    const at = input.now();
    const state = vendors.get(vendor) ?? {
      told: undefined,
      kind,
      firstFailedAt: undefined,
      lastFailedAt: at,
      nextOutAt: 0,
      outPending: false,
    };
    vendors.set(vendor, state);
    state.kind = kind;
    state.lastFailedAt = at;
    state.firstFailedAt ??= at;
    if (state.told === "out" || state.outPending || at < state.nextOutAt) {
      return;
    }
    // One claim at a time: one not taken is asked again a minute on, at the next failure.
    state.nextOutAt = at + retryMs;
    state.outPending = true;
    tellOut(vendor, state, at, kind).catch((cause: unknown) => {
      state.outPending = false;
      log(`[account alarm] not claimed: ${codeOf(cause)}`);
    });
  }

  /** Claims this vendor's "back" for a call sent at `sentAt`, and sends it where it is owed. */
  async function tellBack(
    vendor: string,
    state: VendorState | undefined,
    at: number,
    sentAt: number
  ) {
    const claim = await claims.claimBack(vendor, at, sentAt);
    if (!claim.taken) {
      if (state && !claim.outstanding) {
        // No "out" waits: an episode no mail went for ends with none, and one whose "back"
        // another process sent is over here too.
        if (state.told === "out") state.told = "back";
        state.firstFailedAt = undefined;
      }
      return;
    }
    const since = Math.min(state?.firstFailedAt ?? claim.outAt, claim.outAt);
    if (state) {
      state.told = "back";
      state.firstFailedAt = undefined;
    }
    const went = await delivered(
      accountBackMail({
        vendor,
        kind: state?.kind,
        since,
        at,
        idempotencyKey: `${outKeyOf(vendor, claim.outAt)}-back`,
      })
    );
    if (went) return;
    await giveBack(vendor, "back", at, claim.before);
    if (state) {
      state.told = "out";
      state.firstFailedAt = since;
    }
    backProbes.set(vendor, input.now() + retryMs);
  }

  /** A paid call of this adapter's to this host, sent at `sentAt`, was answered. */
  function answered(adapter: string, sentAt: number, host?: string) {
    if (input.mailTo === "") return;
    const vendor = input.vendorOf(adapter, host);
    if (vendor === undefined) return;
    const state = vendors.get(vendor);
    // Sent before the newest failure: it may have been taken before the account ran out. Or this
    // process's own "out" is still on its way, or did not go.
    if (state && (sentAt <= state.lastFailedAt || state.outPending)) return;
    const at = input.now();
    // At most one claim a minute for a vendor: the database is asked, not every call.
    if (at < (backProbes.get(vendor) ?? 0)) return;
    backProbes.set(vendor, at + retryMs);
    tellBack(vendor, state, at, sentAt).catch((cause: unknown) => {
      log(`[account alarm] not claimed: ${codeOf(cause)}`);
    });
  }

  return { failed, answered };
}
