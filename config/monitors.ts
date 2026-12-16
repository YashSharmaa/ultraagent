/**
 * The monitor tools' rows in the tools table (wave 4, E, decisions MN1 to MN9; wave 7's briefs, prep
 * and chasers, WT1 to WT14), kept beside it so
 * `config/control-plane.ts` stays under its cap (IX5). Each is behind `features.monitors`, off
 * unless a market turns it on. Making one reads the page, mail or calendar it watches through
 * that port's own gate, and only ever tells the person, so it is reversible; checking faster than
 * hourly asks first. Stopping one is theirs to say.
 */
export const monitorTools = {
  // Its first look says what is there now: a page's title and a product's name as the page has
  // them, a mail's subject, an event's title (SCX1). Most kinds watch a page, so it is read as one.
  "monitors-create": {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "web_page",
    feature: "monitors",
    slots: {
      url: "url",
      belowMinor: "amount",
      from: "words",
      threadId: "id",
      eventId: "id",
      watchFor: "words",
      label: "words",
      // Wave 7 (decisions WT2, WT3, WT5): a fare's airports and dates, a slot's day and times,
      // and a chaser's time and what it is about.
      origin: "words",
      destination: "words",
      dates: "words",
      returnOn: "date",
      times: "words",
      date: "date",
      chaseBy: "date",
      about: "words",
      // Round 7 (R7-12, R7-13): a subject watch's words, and the things its alert reads out.
      subject: "words",
      pull: "words",
    },
  },
  // Each one's label, and a filed trip's, bill's or order's label is the title its mail gave it
  // (`filedName`), so both read as mail (SCY2).
  "monitors-list": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    feature: "monitors",
  },
  // A market that turns monitors off can still stop what is there. It hands back the label too.
  "monitors-update": {
    effectClass: "reversible",
    reads: "outside",
    screenAs: "email",
    slots: { id: "id", chaseBy: "date" },
  },
  // A brief at a time of theirs only ever tells them (WT9), as a reminder does.
  "briefs-set": {
    effectClass: "reversible",
    reads: "own",
    feature: "monitors",
    slots: { label: "words" },
  },
  // The prep brief reads their calendar, mail and the news, and tells only them (WT12).
  "prep-brief": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    feature: "monitors",
  },
  // What they sent that got no reply: it only reads (W-17).
  "chasers-find": {
    effectClass: "read",
    reads: "outside",
    screenAs: "email",
    feature: "monitors",
  },
} as const;
