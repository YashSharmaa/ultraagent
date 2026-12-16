/**
 * What a button of ours about a group says when it comes back (decisions GR7 to GR14). A callback
 * carries at most 62 bytes of ours, so it names a poll, a split or a group by the first eight
 * characters of its id, and never by words. A tap is input, never proof: whoever reads one checks
 * the poll, split or group is the tapper's to act on. In a group the room's taps are votes or
 * claims and nothing else; only the person the agent works for acts through one. Pure.
 */

/** The eight characters of an id a key carries. */
const shortPattern = /^[0-9a-f]{8}$/u;

function shortGroupId(id: string) {
  return id.replaceAll("-", "").slice(0, 8).toLowerCase();
}

/** A tap on a split card: a claim anyone can make, or something only the owner does. */
export type SplitTap =
  /** "I've paid" on one share: a claim, kept as one, by whoever tapped (GR7). */
  | { readonly kind: "claim"; readonly split: string; readonly share: number }
  /** The owner's own view of who has paid, as a private word (GR10). */
  | { readonly kind: "manage"; readonly split: string }
  /** The owner says this share is paid. */
  | { readonly kind: "confirm"; readonly split: string; readonly share: number }
  /** The owner asks for one reminder to this share, in the group. */
  | { readonly kind: "nudge"; readonly split: string; readonly share: number }
  | { readonly kind: "cancel"; readonly split: string };

export type PollTap =
  /** The owner ends a poll before its time. */
  | { readonly kind: "end"; readonly poll: string }
  /** The owner takes the winner's next step, in their own chat. */
  | { readonly kind: "follow"; readonly poll: string }
  | { readonly kind: "skip"; readonly poll: string };

export type RoomTap =
  /** After someone new joined: show the owner's pay details there again (GR14). */
  | { readonly kind: "show"; readonly group: string }
  | { readonly kind: "hide"; readonly group: string }
  /** What was paused there carries on, though the owner has left (GR13). */
  | { readonly kind: "carry"; readonly group: string }
  /** The agent leaves too, and what it held there goes. */
  | { readonly kind: "leave"; readonly group: string }
  /** What was paused there is dropped. */
  | { readonly kind: "drop"; readonly group: string };

export type GroupTap =
  | ({ readonly on: "split" } & SplitTap)
  | ({ readonly on: "poll" } & PollTap)
  | ({ readonly on: "room" } & RoomTap);

/** Each kind and the one letter a key carries for it. */
const splitLetters: readonly (readonly [SplitTap["kind"], string])[] = [
  ["claim", "p"],
  ["manage", "m"],
  ["confirm", "c"],
  ["nudge", "n"],
  ["cancel", "x"],
];
const pollLetters: readonly (readonly [PollTap["kind"], string])[] = [
  ["end", "e"],
  ["follow", "b"],
  ["skip", "k"],
];
const roomLetters: readonly (readonly [RoomTap["kind"], string])[] = [
  ["show", "y"],
  ["hide", "h"],
  ["carry", "g"],
  ["leave", "l"],
  ["drop", "z"],
];

function letterOf<T extends string>(
  letters: readonly (readonly [T, string])[],
  kind: T
) {
  return letters.find(([each]) => each === kind)?.[1] ?? "";
}

function kindOf<T extends string>(
  letters: readonly (readonly [T, string])[],
  letter: string
) {
  return letters.find(([, each]) => each === letter)?.[0];
}

export function splitKey(tap: SplitTap) {
  const share =
    tap.kind === "claim" || tap.kind === "confirm" || tap.kind === "nudge"
      ? `:${String(tap.share)}`
      : "";
  return `g:s${shortGroupId(tap.split)}:${letterOf(splitLetters, tap.kind)}${share}`;
}

export function pollKey(tap: PollTap) {
  return `g:p${shortGroupId(tap.poll)}:${letterOf(pollLetters, tap.kind)}`;
}

export function roomKey(tap: RoomTap) {
  return `g:r${shortGroupId(tap.group)}:${letterOf(roomLetters, tap.kind)}`;
}

/** A tap's key read back, or undefined for one that is not ours or not well formed. */
export function readGroupKey(value: string): GroupTap | undefined {
  const match =
    /^g:(?<on>[spr])(?<short>[0-9a-f]{8}):(?<letter>[a-z])(?::(?<n>[0-9]))?$/u.exec(
      value
    );
  const groups = match?.groups;
  if (!groups || !shortPattern.test(groups.short ?? "")) return undefined;
  const short = groups.short ?? "";
  const letter = groups.letter ?? "";
  const n = groups.n === undefined ? undefined : Number(groups.n);
  if (groups.on === "s") {
    const kind = kindOf(splitLetters, letter);
    if (kind === undefined) return undefined;
    if (kind === "claim" || kind === "confirm" || kind === "nudge") {
      return n === undefined
        ? undefined
        : { on: "split", kind, split: short, share: n };
    }
    return n === undefined ? { on: "split", kind, split: short } : undefined;
  }
  if (n !== undefined) return undefined;
  if (groups.on === "p") {
    const kind = kindOf(pollLetters, letter);
    return kind === undefined ? undefined : { on: "poll", kind, poll: short };
  }
  const kind = kindOf(roomLetters, letter);
  return kind === undefined ? undefined : { on: "room", kind, group: short };
}

/** Whether a tap only the person the agent works for may make (GR7). Everything but a claim. */
export function onlyTheOwnerTaps(tap: GroupTap) {
  return !(tap.on === "split" && tap.kind === "claim");
}
