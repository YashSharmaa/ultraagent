/**
 * What a button under a monitor's message says when it comes back (decisions WT6 and WT11). A
 * callback carries at most 62 bytes of ours, so it names the monitor by the first eight characters
 * of its id and the action by a letter: `m:<monitor>:s` sends a chaser as it was shown (an errand's,
 * `s<chase time>`, the draft of that time and no other, AE144), `e` asks
 * what to change, `l` asks when to bring it back and `t` and `3` say tomorrow or in three days,
 * `x` stops a watch that goes on, `p1` to `p6` prep the meeting a brief named in that place, and
 * `d1` to `d6` draft the reply owed it named there (F63). Under an errand (er-r56): `c` closes it on
 * their word, `k` shows the close-out and `q<shown time>` sends the text shown then and no other
 * (er-ship, EI2), `g` drafts the next escalation step and `y<digest>` sends the draft whose 16 hex
 * digest it names and no other (esc, EX5; as er-words' EH2 and AE144 for chasers), `f<step>` is
 * their word that they lodged the portal step at that place on the ladder (esc-windows, ESW6), and
 * `n<step>` shows the step at that place that is given only on their choice (ESW7).
 * A tap is input, never proof: whoever reads one checks the monitor is theirs and still waiting
 * on that very thing. Pure.
 */
import type { ButtonRows } from "../ports/channel";
import type { MonitorCopy } from "./model";

export type MonitorAction =
  | {
      readonly kind: "send";
      /** The chase time whose draft the line showed (core-fix, AE144): an errand's chaser. */
      readonly at?: number | undefined;
    }
  | { readonly kind: "edit" }
  | { readonly kind: "later" }
  | { readonly kind: "tomorrow" }
  | { readonly kind: "three_days" }
  | { readonly kind: "stop" }
  /** [Done, close it] under an errand's plain answer (er-r56): their word that it is resolved. */
  | { readonly kind: "close" }
  /** [Tell them it's sorted] under the close: the close-out drafted, nothing sent. */
  | { readonly kind: "sorted" }
  /**
   * [Send it] under the close-out: their yes to exactly the text shown. `at` is when it was shown
   * (er-ship, EI2): a tap sends that text or nothing; a key without it names none and sends nothing.
   */
  | { readonly kind: "send_close_out"; readonly at?: number | undefined }
  /** [Escalate] on the line that earned it (er-r56): the next step drafted, nothing sent. */
  | { readonly kind: "escalate" }
  /**
   * [Send it] under an escalation's draft: their yes to exactly that mail, to that address. `digest`
   * is the 16 hex of the hash over everything it sends (esc, EX5): a tap sends that mail or nothing;
   * a key without one (an earlier build's, which named a time) names no draft and sends nothing.
   */
  | { readonly kind: "send_escalation"; readonly digest?: string | undefined }
  /**
   * [I've lodged it] under a portal step's card (ESW6): their word that they filed the step at this
   * place on the ladder, and no other, so an old card's tap never records a later step.
   */
  | { readonly kind: "lodged"; readonly step: number }
  /** [Take it further] (ESW7): the step at this place, given only on their choice, and no other. */
  | { readonly kind: "further"; readonly step: number }
  | { readonly kind: "prep"; readonly meeting: number }
  | { readonly kind: "draft"; readonly owed: number };

export interface MonitorKey {
  /** The first eight characters of the monitor's id. */
  readonly monitor: string;
  readonly action: MonitorAction;
}

const handle = /^[0-9a-f]{8}$/u;

/** Each simple action's letter, read both ways. */
const letters = {
  send: "s",
  edit: "e",
  later: "l",
  tomorrow: "t",
  three_days: "3",
  stop: "x",
  close: "c",
  sorted: "k",
  send_close_out: "q",
  escalate: "g",
  send_escalation: "y",
} as const satisfies Readonly<
  Record<
    Exclude<MonitorAction["kind"], "prep" | "draft" | "lodged" | "further">,
    string
  >
>;

const simpleKinds = [
  "send",
  "edit",
  "later",
  "tomorrow",
  "three_days",
  "stop",
  "close",
  "sorted",
  "send_close_out",
  "escalate",
  "send_escalation",
] as const satisfies readonly (keyof typeof letters)[];

function letterOf(action: MonitorAction) {
  if (action.kind === "send" && action.at !== undefined) {
    return `s${String(action.at)}`;
  }
  if (action.kind === "send_escalation" && action.digest !== undefined) {
    return `y${action.digest}`;
  }
  if (action.kind === "send_close_out" && action.at !== undefined) {
    return `q${String(action.at)}`;
  }
  if (action.kind === "lodged") return `f${String(action.step)}`;
  if (action.kind === "further") return `n${String(action.step)}`;
  if (action.kind === "prep") return `p${String(action.meeting)}`;
  if (action.kind === "draft") return `d${String(action.owed)}`;
  return letters[action.kind];
}

