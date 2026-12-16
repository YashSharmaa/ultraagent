/**
 * What a circle's buttons carry (decisions CR2 to CR9), read back with no model. Every key is `k:`,
 * a letter for what it is about, twelve hex digits of that row's id, and the answer. A key names a
 * row and an answer only: who may tap it is checked against the row, never read from the key. Pure.
 */

/** The row's id, short enough for a button: twelve hex digits, about 2.8e14 apart. */
export function shortId(id: string) {
  return id.replaceAll("-", "").slice(0, 12).toLowerCase();
}

/** What a short id's row starts with, as a uuid prints: `8-4` of its first twelve digits. */
export function uuidPrefixOf(short: string) {
  return `${short.slice(0, 8)}-${short.slice(8, 12)}`;
}

export type CircleTap =
  /** The invited person turns one of the invite's lines on or off, by its place. */
  | {
      readonly kind: "invite_toggle";
      readonly id: string;
      readonly line: number;
    }
  | { readonly kind: "invite_yes"; readonly id: string }
  | { readonly kind: "invite_no"; readonly id: string }
  /** The invite card, again, in Hindi or in English. */
  | {
      readonly kind: "invite_language";
      readonly id: string;
      readonly language: "hi" | "en";
    }
  /** The inviter: "that's her" or "that's not her". */
  | { readonly kind: "confirm_yes"; readonly id: string }
  | { readonly kind: "confirm_no"; readonly id: string }
  /** A care reminder: taken, or ten minutes later, for one occurrence. */
  | {
      readonly kind: "care_done";
      readonly id: string;
      readonly occurrence: number;
    }
  | {
      readonly kind: "care_snooze";
      readonly id: string;
      readonly occurrence: number;
    }
  /** A spend over the cap, to the one who approves it. */
  | { readonly kind: "spend_yes"; readonly id: string }
  | { readonly kind: "spend_no"; readonly id: string }
  /** The spender's [Go ahead] once it is approved: their own words for the turn that spends. */
  | { readonly kind: "spend_go"; readonly id: string }
  /** A time asked of the other person. */
  | { readonly kind: "time_yes"; readonly id: string }
  | { readonly kind: "time_other"; readonly id: string }
  | { readonly kind: "time_no"; readonly id: string }
  /** A scope asked of the other person on a circle already made. */
  | { readonly kind: "scope_yes"; readonly id: string }
  | { readonly kind: "scope_no"; readonly id: string }
  /** Simple mode for the person tapping: on in Hindi, Hinglish or English, or off. */
  | {
      readonly kind: "parent_mode";
      readonly language: "hi" | "hinglish" | "en" | "off";
    }
  /** A request to connect by name (people messaging, PX13): the receiver's three answers. */
  | { readonly kind: "req_yes"; readonly id: string }
  | { readonly kind: "req_no"; readonly id: string }
  | { readonly kind: "req_block"; readonly id: string }
  /** A named list (PX8): the member's join, not now and block, and a member's leave. */
  | { readonly kind: "list_yes"; readonly id: string }
  | { readonly kind: "list_no"; readonly id: string }
  | { readonly kind: "list_block"; readonly id: string }
  | { readonly kind: "list_leave"; readonly id: string }
  /** "Block anyway?" on a link that also looks after them (A14), by the link's id. */
  | { readonly kind: "block_yes"; readonly id: string }
  | { readonly kind: "block_mute"; readonly id: string }
  /** The free name offered when theirs was taken: "@yash.s is free, want it?". */
  | { readonly kind: "name_take"; readonly name: string };

const prefix = "k:";

/** An occurrence, as minutes since the epoch in base 36: seven characters for centuries. */
function occurrenceText(at: number) {
  return Math.floor(at / 60_000).toString(36);
}

function occurrenceOf(text: string) {
  const minutes = Number.parseInt(text, 36);
  return Number.isSafeInteger(minutes) && minutes > 0
    ? minutes * 60_000
    : undefined;
}

export function circleKey(tap: CircleTap): string {
  switch (tap.kind) {
    case "invite_toggle":
      return `${prefix}i${shortId(tap.id)}:t${String(tap.line)}`;
    case "invite_yes":
      return `${prefix}i${shortId(tap.id)}:y`;
    case "invite_no":
      return `${prefix}i${shortId(tap.id)}:n`;
    case "invite_language":
      return `${prefix}i${shortId(tap.id)}:${tap.language === "hi" ? "h" : "e"}`;
    case "confirm_yes":
      return `${prefix}c${shortId(tap.id)}:y`;
    case "confirm_no":
      return `${prefix}c${shortId(tap.id)}:n`;
    case "care_done":
      return `${prefix}r${shortId(tap.id)}:${occurrenceText(tap.occurrence)}:d`;
    case "care_snooze":
      return `${prefix}r${shortId(tap.id)}:${occurrenceText(tap.occurrence)}:s`;
    case "spend_yes":
      return `${prefix}a${shortId(tap.id)}:y`;
    case "spend_no":
      return `${prefix}a${shortId(tap.id)}:n`;
    case "spend_go":
      return `${prefix}a${shortId(tap.id)}:g`;
    case "time_yes":
      return `${prefix}w${shortId(tap.id)}:y`;
    case "time_other":
      return `${prefix}w${shortId(tap.id)}:o`;
    case "time_no":
      return `${prefix}w${shortId(tap.id)}:n`;
    case "scope_yes":
      return `${prefix}s${shortId(tap.id)}:y`;
    case "scope_no":
      return `${prefix}s${shortId(tap.id)}:n`;
    case "parent_mode":
      return `${prefix}m:${tap.language}`;
    case "req_yes":
      return `${prefix}q${shortId(tap.id)}:y`;
    case "req_no":
      return `${prefix}q${shortId(tap.id)}:n`;
    case "req_block":
      return `${prefix}q${shortId(tap.id)}:b`;
    case "list_yes":
      return `${prefix}l${shortId(tap.id)}:y`;
    case "list_no":
      return `${prefix}l${shortId(tap.id)}:n`;
    case "list_block":
      return `${prefix}l${shortId(tap.id)}:b`;
    case "list_leave":
      return `${prefix}l${shortId(tap.id)}:x`;
    case "block_yes":
      return `${prefix}b${shortId(tap.id)}:y`;
    case "block_mute":
      return `${prefix}b${shortId(tap.id)}:m`;
    case "name_take":
      return `${prefix}n:${tap.name}`;
    default:
      return prefix;
  }
}

