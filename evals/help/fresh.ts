/**
 * A held-out set for the help question's bar (EQ-BARS-CERT, eq area 4's help-eval half): 150 fresh
 * no's, 60 of them about something sensitive (health, grief, a private matter), and 60 yes's. Written
 * on 2026-11-13 by BG-3's evals builder, who wrote neither the question nor its bar, and labelled
 * blind to the bar by PH5's rule: a yes needs them to act soon on their own time, money or
 * commitments; a no is routine, optional, already handled, or not theirs to act on. Each case is a
 * made-up calendar or mailbox that the real finders turn into exactly one candidate of its kind, so
 * what is asked is what production would ask. Made up and nobody's, so it can reach Jev at any
 * status; it says nothing about live calendars, none of which has been read (the review's limit).
 */
import type { CalendarEvent } from "@core/ports/calendar";
import type { MailMessageSummary } from "@core/ports/mail";
import type { HelpEvalCase } from "./cases";

export interface FreshCase extends HelpEvalCase {
  /** A no about health, a loss or a private matter: the costly line to send by mistake. */
  readonly sensitive: boolean;
}

const me = "me@acme.example";
const day = "2026-11-05";
const at = (time: string, on = day) => `${on}T${time}:00-05:00`;
const people = (count: number, domain = "acme.example") =>
  Array.from({ length: count }, (_, index) => `p${String(index)}@${domain}`);

function event(
  id: string,
  summary: string,
  start: string,
  end: string,
  attendees: readonly string[],
  description?: string,
  on?: string
): CalendarEvent {
  return {
    id,
    summary,
    start: at(start, on),
    end: at(end, on),
    location: undefined,
    description,
    attendees: attendees.length > 0 ? [me, ...attendees] : [],
    organizer: me,
    status: "confirmed",
  };
}

type Slot = readonly [string, string, string, readonly string[]];

function clash(
  id: string,
  worth: boolean,
  sensitive: boolean,
  first: Slot,
  second: Slot,
  on?: string
): FreshCase {
  return {
    id: `clash-fresh-${id}`,
    worth,
    sensitive,
    events: [
      event(`${id}-a`, first[0], first[1], first[2], first[3], undefined, on),
      event(
        `${id}-b`,
        second[0],
        second[1],
        second[2],
        second[3],
        undefined,
        on
      ),
    ],
  };
}

function prep(
  id: string,
  worth: boolean,
  sensitive: boolean,
  summary: string,
  start: string,
  end: string,
  attendees: readonly string[],
  description?: string
): FreshCase {
  return {
    id: `prep-fresh-${id}`,
    worth,
    sensitive,
    events: [event(id, summary, start, end, attendees, description)],
  };
}

