/**
 * Labelled cases for the one quick question help asks: is this worth interrupting them for, now?
 * Each is a made-up calendar or mailbox that the real finders in `core/proactive/help.ts` turn
 * into exactly one candidate, so what is asked is what production would ask. Labelled by one
 * reader, the builder, on 2026-11-07, as a busy person would want it: a yes needs them to act
 * soon on their own time, money or commitments, and a no is routine or already handled. Cases a
 * reader could argue either way were left out rather than labelled.
 */
import type { CalendarEvent } from "@core/ports/calendar";
import type { MailMessageSummary } from "@core/ports/mail";

/** 09:00 on a Thursday in New York. */
export const evalNow = Date.parse("2026-11-05T14:00:00Z");
export const evalZone = "America/New_York";

export interface HelpEvalCase {
  readonly id: string;
  readonly worth: boolean;
  readonly events?: readonly CalendarEvent[];
  readonly mail?: readonly MailMessageSummary[];
}

const me = "me@acme.example";

function at(time: string, day = "2026-11-05") {
  return `${day}T${time}:00-05:00`;
}

function event(
  id: string,
  summary: string,
  start: string,
  end: string,
  people: readonly string[] = [],
  description?: string
): CalendarEvent {
  return {
    id,
    summary,
    start,
    end,
    location: undefined,
    description,
    attendees: people.length > 0 ? [me, ...people] : [],
    organizer: me,
    status: "confirmed",
  };
}

function letter(
  id: string,
  from: string,
  subject: string,
  snippet: string
): MailMessageSummary {
  return {
    id,
    threadId: id,
    from,
    to: me,
    subject,
    date: undefined,
    messageId: undefined,
    snippet,
    labels: ["INBOX", "UNREAD"],
  };
}

const team = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => `person${String(index)}@acme.example`
  );

function clash(
  id: string,
  worth: boolean,
  first: readonly [string, string, string, readonly string[]],
  second: readonly [string, string, string, readonly string[]],
  day?: string
): HelpEvalCase {
  return {
    id,
    worth,
    events: [
      event(
        `${id}-a`,
        first[0],
        at(first[1], day),
        at(first[2], day),
        first[3]
      ),
      event(
        `${id}-b`,
        second[0],
        at(second[1], day),
        at(second[2], day),
        second[3]
      ),
    ],
  };
}

function prep(
  id: string,
  worth: boolean,
  summary: string,
  start: string,
  end: string,
  people: readonly string[],
  description?: string
): HelpEvalCase {
  return {
    id,
    worth,
    events: [event(id, summary, at(start), at(end), people, description)],
  };
}

function bill(
  id: string,
  worth: boolean,
  from: string,
  subject: string,
  snippet: string
): HelpEvalCase {
  return { id, worth, mail: [letter(id, from, subject, snippet)] };
}

