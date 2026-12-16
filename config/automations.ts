/**
 * The automation tools' rows in the tools table (wave 8, 8B; decisions AT1 to AT14), kept beside it
 * so `config/control-plane.ts` stays under its cap (IX5), as the monitors' are. Each is behind
 * `features.automations`, off unless a market turns it on and on for the founders at `internal`
 * (FD1). Setting one reads nothing and only ever tells the person, so it is reversible; what a run
 * offers is a tap whose step asks as it always does. Pausing or deleting one is theirs to say, and a
 * market that turns automations off can still do both.
 */
export const automationTools = {
  "automations-create": {
    effectClass: "reversible",
    reads: "own",
    feature: "automations",
    slots: {
      label: "words",
      say: "words",
      url: "url",
      link: "url",
      watchFor: "words",
      phrase: "words",
      origin: "words",
      destination: "words",
      city: "words",
      placeName: "words",
      what: "words",
      calendarTitle: "words",
      belowMinor: "amount",
      fareDates: "date",
      returnOn: "date",
      date: "date",
      opensAt: "date",
      // A recipe of theirs by its name and its figure (the workspace round, HX83). Its line, the
      // `value` a figure is held to, is in the figure's own unit, not minor units, and only
      // decides when to tell them, which moves nothing by itself, so it is not a slot: read as an
      // amount, "over $1000" showed as 10 and was asked about as if a file had said it.
      recipe: "words",
      figure: "words",
    },
  },
  "automations-list": {
    effectClass: "read",
    reads: "own",
    feature: "automations",
  },
  "automations-update": {
    effectClass: "reversible",
    reads: "own",
    slots: {
      id: "id",
      label: "words",
      say: "words",
      url: "url",
      watchFor: "words",
      phrase: "words",
      belowMinor: "amount",
      fareDates: "date",
      date: "date",
      recipe: "words",
      figure: "words",
    },
  },
  // A reminder at a place of theirs only ever tells them, as a reminder at a time does (AT9).
  "remind-at-place": {
    effectClass: "reversible",
    reads: "own",
    feature: "automations",
    slots: { say: "words", placeName: "words" },
  },
  // What the ledger holds about their week, sent to them alone, and the Sunday card on or off (AT12).
  "week-recap": {
    effectClass: "reversible",
    reads: "own",
    feature: "automations",
    slots: {},
  },
} as const;
