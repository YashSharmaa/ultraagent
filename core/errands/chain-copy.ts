/**
 * What a person reads about a chain (wave 8, 8A; decisions CH1 onwards), in fixed words a model
 * never writes. Sentence case, short and warm (WV1). A line names the job by what it is (PW9):
 * `{{job}}` is the errand's own few words, and `{{label}}` the errand's or, where a step speaks, that
 * step's; `{{n}}` is a step's place from 1. `{{handle}}`, its number with the "#", is only in the
 * status line, which answers their own "status" (ER2), and their own "#2" still finds it. Spread
 * into `copy.errands`, so the config can change any of it. Pure.
 */
import { z } from "zod";

const copyText = z.string().min(1);

export const chainWords = {
  // The plan, read back before anything runs (CH2).
  chainPlanHead: copyText.default("{{job}}, here's the plan:"),
  chainEvery: copyText.default("Every {{every}} at {{at}}, until {{until}}:"),
  chainEveryDay: copyText.default("day"),
  chainEveryWeek: copyText.default("week"),
  chainJob: copyText.default("{{n}}. {{label}}"),
  chainJobLegs: copyText.default(", in up to {{legs}} stretches of 15 min"),
  chainOnlyNew: copyText.default(", telling you only what's new"),
  chainOnlyMoved: copyText.default(
    ", telling you only if it moves {{percent}}%"
  ),
  chainWatch: copyText.default("{{n}}. Watch {{label}}, {{every}}"),
  chainWaitUntil: copyText.default("{{n}}. Wait until {{when}}"),
  chainWaitHours: copyText.default("{{n}}. Wait {{hours}} hours"),
  chainWaitPaid: copyText.default("{{n}}. Wait for you to pay"),
  chainAsk: copyText.default("{{n}}. Ask you: {{question}}"),
  chainCheckout: copyText.default(
    "{{n}}. Take it to the step before payment on {{site}}, within {{total}} with fees{{refundable}}. Paying stays with you"
  ),
  chainFlight: copyText.default(
    "{{n}}. Take the fare to the step before payment on Google Flights, within {{total}} with fees{{refundable}}. Paying stays with you"
  ),
  chainRefundable: copyText.default(", refundable only"),
  chainCalendar: copyText.default("{{n}}. Add {{title}} to your calendar"),
  chainReminder: copyText.default("{{n}}. Remind you {{when}}: {{text}}"),
  chainReminderBefore: copyText.default(
    "{{n}}. Remind you the day before each one"
  ),
  chainMail: copyText.default(
    "{{n}}. Show you the email to {{to}}, and send it only once you say yes"
  ),
  chainCrm: copyText.default(
    "{{n}}. Show you each change to {{record}}, and write them only once you say yes"
  ),
  chainMakePage: copyText.default("{{n}}. Make a page of what it found"),
  chainMakeDocument: copyText.default(
    "{{n}}. Make a document of what it found"
  ),
  chainMakeDraft: copyText.default("{{n}}. Draft {{label}} for you to check"),
  chainTell: copyText.default("{{n}}. Tell you {{label}}"),
  chainBudget: copyText.default("It could use up to {{amount}} of model time."),
  chainStart: copyText.default("Start"),
  chainStartBudget: copyText.default("Start, up to {{amount}}"),
  // While it runs (CH3 to CH8).
  chainStarted: copyText.default("On it: {{label}}."),
  chainDeclined: copyText.default("Okay, I've left {{label}} there."),
  chainAskedNo: copyText.default("Okay, I've stopped {{label}} there."),
  chainAskLapsed: copyText.default(
    "I didn't hear back on {{label}}, so I've stopped it there."
  ),
  chainHitTold: copyText.default("{{job}}: {{what}}"),
  chainTakingIt: copyText.default(
    "Taking it to the step before payment now, as you said."
  ),
  chainNotCovered: copyText.default(
    "{{job}}: {{why}} Want me to go on anyway? I'll stop before payment."
  ),
  chainOverTotal: copyText.default(
    "it came to {{total}} with fees, over your {{max}}."
  ),
  chainNotRefundable: copyText.default("it isn't refundable."),
  chainOtherSite: copyText.default("it's on {{site}}, not {{wanted}}."),
  chainGrantGone: copyText.default("the go-ahead you gave has run out."),
  chainPayHandBack: copyText.default(
    "{{job}}: it's at the step before payment on {{site}}{{total}}. The payment is yours to make. Tap I've paid once it's done and I'll carry on."
  ),
  chainPaid: copyText.default("I've paid"),
  chainPaidThanks: copyText.default("Thanks, carrying on with {{job}}."),
  chainCalendarAdded: copyText.default(
    "{{job}}: added {{title}} to your calendar, {{when}}."
  ),
  chainReminderSet: copyText.default("{{job}}: I'll remind you {{when}}."),
  /**
   * An item a step found whose own title or note the job's steering explains, or that could not be
   * checked (RSA85): said in these words with the record's safe fields, never the worker's sentence.
   * `{{from}}` is the site of the one address the record it was kept against is from.
   */
  chainFindingFrom: copyText.default("An item from {{from}}"),
  chainFindingPlain: copyText.default("An item it found"),
  chainMailAsk: copyText.default(
    "{{job}}: okay to send this?\nTo {{to}}\nSubject: {{subject}}\n\n{{body}}"
  ),
  chainMailSent: copyText.default("{{job}}: sent to {{to}}."),
  chainCrmDone: copyText.default("{{job}}: {{record}} is updated."),
  chainNew: copyText.default("{{label}}, new since last time:"),
  chainMoved: copyText.default("{{label}}: {{value}} now (was {{was}})."),
  chainFound: copyText.default("{{label}}:"),
  /** What a job's step found that nothing read could confirm, after its marker (ANA1, LNM2). */
  chainFoundDoubt: copyText.default(
    "I couldn't double-check this part a second way: {{doubt}}"
  ),
  chainDone: copyText.default("{{label}} is done."),
  chainFailed: copyText.default("{{label}} couldn't finish: {{why}}"),
  chainEnded: copyText.default(
    "{{label}} has reached its end date, so I've stopped it."
  ),
  chainBudgetAsk: copyText.default(
    "{{label}} has used the {{amount}} you agreed. Keep going for up to {{more}} more?"
  ),
  chainDraftOffer: copyText.default(
    "{{job}}: {{label}}. Want me to draft it for you to check?"
  ),
  chainMakeOffer: copyText.default("{{job}}: {{label}}."),
  // Status lines and the digest.
  statusChain: copyText.default(
    "{{handle}} {{label}}: step {{step}} of {{steps}}, {{doing}}"
  ),
  chainDoingJob: copyText.default("working on it"),
  chainDoingWatch: copyText.default("watching"),
  chainDoingWatchLast: copyText.default("watching, last {{value}}"),
  chainDoingWait: copyText.default("waiting until {{when}}"),
  chainDoingPaid: copyText.default("waiting for you to pay"),
  chainDoingAsk: copyText.default("waiting on you"),
  chainDoingAct: copyText.default("on it"),
  chainDoingNext: copyText.default("next round {{when}}"),
  digestChain: copyText.default("{{what}}"),
  digestChecked: copyText.default("checked {{count}} times"),
  digestFound: copyText.default("{{count}} new"),
  digestNothingNew: copyText.default("nothing new"),
  digestLow: copyText.default("lowest {{value}}"),
  digestHit: copyText.default("it hit: {{value}}"),
} as const;

export const chainCopySchema = z.strictObject(chainWords);
export type ChainCopy = z.infer<typeof chainCopySchema>;

/** `{{key}}` filled from the values, and anything unnamed left empty. */
export function fillChain(
  template: string,
  values: Readonly<Record<string, string>>
) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (_, key: string) => values[key] ?? ""
  );
}
