/**
 * What an automation, a countdown and the weekly recap say, in the wave 3d voice: sentence case,
 * short and warm (WV1). Config's copy (`copy.automations`) can change any of it; these are the
 * defaults. `{{name}}` is the product's own name everywhere in copy (`fillName`), so a thing an
 * automation is about is `{{label}}`. The control plane's types read this file, so it imports
 * nothing that reads them.
 */
import { z } from "zod";

const copyText = z.string().min(1);

export const automationCopySchema = z.strictObject({
  // The card --------------------------------------------------------------------------------
  cardWhen: copyText.default("When: {{when}}"),
  cardLooks: copyText.default("Looks at: {{what}}"),
  cardTells: copyText.default("Tells you: {{what}}"),
  cardAsks: copyText.default("Asks you first: {{what}}"),
  cardNext: copyText.default("Next: {{when}}"),
  cardPaused: copyText.default("Paused. Tap Resume to start it again."),
  cardEnded: copyText.default("It's stopped: {{why}}."),
  cardRuns: copyText.default("Last runs:"),
  cardNoRuns: copyText.default("No runs yet."),
  buttonRunNow: copyText.default("Run now"),
  buttonPause: copyText.default("Pause"),
  buttonResume: copyText.default("Resume"),
  buttonEdit: copyText.default("Edit"),
  buttonDelete: copyText.default("Delete"),
  // A recipe's automation ends its days with [Stop]; the recipe itself stays kept (9B, WS-34).
  buttonStop: copyText.default("Stop"),
  buttonOpen: copyText.default("Open {{site}}"),
  // When and what, in the card's words --------------------------------------------------------
  everyDay: copyText.default("every day at {{time}}"),
  weekdays: copyText.default("weekdays at {{time}}"),
  weekends: copyText.default("weekends at {{time}}"),
  onDays: copyText.default("every {{days}} at {{time}}"),
  onArrive: copyText.default("when you get to {{place}}"),
  onLeave: copyText.default("when you leave {{place}}"),
  orFallback: copyText.default(", or at {{time}} if I can't see where you are"),
  readNone: copyText.default("nothing, it just reminds you"),
  readFare: copyText.default("Google Flights, {{from}} to {{to}}, {{dates}}"),
  readPrice: copyText.default("the price on {{site}}"),
  readPage: copyText.default("{{site}}"),
  readPageFor: copyText.default('{{site}}, for "{{phrase}}"'),
  readSlot: copyText.default("open times on {{site}}{{for}}"),
  readWeather: copyText.default("today's weather in {{city}}"),
  // A recipe of theirs, run in code with no model (the workspace round, HX83).
  // `{{recipe}}`, never `{{name}}`, which is the product's own name by the time this is filled.
  readCode: copyText.default("your recipe “{{recipe}}”, run offline"),
  nextWeekend: copyText.default("the next weekend"),
  nextWeekendOneWay: copyText.default("the next weekend, one way"),
  nextWeekdays: copyText.default("the next {{count}} {{day}}s"),
  onDates: copyText.default("{{dates}}"),
  tellsAlways: copyText.default("what it finds, every run"),
  tellsUnder: copyText.default("if one is under {{price}}"),
  tellsDrop: copyText.default("if it drops {{percent}}% or more"),
  tellsMoved: copyText.default("if it moves {{percent}}% or more"),
  tellsNew: copyText.default("only what's new"),
  tellsAppears: copyText.default('when "{{phrase}}" shows up'),
  tellsDisappears: copyText.default('when "{{phrase}}" goes'),
  tellsRain: copyText.default("if rain looks likely"),
  tellsHotter: copyText.default("if it'll be over {{celsius}}°C"),
  tellsColder: copyText.default("if it'll drop under {{celsius}}°C"),
  tellsAbove: copyText.default("if {{figure}} is over {{value}}"),
  tellsBelow: copyText.default("if {{figure}} is under {{value}}"),
  tellsWithCard: copyText.default("{{what}}, with the card"),
  tellsSaying: copyText.default('{{what}}: "{{say}}"'),
  stepFlight: copyText.default("taking the fare to the step before payment"),
  stepCheckout: copyText.default("taking it to the step before payment"),
  stepBook: copyText.default("taking the time to the step before it books"),
  stepCalendar: copyText.default("putting it on your calendar"),
  stepsNone: copyText.default("nothing, it only tells you"),
  // Runs ---------------------------------------------------------------------------------------
  runLine: copyText.default("{{when}}: {{what}}"),
  runQuietFare: copyText.default("cheapest {{price}}, not under {{below}}"),
  runQuietPrice: copyText.default("{{price}}, not under {{below}}"),
  runQuietSame: copyText.default("{{price}}, no real change"),
  runQuiet: copyText.default("nothing new"),
  runUnreadable: copyText.default("couldn't read {{site}}"),
  runHeld: copyText.default("found something, held for your quiet hours"),
  runOffered: copyText.default("{{what}}, sent you the card"),
  runTold: copyText.default("{{what}}, told you"),
  runSkipped: copyText.default("skipped"),
  runReminded: copyText.default("reminded you"),
  // What a run says ---------------------------------------------------------------------------
  fareHead: copyText.default("{{label}}: {{route}}, {{date}}{{back}}."),
  fareBack: copyText.default(", back {{date}}"),
  fareRow: copyText.default("{{n}}. {{price}}{{who}}"),
  fareUnder: copyText.default("Under your {{below}}."),
  fareCheapest: copyText.default("Cheapest is {{price}}{{who}}."),
  fareOffer: copyText.default(
    "Tap one to take it to the step before payment. I'll check the total with you first."
  ),
  priceNow: copyText.default("{{label}}: {{item}} is {{price}} now{{was}}."),
  priceWas: copyText.default(" (was {{was}})"),
  priceOffer: copyText.default(
    "Want me to take it to the step before payment? I'll check the total with you first."
  ),
  slotNow: copyText.default("{{label}}: {{times}} open on {{site}}{{for}}."),
  slotOffer: copyText.default(
    "Want me to take it to the step before it books? I'll check the details with you first."
  ),
  pageNow: copyText.default("{{label}}: {{what}}"),
  pageChanged: copyText.default("{{site}} changed."),
  pageAppears: copyText.default('"{{phrase}}" is on {{site}} now.'),
  pageDisappears: copyText.default('"{{phrase}}" is gone from {{site}}.'),
  weatherNow: copyText.default("{{label}}: {{weather}}."),
  codeNow: copyText.default("{{label}}: {{line}}"),
  codeMade: copyText.default("{{label}}: here's what it made."),
  sayLine: copyText.default("{{say}}"),
  placeArrived: copyText.default("You're at {{place}}: {{say}}"),
  placeLeft: copyText.default("Leaving {{place}}: {{say}}"),
  placeFallback: copyText.default(
    "It's {{time}} and I can't see where you are, so: {{say}}"
  ),
  late: copyText.default("(This ran late, at {{when}}.)"),
  // The next commit step ----------------------------------------------------------------------
  calendarAsk: copyText.default(
    'Want it on your calendar too? "{{title}}" on {{day}}.'
  ),
  calendarYes: copyText.default("Add it"),
  calendarNo: copyText.default("No thanks"),
  calendarAdded: copyText.default(
    'Added "{{title}}" to your calendar on {{day}}.'
  ),
  calendarNotAdded: copyText.default(
    "That didn't go on your calendar, and nothing changed there. Want me to try again?"
  ),
  /** An event whose answer was lost (ONP10): it may be on their calendar already. */
  calendarMaybeAdded: copyText.default(
    "I couldn't tell whether {{title}} went on your calendar, so it may be there already. Check your calendar first: I won't add it again unless you tap Add it."
  ),
  calendarNoAccount: copyText.default(
    "Connect your Google calendar and I'll add it. Nothing's on it yet."
  ),
  calendarLeft: copyText.default("Okay, nothing goes on your calendar."),
  // Taps and words ----------------------------------------------------------------------------
  ranNow: copyText.default("Running {{label}} now."),
  ranNowTooSoon: copyText.default(
    "It just ran. Give it a minute and tap again."
  ),
  paused: copyText.default(
    "Paused {{label}}. Tap Resume when you want it back."
  ),
  resumed: copyText.default("{{label}} is back on. Next run {{when}}."),
  editAsk: copyText.default(
    'What should change in {{label}}? Say it how you like: "make it Saturdays", "under ₹5,500", "at 7 pm".'
  ),
  deleteAsk: copyText.default("Delete {{label}}? It won't run again."),
  deleteYes: copyText.default("Yes, delete"),
  deleteNo: copyText.default("Keep it"),
  deleted: copyText.default("Deleted {{label}}."),
  kept: copyText.default("Kept {{label}}."),
  gone: copyText.default("That one's not running any more."),
  failedPause: copyText.default(
    "I couldn't read {{site}} for {{count}} runs in a row, so I've paused {{label}}. Tap Resume to try again."
  ),
  expired: copyText.default(
    "{{label}} has run for {{days}} days, so I've stopped it. Say if you want it back."
  ),
  // Countdowns --------------------------------------------------------------------------------
  countdownHead: copyText.default("{{what}}"),
  countdownOpens: copyText.default("Opens {{when}}"),
  countdownLeft: copyText.default("In {{left}}"),
  countdownOpen: copyText.default("It's open now."),
  countdownRings: copyText.default("I'll ping you {{alarms}} before."),
  countdownNever: copyText.default(
    "I won't book it for you: scarce tickets and slots are yours to grab."
  ),
  countdownAlarm: copyText.default("{{what}} opens in {{left}}."),
  countdownAlarmNow: copyText.default("{{what}} opens now. Go!"),
  // The weekly recap --------------------------------------------------------------------------
  recapHead: copyText.default("What I did for you this week:"),
  recapNone: copyText.default(
    "A quiet week: nothing done for you on the record."
  ),
  recapSent: copyText.default("sent {{count}} {{messages}} you approved"),
  recapWrote: copyText.default(
    "made {{count}} {{changes}} to your accounts you approved"
  ),
  recapPlaced: copyText.default("placed {{count}} {{orders}} you approved"),
  recapHanded: copyText.default("handed you {{count}} {{payments}} to finish"),
  recapShared: copyText.default("shared {{count}} {{pages}}"),
  recapTold: copyText.default("sent {{count}} {{alerts}} you set up"),
  recapJobs: copyText.default("finished {{count}} {{jobs}}"),
  recapStopped: copyText.default(
    "held back {{count}} {{sends}} you didn't approve"
  ),
  recapStanding: copyText.default("Still running for you:"),
  recapUndoNote: copyText.default("Tap to undo what can still be undone."),
  recapFoot: copyText.default(
    'From my own record, the ledger. Say "what did you do" for every line.'
  ),
  buttonStopSharing: copyText.default("Stop sharing {{title}}"),
  buttonStopWatch: copyText.default("Stop {{label}}"),
  buttonPauseAutomation: copyText.default("Pause {{label}}"),
  recapUndone: copyText.default("Done: {{what}}."),
  recapCannotUndo: copyText.default("That can't be undone from here any more."),
});
export type AutomationCopy = z.infer<typeof automationCopySchema>;
