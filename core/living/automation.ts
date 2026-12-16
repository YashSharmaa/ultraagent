/**
 * An automation's card (bet 14, decision AT5; A-10): one living message, in its own topic where the
 * chat has them, that says what it is in four plain lines (when it runs, what it looks at, what it
 * tells them, what still asks them first), when it runs next, and its last few runs, with [Run now]
 * [Pause] [Edit] [Delete] under it. A countdown's card counts down instead (G4), with the official
 * page on its button and the line that it never books. Drawn from rows, so any replica draws the
 * same card, and `content` leaves the clock out so only a real change counts as news (LM5). Pure.
 */
import type { ButtonRows } from "../ports/channel";
import type { AutomationCopy } from "../automations/copy";
import { cardButtons } from "../automations/keys";
import type { AutomationSpec, AutomationStatus } from "../automations/model";
import { automationLimits } from "../automations/model";
import { codeDeliveryAt } from "../automations/timing";
import {
  alarmsText,
  asksText,
  countdownLeft,
  fill,
  looksText,
  momentShown,
  tellsText,
  whenText,
} from "../automations/words";
import { siteOf } from "../browser/domains";

interface AutomationCardRun {
  /** Epoch ms it ran. */
  readonly at: number;
  /** What it came to, in code's words, as its record keeps it. */
  readonly line: string;
}

export interface AutomationCardInput {
  readonly id: string;
  /** Its #n, where it has one. */
  readonly handle?: number | undefined;
  readonly label: string;
  readonly spec: AutomationSpec;
  readonly status: AutomationStatus;
  /** Epoch ms of its next run, while it has one. */
  readonly nextRunAt?: number | undefined;
  /** Newest first. */
  readonly runs: readonly AutomationCardRun[];
  readonly zone: string;
  readonly now: number;
  readonly copy: AutomationCopy;
}

export interface AutomationCard {
  readonly text: string;
  /** The same without what only the clock changes. */
  readonly content: string;
  readonly buttons?: ButtonRows | undefined;
  /** Its last state: it takes no more changes. */
  readonly settled: boolean;
}

const endedStatuses: ReadonlySet<AutomationStatus> = new Set([
  "done",
  "deleted",
  "expired",
  "failed",
]);

function whyEnded(status: AutomationStatus) {
  switch (status) {
    case "deleted":
      return "you deleted it";
    case "expired":
      return "its time ran out";
    case "failed":
      return "it couldn't read what it watches";
    default:
      return "it's done";
  }
}

function linkOf(url: string | undefined) {
  if (url === undefined) return undefined;
  try {
    return { site: siteOf(new URL(url).hostname), url };
  } catch {
    return undefined;
  }
}

/** The card, as it shows now. */
export function automationCard(input: AutomationCardInput): AutomationCard {
  const { spec, copy, now, zone } = input;
  const settled = endedStatuses.has(input.status);
  const paused = input.status === "paused";
  const head =
    input.handle === undefined
      ? input.label
      : `#${String(input.handle)} ${input.label}`;
  if (spec.kind === "countdown") {
    const opens = fill(copy.countdownOpens, {
      when: momentShown(spec.opensAt, zone),
    });
    const top = [head, fill(copy.countdownHead, { what: spec.what }), opens];
    const tail = [
      ...(settled
        ? [fill(copy.cardEnded, { why: whyEnded(input.status) })]
        : []),
      fill(copy.countdownRings, { alarms: alarmsText(spec) }),
      copy.countdownNever,
    ];
    // The time left moves with the clock alone, so it is no news by itself.
    const content = [...top, ...tail].join("\n");
    const text = settled
      ? content
      : [...top, countdownLeft(spec, now, copy), ...tail].join("\n");
    return {
      text,
      content,
      buttons: cardButtons({
        id: input.id,
        kind: "countdown",
        paused,
        settled: settled || spec.opensAt <= now,
        link: linkOf(spec.link),
        copy,
      }),
      settled,
    };
  }
  const lines = [
    head,
    fill(copy.cardWhen, { when: whenText(spec.trigger, copy) }),
    fill(copy.cardLooks, { what: looksText(spec.read, copy) }),
    fill(copy.cardTells, { what: tellsText(spec, copy) }),
    fill(copy.cardAsks, { what: asksText(spec.commit, copy) }),
  ];
  if (settled) {
    lines.push(fill(copy.cardEnded, { why: whyEnded(input.status) }));
  } else if (paused) {
    lines.push(copy.cardPaused);
  } else if (
    input.nextRunAt !== undefined &&
    spec.trigger.kind === "schedule"
  ) {
    // A recipe starts in a window before its time, so it is ready then: what they read is the time
    // they are told, the one When says, not its early start.
    const next =
      spec.read.kind === "code"
        ? codeDeliveryAt({
            trigger: spec.trigger,
            zone,
            startedAt: input.nextRunAt,
          })
        : input.nextRunAt;
    lines.push(fill(copy.cardNext, { when: momentShown(next, zone) }));
  }
  const runs = input.runs.slice(0, automationLimits.runsShown);
  lines.push("");
  if (runs.length === 0) {
    lines.push(copy.cardNoRuns);
  } else {
    lines.push(copy.cardRuns);
    for (const run of runs) {
      lines.push(
        `• ${fill(copy.runLine, { when: momentShown(run.at, zone), what: run.line })}`
      );
    }
  }
  const text = lines.join("\n");
  return {
    text,
    // Nothing on a standing card moves with the clock alone.
    content: text,
    buttons: cardButtons({
      id: input.id,
      kind: "standing",
      paused,
      settled,
      // A recipe on their days ends with [Stop]: the recipe stays kept, its days end (9B, WS-34).
      code: spec.read.kind === "code",
      copy,
    }),
    settled,
  };
}
