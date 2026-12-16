/**
 * The circle tools' rows in the tools table (wave 9, 9A; decisions CR1 to CR14), kept beside it so
 * `config/control-plane.ts` stays under its cap (IX5). Each is behind `features.circles`, off where
 * a market opens and on for the founders at `internal` (FD1), apart from seeing, stopping,
 * leaving and asking to change a line, which anyone with a circle keeps; where it is off, a
 * circle's button only declines or ends (`agent/lib/circles/door.ts`, cold audit 34). Nothing here
 * is shared until both people said yes; a line to someone else goes in code's fixed words to a
 * person who agreed to get it.
 */
export const circleTools = {
  // Makes a code and a link sent only to them: nothing reaches anyone until both say yes.
  "circle-invite": {
    effectClass: "reversible",
    reads: "own",
    feature: "circles",
    slots: { called: "words" },
  },
  "circle-list": { effectClass: "read", reads: "own" },
  // Asking a line goes to the other person in their own chat; stopping and leaving are at once.
  "circle-change": {
    effectClass: "reversible",
    reads: "own",
    slots: { person: "recipient" },
  },
  // Finding the time is `find-time`'s circle route (AGR-s1-2), in `config/tools.ts`.
  // Asked of the other in their own chat; their yes writes to both calendars.
  "circle-propose-time": {
    effectClass: "irreversible",
    reads: "own",
    port: "calendar",
    feature: "circles",
    slots: { person: "recipient", start: "date" },
  },
  // An "about" line to someone who agreed to get them, in fixed words.
  "eta-send": {
    effectClass: "reversible",
    reads: "own",
    feature: "circles",
    slots: { person: "recipient", place: "words" },
  },
  "care-reminder-set": {
    effectClass: "reversible",
    reads: "own",
    feature: "circles",
    slots: { person: "recipient", words: "words", at: "date" },
  },
  // Lists the reminders someone in their circle set for them, in that person's words (G38, SCX1).
  "care-reminders": {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "person_message",
    slots: { id: "id" },
  },
  "simple-mode": {
    effectClass: "reversible",
    reads: "own",
    feature: "circles",
    slots: {},
  },
  // Reads the message they forwarded and answers them alone, never "safe".
  "scam-check": { effectClass: "read", reads: "own", feature: "circles" },
  // People messaging (PX2, PX8, PX9, PX13): a name, a request by name, groups,
  // and control. A request is a card the other person answers in their own chat, like
  // circle-invite. Every people tool is behind `peopleMessaging`, block and forget too (PXI3).
  "people-name": {
    effectClass: "reversible",
    reads: "own",
    feature: "peopleMessaging",
    slots: { name: "words" },
  },
  "people-request": {
    effectClass: "reversible",
    reads: "own",
    feature: "peopleMessaging",
    slots: { to: "recipient" },
  },
  "people-group": {
    effectClass: "reversible",
    reads: "own",
    feature: "peopleMessaging",
    slots: { group: "words", members: "recipient", newName: "words" },
  },
  "people-change": {
    effectClass: "reversible",
    reads: "own",
    feature: "peopleMessaging",
    slots: { person: "recipient" },
  },
  // People messaging (PX3, PX4, PX10), from builders relay and relay2: their own words, a GIF made
  // from them and a file on this same message behind the 20 s undo; things of theirs, asked every
  // time; and taking back what was sent.
  "people-say": {
    effectClass: "reversible",
    reads: "own",
    feature: "peopleMessaging",
    slots: {
      to: "recipient",
      words: "words",
      gif: "words",
      gifEmoji: "words",
      attached: "id",
    },
  },
  "people-send": {
    effectClass: "irreversible",
    reads: "own",
    feature: "peopleMessaging",
    slots: { to: "recipient", words: "words", things: "id" },
  },
  "people-forget": {
    effectClass: "reversible",
    reads: "own",
    feature: "peopleMessaging",
    slots: { person: "recipient", since: "date" },
  },
} as const;