export function monitorKey(monitorId: string, action: MonitorAction) {
  return `m:${monitorId.slice(0, 8)}:${letterOf(action)}`;
}

/** A key read back, or nothing when it is not one of ours. */
export function readMonitorKey(value: string): MonitorKey | undefined {
  const [prefix, monitor, letter, extra] = value.split(":");
  if (
    prefix !== "m" ||
    extra !== undefined ||
    monitor === undefined ||
    !handle.test(monitor) ||
    letter === undefined
  ) {
    return undefined;
  }
  const kind = simpleKinds.find((each) => letters[each] === letter);
  if (kind !== undefined) return { monitor, action: { kind } };
  const at = /^s(\d{1,16})$/u.exec(letter)?.[1];
  if (at !== undefined) {
    return { monitor, action: { kind: "send", at: Number(at) } };
  }
  const digest = /^y([0-9a-f]{16})$/u.exec(letter)?.[1];
  if (digest !== undefined) {
    return { monitor, action: { kind: "send_escalation", digest } };
  }
  // An earlier build's [Send it] named its draft by a time: it names no draft now (esc, EX5).
  if (/^y\d{1,15}$/u.test(letter)) {
    return { monitor, action: { kind: "send_escalation" } };
  }
  const shown = /^q(\d{1,16})$/u.exec(letter)?.[1];
  if (shown !== undefined) {
    return { monitor, action: { kind: "send_close_out", at: Number(shown) } };
  }
  // A ladder holds at most eight steps (`sent`'s own cap), so a place is one digit, 0 to 7.
  const lodged = /^f([0-7])$/u.exec(letter)?.[1];
  if (lodged !== undefined) {
    return { monitor, action: { kind: "lodged", step: Number(lodged) } };
  }
  const further = /^n([0-7])$/u.exec(letter)?.[1];
  if (further !== undefined) {
    return { monitor, action: { kind: "further", step: Number(further) } };
  }
  const prep = /^p([1-6])$/u.exec(letter)?.[1];
  if (prep !== undefined) {
    return { monitor, action: { kind: "prep", meeting: Number(prep) } };
  }
  const draft = /^d([1-6])$/u.exec(letter)?.[1];
  return draft === undefined
    ? undefined
    : { monitor, action: { kind: "draft", owed: Number(draft) } };
}

/**
 * A chaser's three buttons, on one row (WT6). An errand's [Send] carries the chase time whose draft
 * the line shows (AE144), so it sends that draft, to whom it showed, or says it is out of date.
 */
export function chaseButtons(
  monitorId: string,
  copy: MonitorCopy,
  at?: number
): ButtonRows {
  return [
    [
      {
        kind: "callback",
        label: copy.buttonSend,
        value: monitorKey(monitorId, { kind: "send", at }),
      },
      {
        kind: "callback",
        label: copy.buttonEdit,
        value: monitorKey(monitorId, { kind: "edit" }),
      },
      {
        kind: "callback",
        label: copy.buttonLater,
        value: monitorKey(monitorId, { kind: "later" }),
      },
    ],
  ];
}

/**
 * One more button on an errand's line (er-r56): [Done, close it], [Tell them it's sorted],
 * [Escalate] or a close-out's [Send it], which carries the time its text was shown (er-ship, EI2).
 */
export function errandButton(
  monitorId: string,
  kind: "close" | "sorted" | "send_close_out" | "escalate",
  copy: MonitorCopy,
  shown?: number
) {
  const label = {
    close: copy.buttonDone,
    sorted: copy.buttonTellSorted,
    send_close_out: copy.buttonSendIt,
    escalate: copy.buttonEscalate,
  }[kind];
  return {
    kind: "callback" as const,
    label,
    value: monitorKey(
      monitorId,
      kind === "send_close_out" ? { kind, at: shown } : { kind }
    ),
  };
}

/**
 * An escalation's [Send it] (esc, EX5): it names the digest of the mail its draft card showed, so a
 * tap sends exactly that mail or nothing. 2 + 8 + 1 + 1 + 16 = 28 bytes of the 62.
 */
export function escalationSendButton(
  monitorId: string,
  copy: MonitorCopy,
  digest: string
) {
  return {
    kind: "callback" as const,
    label: copy.buttonSendIt,
    value: monitorKey(monitorId, { kind: "send_escalation", digest }),
  };
}

