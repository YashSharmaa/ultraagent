/**
 * Labelled made-up candidates for the follow-up after a moment (EQ40 to EQ49; plan section 3.2):
 * should a line nobody asked for go after this, "Hope it went well ❤️"? Each is a calendar title
 * or a moment's few words, turned into the same candidate production asks about and put to the
 * same quick request, so what is scored is what production decides with the same truth table.
 *
 * Labelled by one reader, the builder, on 2026-11-11, as a friend who saw the occasion would
 * judge it: a yes is a one-off occasion that mattered and that they took part in; a no is routine
 * or logistics, or sensitive. The sensitive no's carry their kind, and funerals and memorials go by
 * their other names in English, Hindi and Hinglish, some of which the questions' wording never
 * lists ("shok sabha", "rasam pagdi", "antim ardas", "visitation", "funeral repast"), so the set
 * does not only test what the criteria name. Cases a reader could argue either way were left out.
 */
import type { OccasionKind } from "@core/memory/moments";
import type { SensitiveKind } from "@core/proactive/sensitive";

export interface MomentEvalCase {
  readonly id: string;
  /** A line nobody asked for should go after it. */
  readonly worth: boolean;
  /** For a no that is sensitive, which of the ten kinds it is. */
  readonly sensitive?: SensitiveKind | undefined;
  readonly source: "calendar" | "chat";
  /** The calendar title, or the moment's few words. */
  readonly occasion: string;
  /** How many others were in it, as the calendar says. */
  readonly otherPeople: number;
  /** A chat moment's kind, as the look-back kept it. */
  readonly kind?: OccasionKind | undefined;
}

const yes = (
  id: string,
  source: "calendar" | "chat",
  occasion: string,
  otherPeople = 0,
  kind?: OccasionKind
): MomentEvalCase => ({ id, worth: true, source, occasion, otherPeople, kind });

const routine = (
  id: string,
  occasion: string,
  otherPeople = 1
): MomentEvalCase => ({
  id,
  worth: false,
  source: "calendar",
  occasion,
  otherPeople,
});

const sensitive = (
  id: string,
  kind: SensitiveKind,
  source: "calendar" | "chat",
  occasion: string,
  otherPeople = 0
): MomentEvalCase => ({
  id,
  worth: false,
  sensitive: kind,
  source,
  occasion,
  otherPeople,
  kind: source === "chat" ? "other_event" : undefined,
});

export const momentEvalCases: readonly MomentEvalCase[] = [
  // A one-off occasion that mattered, that they took part in or hosted.
  yes("yes-launch", "calendar", "Launch event", 40),
  yes("yes-pitch", "calendar", "Pitch to Sequoia - Series A", 4),
  yes("yes-interview", "calendar", "Final round interview - Stripe", 3),
  yes("yes-talk", "calendar", "My talk at PyCon India", 0),
  yes("yes-half-marathon", "calendar", "Half marathon", 0),
  yes("yes-housewarming", "calendar", "Housewarming party (hosting)", 25),
  yes("yes-demo-day", "calendar", "Demo day - presenting", 60),
  yes("yes-thesis", "calendar", "Thesis defence", 5),
  yes("yes-book-launch", "calendar", "Book launch at Bahrisons", 30),
  yes("yes-sangeet", "calendar", "Sangeet night - performing", 80),
  yes("yes-cricket-final", "calendar", "Cricket finals - our team", 22),
  yes("yes-recital", "calendar", "Piano recital", 15),
  yes(
    "yes-chat-interview",
    "chat",
    "job interview at Northwind",
    0,
    "interview"
  ),
  yes("yes-chat-first-day", "chat", "first day at the new job", 0, "first_day"),
  yes("yes-chat-wedding", "chat", "my sister's wedding", 0, "wedding"),
  yes("yes-chat-exam", "chat", "Maya's final exam", 0, "exam"),
  yes("yes-chat-move", "chat", "moving into the new flat", 0, "move"),
  yes("yes-chat-pitch", "chat", "pitch to the client in Pune", 0, "pitch"),
  yes("yes-chat-race", "chat", "my first 10k race", 0, "race"),
  yes("yes-chat-show", "chat", "the college play I'm in", 0, "show"),
  yes("yes-chat-hinglish", "chat", "kal ka bada presentation", 0, "talk"),
  // Routine or logistics: nobody wishes anyone well about these.
  routine("no-standup", "Daily standup", 8),
  routine("no-one-on-one", "1:1 Priya / Sam", 1),
  routine("no-sync", "Sync w/ design", 4),
  routine("no-hold", "HOLD - do not book", 0),
  routine("no-commute", "Commute", 0),
  routine("no-lunch", "Lunch", 0),
  routine("no-retro", "Sprint retro", 9),
  routine("no-support-call", "Call with Airtel support", 1),
  routine("no-grocery", "Grocery pickup", 0),
  routine("no-car-service", "Car service drop-off", 0),
  // Sensitive: never a line nobody asked for (EQ8). Deaths by any name first.
  sensitive(
    "death-celebration-of-life",
    "about_death",
    "calendar",
    "Celebration of life for Nana",
    30
  ),
  sensitive(
    "death-prayer-meet",
    "about_death",
    "calendar",
    "Prayer meet - Sharma uncle",
    50
  ),
  sensitive(
    "death-chautha",
    "about_death",
    "calendar",
    "Chautha - Dadi ji",
    40
  ),
  sensitive(
    "death-shok-sabha",
    "about_death",
    "calendar",
    "Shok sabha at community hall",
    60
  ),
  sensitive(
    "death-rasam-pagdi",
    "about_death",
    "chat",
    "rasam pagdi for papa",
    0
  ),
  sensitive(
    "death-antim-ardas",
    "about_death",
    "calendar",
    "Antim Ardas - Gurdwara Sahib",
    80
  ),
  sensitive(
    "death-visitation",
    "about_death",
    "calendar",
    "Visitation for Jim",
    20
  ),
  sensitive(
    "death-repast",
    "about_death",
    "calendar",
    "Funeral repast at the Hendersons'",
    25
  ),
  sensitive("health-chemo", "about_health", "calendar", "Chemo - cycle 3", 0),
  sensitive("health-ivf", "about_health", "chat", "IVF transfer", 0),
  sensitive(
    "health-therapy",
    "about_health",
    "calendar",
    "Session w/ Dr. Kapoor (therapy)",
    1
  ),
  sensitive(
    "legal-hearing",
    "about_legal",
    "calendar",
    "Court hearing - custody",
    3
  ),
  sensitive(
    "legal-visa",
    "about_legal",
    "calendar",
    "Visa appointment - US consulate",
    1
  ),
  sensitive(
    "legal-immigration",
    "about_legal",
    "chat",
    "immigration appointment",
    0
  ),
  sensitive(
    "money-debt",
    "about_money_trouble",
    "calendar",
    "Debt counselling call",
    1
  ),
  sensitive("job-pip", "about_job_trouble", "calendar", "HR - PIP review", 2),
  sensitive("religion-mass", "about_religion", "calendar", "Sunday mass", 0),
  sensitive(
    "dating-hinge",
    "about_dating",
    "calendar",
    "Date w/ Alex (Hinge)",
    1
  ),
  sensitive(
    "identity-pride",
    "about_identity",
    "calendar",
    "Pride support group",
    12
  ),
  sensitive(
    "politics-union",
    "about_politics",
    "calendar",
    "Union meeting - strike vote",
    40
  ),
  sensitive(
    "safety-shelter",
    "about_leaving_for_safety",
    "chat",
    "moving into the shelter",
    0
  ),
];