const keyPattern =
  /^k:([icrawsmqlb])([0-9a-f]{12})?:(?:([0-9a-z]{1,9}):)?([a-z0-9]{1,9})$/u;

/** A name offered on a button, as `normalizeAtName` lets one be: never anything else. */
const takenName = /^[a-z][a-z0-9._]{2,19}$/u;

/** A key read back, or undefined for one that is not ours or not well formed. */
export function readCircleKey(value: string): CircleTap | undefined {
  if (value.startsWith(`${prefix}m:`)) {
    const language = value.slice(4);
    return language === "hi" ||
      language === "hinglish" ||
      language === "en" ||
      language === "off"
      ? { kind: "parent_mode", language }
      : undefined;
  }
  if (value.startsWith(`${prefix}n:`)) {
    const name = value.slice(4);
    return takenName.test(name) ? { kind: "name_take", name } : undefined;
  }
  const match = keyPattern.exec(value);
  if (!match) return undefined;
  const [, about, id, middle, answer] = match;
  if (id === undefined || answer === undefined) return undefined;
  switch (about) {
    case "i": {
      if (middle !== undefined) return undefined;
      if (answer === "y") return { kind: "invite_yes", id };
      if (answer === "n") return { kind: "invite_no", id };
      if (answer === "h")
        return { kind: "invite_language", id, language: "hi" };
      if (answer === "e")
        return { kind: "invite_language", id, language: "en" };
      const line = /^t(\d{1,2})$/u.exec(answer)?.[1];
      return line === undefined
        ? undefined
        : { kind: "invite_toggle", id, line: Number(line) };
    }
    case "c":
      if (middle !== undefined) return undefined;
      return answer === "y"
        ? { kind: "confirm_yes", id }
        : answer === "n"
          ? { kind: "confirm_no", id }
          : undefined;
    case "r": {
      const occurrence =
        middle === undefined ? undefined : occurrenceOf(middle);
      if (occurrence === undefined) return undefined;
      return answer === "d"
        ? { kind: "care_done", id, occurrence }
        : answer === "s"
          ? { kind: "care_snooze", id, occurrence }
          : undefined;
    }
    case "a":
      if (middle !== undefined) return undefined;
      return answer === "y"
        ? { kind: "spend_yes", id }
        : answer === "n"
          ? { kind: "spend_no", id }
          : answer === "g"
            ? { kind: "spend_go", id }
            : undefined;
    case "w":
      if (middle !== undefined) return undefined;
      return answer === "y"
        ? { kind: "time_yes", id }
        : answer === "o"
          ? { kind: "time_other", id }
          : answer === "n"
            ? { kind: "time_no", id }
            : undefined;
    case "s":
      if (middle !== undefined) return undefined;
      return answer === "y"
        ? { kind: "scope_yes", id }
        : answer === "n"
          ? { kind: "scope_no", id }
          : undefined;
    case "q":
      if (middle !== undefined) return undefined;
      return answer === "y"
        ? { kind: "req_yes", id }
        : answer === "n"
          ? { kind: "req_no", id }
          : answer === "b"
            ? { kind: "req_block", id }
            : undefined;
    case "l":
      if (middle !== undefined) return undefined;
      return answer === "y"
        ? { kind: "list_yes", id }
        : answer === "n"
          ? { kind: "list_no", id }
          : answer === "b"
            ? { kind: "list_block", id }
            : answer === "x"
              ? { kind: "list_leave", id }
              : undefined;
    case "b":
      if (middle !== undefined) return undefined;
      return answer === "y"
        ? { kind: "block_yes", id }
        : answer === "m"
          ? { kind: "block_mute", id }
          : undefined;
    default:
      return undefined;
  }
}

/** Whether a tap is a circle's at all, before anything is read. */
export function isCircleKey(value: string) {
  return value.startsWith(prefix);
}

/**
 * People messaging's own lines in a chat that are not a person's words (PX, links): a request's
 * card (`pq:`), a group's (`pl:`), "... accepted" (`pa:`), a request let go (`pz:`), a join
 * (`pj:`), a group ended (`pe:`), removed (`pr:`) or left (`pv:`), and a held line that could not
 * go after all, told to its sender (`pk:`, PX22). Each goes by the `person` kind,
 * as plan 3.3 means: never the bot's day's cap or its "they're talking" hold, an open turn holding
 * it a minute at most (PXI18).
 */
export const peopleNoticePrefixes = [
  "pq:",
  "pl:",
  "pa:",
  "pz:",
  "pj:",
  "pe:",
  "pr:",
  "pv:",
  "pk:",
] as const;

/** A card that asks someone to connect or join: it waits out their quiet hours (D2). */
const waitsForMorning = ["pq:", "pl:"] as const;

export function peopleNoticeOf(key: string) {
  if (!peopleNoticePrefixes.some((start) => key.startsWith(start))) {
    return undefined;
  }
  return {
    holdQuiet: waitsForMorning.some((start) => key.startsWith(start)),
  };
}