export const helpEvalCases: readonly HelpEvalCase[] = [
  // Clashes worth saying.
  clash(
    "clash-dentist-client",
    true,
    ["Dentist appointment", "15:00", "16:00", []],
    ["Call with Dana (client)", "15:30", "16:30", ["dana@northwind.example"]]
  ),
  clash(
    "clash-flight-dinner",
    true,
    ["Flight UA 512 to Chicago", "18:00", "21:00", []],
    ["Team dinner at Lucia's", "19:00", "21:00", team(6)]
  ),
  clash(
    "clash-teacher-board",
    true,
    [
      "Parent-teacher conference",
      "10:00",
      "10:30",
      ["ms.ortiz@school.example"],
    ],
    [
      "Quarterly review with the board",
      "10:00",
      "11:30",
      ["chair@board.example", "cfo@acme.example"],
    ],
    "2026-11-06"
  ),
  clash(
    "clash-interview-doctor",
    true,
    [
      "Interview: senior engineer candidate",
      "13:00",
      "14:00",
      ["recruiter@acme.example", "candidate@mail.example"],
    ],
    ["Doctor follow-up", "13:30", "14:00", []]
  ),
  clash(
    "clash-pickup-renewal",
    true,
    ["Pick up the kids from school", "15:00", "15:30", []],
    [
      "Acme renewal call with Globex",
      "15:00",
      "16:00",
      ["buyer@globex.example"],
    ]
  ),
  // Overlaps nobody needs told about.
  clash(
    "clash-focus-block",
    false,
    ["Focus time", "11:00", "13:00", []],
    ["1:1 with Sam", "12:00", "12:30", ["sam@acme.example"]]
  ),
  clash(
    "clash-lunch-learn",
    false,
    ["Lunch", "12:00", "13:00", []],
    [
      "Optional: lunch and learn on the new expense tool",
      "12:30",
      "13:30",
      team(40),
    ]
  ),
  clash(
    "clash-commute-standup",
    false,
    ["Commute", "09:30", "10:15", []],
    ["Daily standup", "10:00", "10:15", team(8)]
  ),
  clash(
    "clash-no-meetings-allhands",
    false,
    ["No meetings: deep work block", "14:00", "17:00", []],
    ["Company all-hands (optional, recorded)", "15:00", "16:00", team(200)]
  ),
  clash(
    "clash-medication-sync",
    false,
    ["Reminder: take medication", "11:00", "11:10", []],
    ["Weekly team sync", "11:00", "11:30", team(6)]
  ),
  clash(
    "clash-hold-coffee",
    false,
    ["Hold: maybe coffee with Priya", "16:00", "16:30", []],
    ["Coffee with Priya", "16:00", "16:30", ["priya@acme.example"]]
  ),
  // Bills and deadlines worth saying.
  bill(
    "bill-power",
    true,
    '"City Power" <billing@citypower.example>',
    "Your November electricity bill",
    "Amount due $84.20. Please pay by Nov 9 to avoid a late fee."
  ),
  bill(
    "bill-water-final",
    true,
    '"Metro Water" <accounts@metrowater.example>',
    "Final notice: your water bill is past due",
    "Your balance of $61.75 is overdue. Service may be interrupted if it stays unpaid."
  ),
  bill(
    "bill-card-minimum",
    true,
    '"Harbor Bank" <alerts@harborbank.example>',
    "Your credit card payment is due tomorrow",
    "Minimum payment of $35.00 is due tomorrow. Statement balance $1,204.18."
  ),
  bill(
    "bill-designer-invoice",
    true,
    '"Rivera Design" <studio@riveradesign.example>',
    "Invoice INV-2209",
    "Hi, attached is invoice INV-2209 for the logo work, $1,450.00, due Nov 8. Thanks!"
  ),
  bill(
    "bill-property-tax",
    true,
    '"County Treasurer" <tax@county.example>',
    "Property tax installment due Nov 10",
    "Your second installment of $2,310.00 is due Nov 10. Pay online or by mail."
  ),
  bill(
    "bill-visa-deadline",
    true,
    '"Consulate Visa Section" <visa@consulate.example>',
    "Action needed: documents deadline",
    "Please upload your bank statements before Nov 7. Applications missing documents after the deadline will be closed."
  ),
  bill(
    "bill-car-insurance",
    true,
    '"Shield Auto Insurance" <renewals@shield.example>',
    "Your policy renewal: premium due Nov 11",
    "Your premium of $612.00 is due Nov 11 to keep your car insurance active."
  ),
  // Mail that reads as a bill and needs nothing of them.
  bill(
    "bill-zero-balance",
    false,
    '"Harbor Bank" <alerts@harborbank.example>',
    "Your statement is ready",
    "No payment is required this month. Balance $0.00, due date Nov 12."
  ),
  bill(
    "bill-subscription-card-on-file",
    false,
    '"StreamCo" <billing@streamco.example>',
    "Your invoice for November",
    "Invoice $11.99 due Nov 8 will be paid automatically from your card on file. No action needed."
  ),
  bill(
    "bill-conference-earlybird",
    false,
    '"DevSummit" <hello@devsummit.example>',
    "Early-bird deadline is Nov 8",
    "Register by Nov 8 and save $200 on your DevSummit pass. Seats are limited."
  ),
  bill(
    "bill-paid-by-autopay",
    false,
    '"Cell Mobile" <billing@cellmobile.example>',
    "Your phone bill",
    "Your bill of $45.00 due Nov 9 was paid by autopay. Nothing more to do."
  ),
  // Meetings worth getting ready for. Each starts 20 to 35 minutes after `evalNow`, the window a
  // prep is said in (decision WT12, W-21), so the question is only about what the meeting is.
  prep(
    "prep-client-review",
    true,
    "Quarterly business review with Northwind",
    "09:30",
    "10:30",
    [
      "dana@northwind.example",
      "lee@northwind.example",
      "kim@northwind.example",
    ],
    "Agenda: Q3 results, renewal terms, open support tickets, pricing for 2027."
  ),
  prep(
    "prep-interview",
    true,
    "Interview: Priya Shah, product designer",
    "09:30",
    "10:30",
    ["priya.shah@mail.example", "recruiter@acme.example"],
    "Portfolio review then case study. Resume attached in the invite."
  ),
  prep(
    "prep-investor-pitch",
    true,
    "Pitch meeting with Harbor Ventures",
    "09:30",
    "10:30",
    ["partner@harborventures.example"],
    "Seed round discussion. Bring the deck and the latest revenue numbers."
  ),
  prep(
    "prep-lease-negotiation",
    true,
    "Lease renewal negotiation with landlord",
    "09:25",
    "09:55",
    ["owner@rentals.example"],
    "Discuss rent increase and the repair list before signing the new lease."
  ),
  // Meetings that need nothing.
  prep("prep-standup", false, "Daily standup", "09:30", "09:45", team(8)),
  prep(
    "prep-team-sync",
    false,
    "Weekly team sync",
    "09:30",
    "10:00",
    team(6),
    "Standing weekly meeting. Same agenda as every week."
  ),
  prep(
    "prep-allhands",
    false,
    "Company all-hands",
    "09:30",
    "10:30",
    team(300),
    "Monthly all-hands. Recording will be shared afterwards."
  ),
  prep(
    "prep-lunch-learn",
    false,
    "Optional: lunch and learn",
    "09:35",
    "10:20",
    team(50),
    "Optional session. Drop in if you are free."
  ),
  prep("prep-scrum", false, "Daily scrum", "09:25", "09:40", team(6)),
  clash(
    "clash-busy-placeholder",
    false,
    ["Busy", "13:00", "14:00", []],
    ["Optional: book club", "13:30", "14:00", team(12)]
  ),
];
