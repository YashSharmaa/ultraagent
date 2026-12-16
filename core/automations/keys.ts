/**
 * The buttons under an automation's card and a run's next step, read at the door's tap path with
 * no model (decision AT6). `n:<automation>:<letter>` carries eight characters of its id and what the
 * tap does: run it now, pause, resume, edit, delete (asked once), and the answer to that ask. A
 * run's next commit step is `n:<run>:c<y|n>`: a yes to exactly what it showed, or a no. The weekly
 * recap's undo buttons are `n:q<what>:<id>`. One letter, as every channel's callback must start
 * (`buttonIsValid`), and one no other key reads.
 */
import type { ButtonRows } from "../ports/channel";
import type { AutomationCopy } from "./copy";
import { shortAutomationId } from "./model";
import { fill } from "./words";

const actions = [
  "run",
  "pause",
  "resume",
  "edit",
  "delete",
  "delete_yes",
  "delete_no",
] as const;
export type AutomationTap = (typeof actions)[number];

const letters: Readonly<Record<AutomationTap, string>> = {
  run: "r",
  pause: "p",
  resume: "u",
  edit: "e",
  delete: "d",
  delete_yes: "y",
  delete_no: "k",
};
const tapOfLetter: ReadonlyMap<string, AutomationTap> = new Map(
  actions.map((action) => [letters[action], action])
);

function automationKey(id: string, tap: AutomationTap) {
  return `n:${shortAutomationId(id)}:${letters[tap]}`;
}

export function readAutomationKey(
  value: string
): { readonly automation: string; readonly tap: AutomationTap } | undefined {
  const match = /^n:([0-9a-f]{8}):([a-z])$/u.exec(value);
  const tap = match?.[2] === undefined ? undefined : tapOfLetter.get(match[2]);
  if (!match?.[1] || tap === undefined) return undefined;
  return { automation: match[1], tap };
}

/** A run's next step, answered: `n:<run>:c<y|n>`. */
export function commitStepKey(runId: string, answer: "y" | "n") {
  return `n:${shortAutomationId(runId)}:c${answer}`;
}

export function readCommitStepKey(
  value: string
): { readonly run: string; readonly yes: boolean } | undefined {
  const match = /^n:([0-9a-f]{8}):c([yn])$/u.exec(value);
  if (!match?.[1] || match[2] === undefined) return undefined;
  return { run: match[1], yes: match[2] === "y" };
}

/** The card's buttons, by where it is. Settled, it has none. */
export function cardButtons(input: {
  readonly id: string;
  readonly kind: "standing" | "countdown";
  readonly paused: boolean;
  readonly settled: boolean;
  readonly link?: { readonly site: string; readonly url: string } | undefined;
  /** Its read step is a recipe of theirs: its last button is [Stop], for the days it runs on. */
  readonly code?: boolean | undefined;
  readonly copy: AutomationCopy;
}): ButtonRows | undefined {
  const { id, copy } = input;
  if (input.settled) return undefined;
  const callback = (label: string, tap: AutomationTap) => ({
    kind: "callback" as const,
    label,
    value: automationKey(id, tap),
  });
  if (input.kind === "countdown") {
    return [
      [
        ...(input.link === undefined
          ? []
          : [
              {
                kind: "url" as const,
                label: fill(copy.buttonOpen, { site: input.link.site }),
                value: input.link.url,
              },
            ]),
        callback(copy.buttonDelete, "delete"),
      ],
    ];
  }
  return [
    [
      callback(copy.buttonRunNow, "run"),
      input.paused
        ? callback(copy.buttonResume, "resume")
        : callback(copy.buttonPause, "pause"),
    ],
    [
      callback(copy.buttonEdit, "edit"),
      callback(
        input.code === true ? copy.buttonStop : copy.buttonDelete,
        "delete"
      ),
    ],
  ];
}

/** The two answers to "Delete it?". */
export function deleteButtons(id: string, copy: AutomationCopy): ButtonRows {
  return [
    [
      {
        kind: "callback",
        label: copy.deleteYes,
        value: automationKey(id, "delete_yes"),
      },
      {
        kind: "callback",
        label: copy.deleteNo,
        value: automationKey(id, "delete_no"),
      },
    ],
  ];
}

/** The answers to a run's next step: add it to the calendar, or not. */
export function commitStepButtons(
  runId: string,
  copy: AutomationCopy
): ButtonRows {
  return [
    [
      {
        kind: "callback",
        label: copy.calendarYes,
        value: commitStepKey(runId, "y"),
      },
      {
        kind: "callback",
        label: copy.calendarNo,
        value: commitStepKey(runId, "n"),
      },
    ],
  ];
}