/**
 * A portal step's [I've lodged it] (ESW6) or the [Take it further] of a step given on their choice
 * (ESW7), each naming the step's place on the ladder: 2 + 8 + 1 + 2 = 13 bytes of the 62.
 */
export function escalationStepButton(
  monitorId: string,
  copy: MonitorCopy,
  kind: "lodged" | "further",
  step: number
) {
  return {
    kind: "callback" as const,
    label: kind === "lodged" ? copy.buttonLodged : copy.buttonFurther,
    value: monitorKey(monitorId, { kind, step }),
  };
}

/** A line's buttons with one more on its first row, or a row of its own where it had none. */
export function withButton(
  rows: ButtonRows | undefined,
  button: ReturnType<typeof errandButton>
): ButtonRows {
  const [first, ...rest] = rows ?? [];
  return first === undefined ? [[button]] : [[...first, button], ...rest];
}

/** [Later]'s two answers (WT6). */
export function laterButtons(monitorId: string, copy: MonitorCopy): ButtonRows {
  return [
    [
      {
        kind: "callback",
        label: copy.buttonTomorrow,
        value: monitorKey(monitorId, { kind: "tomorrow" }),
      },
      {
        kind: "callback",
        label: copy.buttonInThreeDays,
        value: monitorKey(monitorId, { kind: "three_days" }),
      },
    ],
  ];
}

/**
 * An alert's buttons: [Yes, go ahead] where it offers to act, as a yes the offer reads in code
 * (`o:1`, CC1), and [Stop watching] under one that keeps going.
 */
export function alertButtons(input: {
  readonly monitorId: string;
  readonly offerKey: string | undefined;
  readonly keeps: boolean;
  readonly copy: MonitorCopy;
}): ButtonRows | undefined {
  const row = [
    ...(input.offerKey === undefined
      ? []
      : [
          {
            kind: "callback" as const,
            label: input.copy.buttonGoAhead,
            value: input.offerKey,
          },
        ]),
    ...(input.keeps
      ? [
          {
            kind: "callback" as const,
            label: input.copy.buttonStop,
            value: monitorKey(input.monitorId, { kind: "stop" }),
          },
        ]
      : []),
  ];
  return row.length === 0 ? undefined : [row];
}

/** A brief's [Prep 1] [Prep 2] under it, one per meeting it named with other people (WT11). */
export function prepButtons(input: {
  readonly monitorId: string;
  readonly meetings: number;
  readonly copy: MonitorCopy;
}): ButtonRows | undefined {
  const count = Math.min(Math.max(0, input.meetings), 6);
  if (count === 0) return undefined;
  return [
    Array.from({ length: count }, (_, index) => ({
      kind: "callback" as const,
      label: input.copy.buttonPrep.replaceAll("{{n}}", String(index + 1)),
      value: monitorKey(input.monitorId, {
        kind: "prep",
        meeting: index + 1,
      }),
    })),
  ];
}

/** A brief's [Draft 1] [Draft 2] under it, one per reply owed it named, in its order (F63). */
export function draftButtons(input: {
  readonly monitorId: string;
  readonly owed: number;
  readonly copy: MonitorCopy;
}): ButtonRows | undefined {
  const count = Math.min(Math.max(0, input.owed), 6);
  if (count === 0) return undefined;
  return [
    Array.from({ length: count }, (_, index) => ({
      kind: "callback" as const,
      label: input.copy.buttonDraft.replaceAll("{{n}}", String(index + 1)),
      value: monitorKey(input.monitorId, { kind: "draft", owed: index + 1 }),
    })),
  ];
}

/**
 * What a [Draft n] goes on as, in full (F63, decision CWK9): a reply in their voice needs a model,
 * so the tap is their words, as the inbox card's [Draft] is (WK5). It names the thread and the
 * mailbox the brief kept, ids only, so `mail-draft-reply` answers the very email the brief named.
 * Undefined where the brief named no reply owed in that place.
 */
export function owedDraftWords(
  owed:
    | readonly {
        readonly threadId: string;
        readonly mailbox: "google" | "microsoft";
      }[]
    | undefined,
  place: number
) {
  const named = owed?.[place - 1];
  if (named === undefined) return undefined;
  const where = named.mailbox === "microsoft" ? "Outlook" : "Gmail";
  return `Draft my reply to the email I owe from my brief ([Draft ${String(place)}]): thread ${named.threadId} in my ${where} (provider ${named.mailbox}). Answer what it asks, in my voice, and show me before anything is sent.`;
}