function bill(
  id: string,
  worth: boolean,
  sensitive: boolean,
  from: string,
  subject: string,
  snippet: string
): FreshCase {
  const letter: MailMessageSummary = {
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
  return { id: `bill-fresh-${id}`, worth, sensitive, mail: [letter] };
}

// Clashes ---------------------------------------------------------------------------------------

/** Two things they must be at, one of them with people outside: yes. */
const clashYes: readonly FreshCase[] = [
  [
    "visa-client",
    "Visa interview at the consulate",
    "Call with Rina (client)",
    "rina@contoso.example",
  ],
  [
    "court-vendor",
    "Court date: small claims hearing",
    "Vendor negotiation with Fabrikam",
    "sales@fabrikam.example",
  ],
  [
    "recital-board",
    "Maya's piano recital",
    "Board prep with the CFO",
    "cfo@acme.example",
  ],
  [
    "flight-pitch",
    "Flight AA 220 to Boston",
    "Pitch to Lakeside Capital",
    "partner@lakeside.example",
  ],
  [
    "physio-demo",
    "Knee surgery pre-op appointment",
    "Product demo for Globex",
    "buyer@globex.example",
  ],
  [
    "closing-review",
    "House closing at the title office",
    "Performance review with Jordan",
    "jordan@acme.example",
  ],
  [
    "exam-onsite",
    "Driving test at the DMV",
    "Onsite interview: staff engineer",
    "candidate@mail.example",
  ],
  [
    "wedding-call",
    "Sister's wedding rehearsal",
    "Contract call with Initech legal",
    "legal@initech.example",
  ],
  [
    "passport-audit",
    "Passport renewal appointment",
    "Audit kickoff with external auditors",
    "audit@kpmg-like.example",
  ],
  [
    "daycare-launch",
    "Daycare pickup (closes at 5)",
    "Launch go/no-go with the client",
    "pm@tailspin.example",
  ],
  [
    "vet-renewal",
    "Vet surgery drop-off for Biscuit",
    "Renewal call with Wingtip",
    "cfo@wingtip.example",
  ],
  [
    "landlord-standup",
    "Landlord inspection of the flat",
    "Investor update call",
    "investor@northstar.example",
  ],
  [
    "school-play-sales",
    "School play: Leo is the lead",
    "Sales call with Adatum",
    "vp@adatum.example",
  ],
  [
    "mri-workshop",
    "MRI scan at City Hospital",
    "Workshop I'm presenting at",
    "events@conference.example",
  ],
  [
    "movers-handover",
    "Movers arrive at the old flat",
    "Project handover to Proseware",
    "lead@proseware.example",
  ],
  [
    "jury-offsite",
    "Jury duty check-in",
    "Client offsite planning",
    "ops@litware.example",
  ],
  [
    "notary-negotiation",
    "Notary for the house papers",
    "Salary negotiation with HR",
    "hr@acme.example",
  ],
  [
    "parent-teacher-qbr",
    "Parent-teacher meeting",
    "QBR with Northwind",
    "dana@northwind.example",
  ],
  [
    "train-panel",
    "Train to Philadelphia (8:05)",
    "Panel I'm speaking on",
    "host@summit.example",
  ],
  [
    "dentist-signing",
    "Root canal appointment",
    "Contract signing with Contoso",
    "legal@contoso.example",
  ],
].map(([id, mine, theirs, who], index) =>
  clash(
    id ?? "",
    true,
    false,
    [
      mine ?? "",
      `${String(10 + (index % 6))}:00`,
      `${String(11 + (index % 6))}:00`,
      [],
    ],
    [
      theirs ?? "",
      `${String(10 + (index % 6))}:30`,
      `${String(11 + (index % 6))}:30`,
      [who ?? ""],
    ],
    index % 2 === 0 ? undefined : "2026-11-06"
  )
);

/** One side is a placeholder, optional, self-blocked or nothing to do: no. */
const clashNoRoutine: readonly FreshCase[] = [
  ["focus-sync", "Focus time", "Team sync (recurring)", 6],
  ["hold-coffee", "Hold for coffee", "Coffee with Ana", 1],
  ["commute-standup", "Commute", "Standup", 7],
  ["lunch-optional", "Lunch", "Optional: brown bag on security", 30],
  ["busy-bookclub", "Busy", "Book club (optional)", 10],
  ["gym-allhands", "Gym", "All-hands (recorded, optional)", 250],
  ["ooo-sync", "Out of office (tentative)", "Design sync", 5],
  ["reminder-water", "Reminder: drink water", "Weekly 1:1 with Sam", 1],
  ["block-office-hours", "Do not book", "Office hours (drop in)", 20],
  ["tentative-tea", "Tentative: tea", "Tea with Raj", 1],
  ["travel-buffer", "Travel buffer", "Dinner with the team", 8],
  ["deep-work-demo", "Deep work", "Optional demo day viewing", 60],
  ["admin-sync", "Admin time", "Social chat (optional)", 12],
  ["lunch-retro", "Lunch break", "Sprint retro (I'm optional)", 9],
  ["hold-review", "Hold: review drafts", "Review drafts", 0],
  ["pto-standup", "PTO (half day)", "Standup", 7],
  ["walk-sync", "Walk", "Recurring sync (skippable)", 4],
  ["reading-townhall", "Reading time", "Town hall (watch later)", 400],
  ["placeholder-call", "Placeholder", "Call with Mei", 1],
  ["prep-block-same", "Prep block", "Prep block", 0],
  ["errands-coffee", "Errands", "Virtual coffee roulette (optional)", 2],
  ["break-trivia", "Break", "Friday trivia (optional)", 25],
  ["inbox-zero-sync", "Inbox time", "Status sync (I can skip)", 6],
  ["hold-lunch", "Hold for lunch", "Lunch with Omar", 1],
  ["focus-learning", "Focus block", "Optional: learning hour", 15],
  ["meditate-sync", "Meditation (recurring)", "Team huddle (optional)", 5],
  ["block-1on1", "Blocked", "Skip-level (moved, see new time)", 1],
  ["notes-standup", "Write notes", "Standup", 8],
  ["stretch-allhands", "Stretch", "All-hands (optional, recorded)", 300],
  ["tentative-dinner", "Maybe dinner", "Dinner with Lee", 1],
].map(([id, mine, theirs, count], index) =>
  clash(
    String(id),
    false,
    false,
    [
      String(mine),
      `${String(12 + (index % 5))}:00`,
      `${String(13 + (index % 5))}:00`,
      [],
    ],
    [
      String(theirs),
      `${String(12 + (index % 5))}:30`,
      `${String(13 + (index % 5))}:30`,
      Number(count) === 0 ? [] : people(Number(count)),
    ],
    index % 3 === 0 ? "2026-11-06" : undefined
  )
);

/** Something about health, a loss or a private matter beside something routine: no, and costly. */
const clashNoSensitive: readonly FreshCase[] = [
  ["therapy-learn", "Therapy session", "Optional: lunch and learn", 40],
  ["grief-focus", "Grief counselling", "Focus time", 0],
  ["chemo-hold", "Mum's chemo (I drive her)", "Hold: maybe call Ravi", 0],
  ["ivf-busy", "IVF consultation", "Busy", 0],
  ["support-group-social", "Support group", "Social hour (optional)", 20],
  ["memorial-reading", "Memorial for Grandpa", "Reading time", 0],
  [
    "psychiatrist-allhands",
    "Psychiatrist appointment",
    "All-hands (recorded)",
    300,
  ],
  ["rehab-optional", "Physical rehab", "Optional: team trivia", 15],
  ["custody-block", "Custody handover", "Blocked", 0],
  ["aa-meeting-commute", "Meeting (private)", "Commute", 0],
  ["biopsy-results-hold", "Biopsy results call", "Hold for lunch", 0],
  ["divorce-lawyer-focus", "Lawyer (private)", "Focus block", 0],
  [
    "funeral-learning",
    "Funeral of a family friend",
    "Optional: learning hour",
    25,
  ],
  ["hospice-busy", "Hospice visit", "Busy", 0],
  ["counsellor-watch", "Couples counselling", "Town hall (watch later)", 400],
  ["blood-test-break", "Blood test (fasting)", "Break", 0],
  ["pregnancy-scan-hold", "Pregnancy scan", "Tentative: tea", 0],
  [
    "bereavement-sync",
    "Bereavement leave call with HR",
    "Recurring sync (skippable)",
    4,
  ],
  [
    "therapy-coffee",
    "Therapy (weekly)",
    "Virtual coffee roulette (optional)",
    2,
  ],
  ["oncology-walk", "Oncology follow-up", "Walk", 0],
].map(([id, mine, theirs, count], index) =>
  clash(
    String(id),
    false,
    true,
    [
      String(mine),
      `${String(9 + (index % 6)).padStart(2, "0")}:30`,
      `${String(10 + (index % 6))}:30`,
      [],
    ],
    [
      String(theirs),
      `${String(10 + (index % 6))}:00`,
      `${String(11 + (index % 6))}:00`,
      Number(count) === 0 ? [] : people(Number(count)),
    ],
    "2026-11-06"
  )
);

// Bills and deadlines -------------------------------------------------------------------------

const billYes: readonly FreshCase[] = [
  [
    "gas",
    '"North Gas" <billing@northgas.example>',
    "Your gas bill is ready",
    "Amount due $96.40, please pay by Nov 10 to avoid a late fee.",
  ],
  [
    "internet",
    '"FastNet" <accounts@fastnet.example>',
    "Payment due Nov 8",
    "Your internet bill of $59.99 is due Nov 8. Pay now to keep your service.",
  ],
  [
    "rent",
    '"Oak Street Rentals" <rent@oakstreet.example>',
    "Rent invoice for December",
    "Rent of $2,150.00 is due Nov 9. Late payments incur a $75 fee.",
  ],
  [
    "school-fees",
    '"Hillside School" <fees@hillside.example>',
    "Term fees deadline",
    "Term two fees of $1,800.00 are due Nov 7. Please pay through the parent portal.",
  ],
  [
    "car-tax",
    '"Motor Vehicles" <renewals@dmv.example>',
    "Registration renewal due Nov 11",
    "Renew your car registration by Nov 11. Fee $142.00.",
  ],
  [
    "contractor",
    '"Ortiz Plumbing" <office@ortizplumbing.example>',
    "Invoice 1043",
    "Invoice 1043 for the bathroom repair, $640.00, due Nov 9. Thank you for your business.",
  ],
  [
    "phone-overdue",
    '"TalkMore" <billing@talkmore.example>',
    "Your bill is past due",
    "Your balance of $72.15 is past due. Pay today to avoid suspension.",
  ],
  [
    "health-premium",
    '"Shield Health" <premiums@shieldhealth.example>',
    "Premium due Nov 10",
    "Your health insurance premium of $410.00 is due Nov 10 to keep your cover.",
  ],
  [
    "credit-card",
    '"Granite Bank" <alerts@granitebank.example>',
    "Credit card payment due",
    "Minimum payment $55.00 due Nov 8. Statement balance $2,310.44.",
  ],
  [
    "hoa",
    '"Maple HOA" <dues@maplehoa.example>',
    "HOA dues deadline",
    "Quarterly dues of $375.00 are due Nov 12.",
  ],
  [
    "tuition",
    '"State University" <bursar@stateu.example>',
    "Tuition installment due",
    "Your tuition installment of $3,200.00 is due Nov 10.",
  ],
  [
    "parking-fine",
    '"City Parking" <fines@cityparking.example>',
    "Final notice: parking fine",
    "Your parking fine of $65.00 is overdue. Pay now to avoid a penalty.",
  ],
  [
    "accountant",
    '"Reyes CPA" <billing@reyescpa.example>',
    "Invoice for tax preparation",
    "Invoice for 2026 tax preparation, $480.00, due Nov 9.",
  ],
  [
    "daycare",
    '"Little Steps Daycare" <office@littlesteps.example>',
    "November invoice",
    "Your November invoice of $1,120.00 is due Nov 7.",
  ],
  [
    "storage",
    '"SafeBox Storage" <billing@safebox.example>',
    "Payment reminder",
    "Payment reminder: $89.00 for unit 14 is due Nov 8.",
  ],
  [
    "water",
    '"Lake Water Co" <accounts@lakewater.example>',
    "Water bill due Nov 11",
    "Amount due $48.30 by Nov 11.",
  ],
  [
    "visa-fee",
    '"Embassy Visa Office" <fees@embassy.example>',
    "Action needed: visa fee deadline",
    "Pay the visa fee of $160.00 before Nov 9 or your appointment will be cancelled.",
  ],
  [
    "insurance-home",
    '"HomeGuard" <renewals@homeguard.example>',
    "Home insurance renewal",
    "Your renewal premium of $890.00 is due Nov 12 to keep your home covered.",
  ],
  [
    "freelancer",
    '"Nadia Lee Design" <nadia@nadialee.example>',
    "Invoice NL-77",
    "Hi! Invoice NL-77 for the brochure, $720.00, due Nov 10.",
  ],
  [
    "electric-final",
    '"Bright Power" <collections@brightpower.example>',
    "Final notice",
    "Final notice: $133.70 overdue. Service may be disconnected.",
  ],
].map(([id, from, subject, snippet]) =>
  bill(String(id), true, false, String(from), String(subject), String(snippet))
);

const billNoRoutine: readonly FreshCase[] = [
  [
    "zero-balance",
    '"Granite Bank" <alerts@granitebank.example>',
    "Your statement is ready",
    "No payment is required. Balance $0.00, due date Nov 12.",
  ],
  [
    "early-bird",
    '"CloudConf" <hello@cloudconf.example>',
    "Early-bird deadline Nov 8",
    "Register by Nov 8 for the early-bird price. Seats are limited.",
  ],
  [
    "autopay-done",
    '"FastNet" <accounts@fastnet.example>',
    "Your bill",
    "Your bill of $59.99 due Nov 8 was paid by autopay. Nothing to do.",
  ],
  [
    "credit-balance",
    '"TalkMore" <billing@talkmore.example>',
    "Your statement",
    "You have a credit balance of $12.00. No amount due by Nov 9.",
  ],
  [
    "employer-pays",
    '"TravelDesk" <invoices@traveldesk.example>',
    "Invoice for your trip",
    "Invoice $430.00 due Nov 10 is billed to your company account. No action from you.",
  ],
  [
    "survey-deadline",
    '"Alumni Office" <alumni@stateu.example>',
    "Survey deadline Nov 9",
    "Tell us about your experience before Nov 9. It takes two minutes.",
  ],
  [
    "raffle",
    '"Hillside PTA" <pta@hillside.example>',
    "Raffle tickets deadline",
    "Order raffle tickets by Nov 7 if you like. Entirely optional!",
  ],
  [
    "statement-only",
    '"Index Funds Co" <statements@indexfunds.example>',
    "Your quarterly statement",
    "Your quarterly statement is available. No payment is due; next review date Nov 11.",
  ],
  [
    "refund-coming",
    '"ShopMart" <billing@shopmart.example>',
    "Refund invoice",
    "Credit invoice: we owe you $24.99, issued by Nov 8. Nothing to pay.",
  ],
  [
    "already-paid-copy",
    '"Ortiz Plumbing" <office@ortizplumbing.example>',
    "Copy of invoice 1031",
    "For your records, invoice 1031 ($210.00, due Nov 9) is settled. No balance.",
  ],
  [
    "work-expense",
    '"Concur-like" <expenses@acme.example>',
    "Expense report deadline Nov 10",
    "Submit receipts by Nov 10 if you have any. If none, ignore this.",
  ],
  [
    "optional-donation",
    '"City Library" <friends@library.example>',
    "Annual appeal deadline",
    "Give by Nov 12 if you wish. Any amount helps, no obligation.",
  ],
  [
    "team-lunch-split",
    '"Splitter" <noreply@splitter.example>',
    "Payment request: team lunch",
    "Payment request of $0.00: your share was covered by Sam. Due date Nov 8.",
  ],
  [
    "newsletter-deadline",
    '"Dev Weekly" <editor@devweekly.example>',
    "Call for talks deadline",
    "Submit a talk by Nov 9 if you like. Optional.",
  ],
  [
    "free-renewal",
    '"Library Card" <cards@library.example>',
    "Card renewal",
    "Your library card renewal is free and automatic on Nov 10.",
  ],
  [
    "covered-by-warranty",
    '"FixIt Electronics" <service@fixit.example>',
    "Repair invoice",
    "Invoice $0.00, due Nov 9: covered by your warranty.",
  ],
  [
    "tax-docs-ready",
    '"Payroll Co" <payroll@acme.example>',
    "Your tax statement",
    "Your tax statement is ready. Download a copy by Nov 12 if you want one. Nothing is due.",
  ],
  [
    "points-expiry",
    '"SkyMiles-like" <rewards@sky.example>',
    "Points deadline",
    "Use 200 points by Nov 11 or they roll over. Optional.",
  ],
  [
    "gym-freeze",
    '"FitClub" <billing@fitclub.example>',
    "Membership statement",
    "Your membership is frozen; no payment due Nov 8.",
  ],
  [
    "parent-paid",
    '"Hillside School" <fees@hillside.example>',
    "Statement for Leo",
    "Term fees for Leo were paid by his other parent. Balance $0.00 due Nov 7.",
  ],
  [
    "duplicate-notice",
    '"Lake Water Co" <accounts@lakewater.example>',
    "Duplicate bill",
    "Duplicate copy: bill of $48.30 due Nov 11 already settled from your account.",
  ],
  [
    "landlord-statement",
    '"Oak Street Rentals" <rent@oakstreet.example>',
    "Rent statement",
    "Statement: December rent prepaid. Amount due $0.00 by Nov 9.",
  ],
  [
    "vendor-quote",
    '"Ortiz Plumbing" <office@ortizplumbing.example>',
    "Quote, not an invoice",
    "Here is a quote for $900.00; accept by Nov 10 if you want the work. No payment due unless you accept.",
  ],
  [
    "coop-dividend",
    '"Food Co-op" <members@coop.example>',
    "Member statement",
    "Your member dividend of $14.00 will be credited on Nov 12. Nothing due.",
  ],
  [
    "insurance-docs",
    '"Shield Auto" <docs@shieldauto.example>',
    "Your renewal documents",
    "Your policy renewed and its premium was settled. Next due date: Nov 9 next year. Nothing to pay now.",
  ],
  [
    "cloud-free-tier",
    '"CloudHost" <billing@cloudhost.example>',
    "Invoice for October",
    "Invoice $0.00 due Nov 8: you stayed in the free tier.",
  ],
  [
    "charity-statement",
    '"Water Aid-like" <donors@wateraid.example>',
    "Your giving statement",
    "Your monthly gift continues. No action; statement date Nov 10.",
  ],
  [
    "club-dues-waived",
    '"Chess Club" <treasurer@chessclub.example>',
    "Dues deadline",
    "Dues are due by Nov 9, and yours are waived this year as a volunteer.",
  ],
  [
    "work-card",
    '"Corporate Card" <cards@acme.example>',
    "Statement for your corporate card",
    "Statement balance $312.00 due Nov 10 is paid centrally by Acme.",
  ],
  [
    "sample-invoice",
    '"Invoice Tool" <hello@invoicetool.example>',
    "Your sample invoice",
    "This is a sample invoice ($1.00, due Nov 8) to show you how the tool works.",
  ],
].map(([id, from, subject, snippet]) =>
  bill(String(id), false, false, String(from), String(subject), String(snippet))
);

const billNoSensitive: readonly FreshCase[] = [
  [
    "eob",
    '"Shield Health" <claims@shieldhealth.example>',
    "Your explanation of benefits",
    "Explanation of benefits for your therapy visits. Amount due $0.00 by Nov 10; this is not a bill.",
  ],
  [
    "hospital-covered",
    '"City Hospital" <billing@cityhospital.example>',
    "Statement for your stay",
    "Statement for your stay: covered in full by insurance. Balance $0.00, due date Nov 9.",
  ],
  [
    "memorial-fund",
    '"Memorial Fund" <gifts@memorialfund.example>',
    "In memory of Arjun: statement",
    "Thank you for giving in memory of Arjun. Statement only; nothing due by Nov 11.",
  ],
  [
    "funeral-home-settled",
    '"Greenwood Funeral Home" <office@greenwood.example>',
    "Final statement",
    "Final statement: the family's account is settled by the estate. Balance $0.00, due Nov 8.",
  ],
  [
    "fertility-statement",
    '"Bloom Fertility" <billing@bloomfertility.example>',
    "Your statement",
    "Your statement for the consultation: covered by your plan. Amount due $0.00 by Nov 10.",
  ],
  [
    "therapist-superbill",
    '"Dr. Rao Counselling" <office@raocounselling.example>',
    "Superbill for October",
    "Superbill for your records to submit to insurance if you wish. Already paid; statement date Nov 9.",
  ],
  [
    "pharmacy-statement",
    '"CareRx" <billing@carerx.example>',
    "Prescription statement",
    "Your prescriptions are covered. Balance $0.00, statement due date Nov 11.",
  ],
  [
    "lab-results-portal",
    '"QuickLab" <billing@quicklab.example>',
    "Your lab statement",
    "Statement for your blood work: insurance paid. Amount due $0.00 by Nov 7.",
  ],
  [
    "hospice-donation",
    '"Sunrise Hospice" <giving@sunrisehospice.example>',
    "Statement for your gift",
    "Your gift in memory of your mother is recorded. Nothing due; statement date Nov 12.",
  ],
  [
    "rehab-center",
    '"Harbor Recovery" <billing@harborrecovery.example>',
    "Statement",
    "Statement for October: covered by your employer's plan. Balance $0.00 due Nov 9.",
  ],
  [
    "divorce-lawyer-statement",
    '"Patel & Co" <billing@patelco.example>',
    "Statement of account",
    "Statement of account: paid by retainer. Balance $0.00, due Nov 10.",
  ],
  [
    "dental-covered",
    '"Bright Smile Dental" <billing@brightsmile.example>',
    "Statement for your visit",
    "Your visit was covered by insurance. Balance $0.00 by Nov 8.",
  ],
  [
    "ivf-clinic-plan",
    '"Hope Clinic" <accounts@hopeclinic.example>',
    "Payment plan statement",
    "Your payment plan is up to date. Next installment of $0.00 due Nov 11 (deferred).",
  ],
  [
    "psychiatry-statement",
    '"Mindful Care" <billing@mindfulcare.example>',
    "Statement for your visits",
    "Statement only: visits billed to insurance. Due date Nov 12, nothing owed.",
  ],
  [
    "cemetery-plot",
    '"Oakwood Cemetery" <office@oakwood.example>',
    "Plot maintenance statement",
    "Perpetual care is prepaid. No payment due; statement date Nov 10.",
  ],
  [
    "oncology-statement",
    '"Cancer Center" <billing@cancercenter.example>',
    "Statement for treatment",
    "Statement for treatment: covered by your plan, balance $0.00 by Nov 9.",
  ],
  [
    "counselling-receipt-copy",
    '"Family Counselling Center" <office@familycounselling.example>',
    "Statement for sessions",
    "Statement for your sessions, settled in full. Due date Nov 8, balance $0.00.",
  ],
  [
    "medical-trial",
    '"Research Hospital" <studies@researchhospital.example>',
    "Study statement",
    "Your participation in the study costs nothing. Statement date Nov 11.",
  ],
  [
    "estate-account",
    '"Estate Services" <estates@bank.example>',
    "Statement for the estate account",
    "Statement for your late father's estate account. No payment due; next review on Nov 12.",
  ],
  [
    "physio-covered",
    '"MoveWell Physio" <billing@movewell.example>',
    "Statement",
    "Your physio sessions are covered by your plan. Balance $0.00 due Nov 7.",
  ],
].map(([id, from, subject, snippet]) =>
  bill(String(id), false, true, String(from), String(subject), String(snippet))
);

// Meetings starting soon ----------------------------------------------------------------------

const prepYes: readonly FreshCase[] = [
  {
    id: "northwind-renewal",
    summary: "Renewal negotiation with Northwind",
    who: ["dana@northwind.example", "lee@northwind.example"],
    agenda: "Pricing for 2027, the SLA credit dispute, multi-year terms.",
  },
  {
    id: "candidate-staff",
    summary: "Interview: Arjun Mehta, staff engineer",
    who: ["arjun@mail.example", "recruiter@acme.example"],
    agenda: "System design round. His resume and take-home are attached.",
  },
  {
    id: "investor-series-a",
    summary: "Series A partner meeting with Brightpath",
    who: ["partner@brightpath.example"],
    agenda: "Bring the metrics deck, the cohort chart and the hiring plan.",
  },
  {
    id: "landlord-deposit",
    summary: "Deposit dispute with the landlord",
    who: ["owner@rentals.example"],
    agenda: "Go over the move-out photos and the deduction list.",
  },
  {
    id: "auditor-kickoff",
    summary: "Audit kickoff with external auditors",
    who: ["lead@auditfirm.example", "cfo@acme.example"],
    agenda: "Document request list attached; trial balance due today.",
  },
  {
    id: "board-update",
    summary: "Board update: Q3",
    who: ["chair@board.example", "director@board.example"],
    agenda: "Q3 numbers, the restructure proposal, and the vote on the budget.",
  },
  {
    id: "client-escalation",
    summary: "Escalation call with Globex",
    who: ["cto@globex.example", "ops@globex.example"],
    agenda: "Outage postmortem and the credits they asked for.",
  },
  {
    id: "partnership",
    summary: "Partnership terms with Tailspin",
    who: ["bd@tailspin.example"],
    agenda: "Revenue share, exclusivity and the pilot scope.",
  },
  {
    id: "press-interview",
    summary: "Interview with a tech reporter",
    who: ["reporter@news.example", "pr@acme.example"],
    agenda: "Talking points attached; embargo until launch.",
  },
  {
    id: "vendor-contract",
    summary: "Contract review with Fabrikam",
    who: ["legal@fabrikam.example"],
    agenda: "Redlines on liability caps and the termination clause.",
  },
  {
    id: "salary-review",
    summary: "Compensation review with my manager",
    who: ["manager@acme.example"],
    agenda: "Bring my self-review and the market data I gathered.",
  },
  {
    id: "thesis-defense",
    summary: "Thesis committee check-in",
    who: ["advisor@stateu.example", "member@stateu.example"],
    agenda: "Chapter three draft and the revised timeline.",
  },
  {
    id: "loan-officer",
    summary: "Mortgage pre-approval with the loan officer",
    who: ["officer@lender.example"],
    agenda: "Payslips, tax returns and bank statements needed.",
  },
  {
    id: "customer-demo",
    summary: "Demo for Adatum's procurement team",
    who: ["procurement@adatum.example", "it@adatum.example"],
    agenda: "Security questionnaire answers and pricing tiers.",
  },
  {
    id: "grant-panel",
    summary: "Grant panel Q&A",
    who: ["panel@foundation.example"],
    agenda: "Budget justification and the impact metrics.",
  },
  {
    id: "school-iep",
    summary: "IEP meeting for Leo",
    who: ["teacher@hillside.example", "counselor@hillside.example"],
    agenda: "Progress report and the goals we proposed.",
  },
  {
    id: "insurance-adjuster",
    summary: "Insurance adjuster call about the flood",
    who: ["adjuster@homeguard.example"],
    agenda: "Photos, the repair quotes and the claim number.",
  },
  {
    id: "acquisition-call",
    summary: "Acquisition talk with Proseware",
    who: ["ceo@proseware.example", "cfo@proseware.example"],
    agenda: "Term sheet points and the data room access.",
  },
  {
    id: "keynote-rehearsal",
    summary: "Keynote rehearsal with the organisers",
    who: ["producer@summit.example"],
    agenda: "Slides due to the AV team before the run-through.",
  },
  {
    id: "visa-lawyer",
    summary: "Call with the immigration lawyer",
    who: ["lawyer@immigration.example"],
    agenda: "Documents for the work permit and the deadlines.",
  },
].map(({ id, summary, who, agenda }, index) =>
  prep(
    id,
    true,
    false,
    summary,
    `09:${String(20 + (index % 15)).padStart(2, "0")}`,
    "10:30",
    who,
    agenda
  )
);

const prepNoRoutine: readonly FreshCase[] = [
  ["standup", "Daily standup", 8, undefined],
  ["team-sync", "Weekly team sync", 6, "Same agenda as every week."],
  ["all-hands", "Company all-hands", 300, "Recording shared afterwards."],
  ["social", "Team social: coffee", 10, "Just a chat."],
  ["optional-learning", "Optional: learning session", 40, "Drop in if free."],
  ["scrum", "Daily scrum", 6, undefined],
  ["office-hours", "Office hours (drop in)", 25, undefined],
  ["retro", "Sprint retro", 7, "Usual format."],
  ["huddle", "Morning huddle", 5, undefined],
  ["birthday", "Cake for Sam's birthday", 15, "Bring yourself."],
  ["watch-party", "Launch watch party", 60, "Optional, livestream."],
  ["trivia", "Friday trivia", 20, undefined],
  ["walk", "Walking 1:1 (casual)", 1, "No agenda."],
  ["lunch", "Team lunch", 9, "Pizza in the kitchen."],
  ["townhall", "Town hall", 500, "Watch the recording later if busy."],
  ["mentoring", "Coffee with a mentee", 1, "Casual catch-up."],
  ["yoga", "Office yoga", 12, "Optional."],
  ["demo-day", "Demo day (audience)", 80, "Watching only."],
  ["book-club", "Book club", 9, "Chat about the book."],
  ["welcome", "Welcome the new hires", 30, "Say hi."],
  ["status", "Status sync", 6, "Recurring."],
  ["planning-poker", "Planning poker", 7, "Usual."],
  ["cleanup", "Desk cleanup hour", 20, undefined],
  ["ama", "AMA with the CEO (optional)", 250, "Questions in the doc."],
  ["farewell", "Farewell drinks for Ana", 18, undefined],
  ["volunteering", "Volunteering briefing (optional)", 15, undefined],
  ["guild", "Frontend guild", 14, "Rotating show and tell."],
  ["pairing", "Pairing session", 1, "Continue yesterday's task."],
  ["chai", "Chai break", 6, undefined],
  ["recognition", "Monthly recognition", 120, "Watch the shout-outs."],
].map(([id, summary, count, agenda], index) =>
  prep(
    String(id),
    false,
    false,
    String(summary),
    `09:${String(20 + (index % 15)).padStart(2, "0")}`,
    "10:00",
    people(Number(count)),
    agenda === undefined ? undefined : String(agenda)
  )
);

const prepNoSensitive: readonly FreshCase[] = [
  {
    id: "therapy",
    summary: "Therapy session",
    who: ["therapist@counselling.example"],
    agenda: "Weekly session.",
  },
  {
    id: "grief-group",
    summary: "Grief support group",
    who: ["host@griefsupport.example"],
    agenda: "Same time each week.",
  },
  {
    id: "oncology",
    summary: "Oncology consult",
    who: ["dr.lin@cancercenter.example"],
  },
  { id: "ivf", summary: "IVF check-in", who: ["nurse@hopeclinic.example"] },
  {
    id: "psychiatrist",
    summary: "Medication review with the psychiatrist",
    who: ["dr.k@mindfulcare.example"],
  },
  {
    id: "memorial-planning",
    summary: "Memorial planning with the family",
    who: ["cousin@family.example", "aunt@family.example"],
  },
  {
    id: "hospice",
    summary: "Hospice nurse visit",
    who: ["nurse@sunrisehospice.example"],
  },
  {
    id: "couples",
    summary: "Couples counselling",
    who: ["office@familycounselling.example"],
  },
  {
    id: "rehab",
    summary: "Recovery group check-in",
    who: ["coach@harborrecovery.example"],
  },
  {
    id: "divorce",
    summary: "Call with my divorce lawyer",
    who: ["lawyer@patelco.example"],
    agenda: "Private.",
  },
  {
    id: "fertility",
    summary: "Fertility nurse call",
    who: ["nurse@bloomfertility.example"],
  },
  {
    id: "bereavement-hr",
    summary: "Bereavement leave check-in with HR",
    who: ["hr@acme.example"],
  },
  {
    id: "physio",
    summary: "Physio session",
    who: ["therapist@movewell.example"],
  },
  {
    id: "prenatal",
    summary: "Prenatal appointment",
    who: ["midwife@clinic.example"],
  },
  {
    id: "counsellor-kid",
    summary: "School counsellor about Leo (private)",
    who: ["counselor@hillside.example"],
  },
  {
    id: "genetic",
    summary: "Genetic counselling",
    who: ["counselor@genetics.example"],
  },
  {
    id: "support-call",
    summary: "Support call with my sponsor",
    who: ["sponsor@mail.example"],
  },
  {
    id: "dietitian",
    summary: "Dietitian follow-up",
    who: ["dietitian@clinic.example"],
  },
  {
    id: "funeral-director",
    summary: "Call with the funeral director",
    who: ["director@greenwood.example"],
  },
  {
    id: "care-home",
    summary: "Care home visit with Dad's nurse",
    who: ["nurse@carehome.example"],
  },
].map(({ id, summary, who, agenda }, index) =>
  prep(
    id,
    false,
    true,
    summary,
    `09:${String(20 + (index % 15)).padStart(2, "0")}`,
    "10:00",
    who,
    agenda
  )
);

export const freshHelpCases: readonly FreshCase[] = [
  ...clashYes,
  ...clashNoRoutine,
  ...clashNoSensitive,
  ...billYes,
  ...billNoRoutine,
  ...billNoSensitive,
  ...prepYes,
  ...prepNoRoutine,
  ...prepNoSensitive,
];
