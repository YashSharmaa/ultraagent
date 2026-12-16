/**
 * What circles say, in fixed words a model never writes (decisions CR1 to CR14). Sentence case,
 * short and warm (WV1). `{{name}}` is the product's name. `{{inviter}}`, `{{called}}`, `{{other}}`,
 * `{{subject}}`, `{{asker}}` and `{{setter}}` are names people use for each other: a person's own
 * words, used as a label and nothing more. `{{what}}` in a reminder is the words of whoever set it.
 *
 * What a parent reads (the invite card, a care reminder and its buttons, a scam check, simple mode
 * and an "about" line) is written in Hindi and in Hinglish too, under `hi` and `hinglish`, and goes
 * out in the language they chose or last wrote in (F4, CR-01). Wording changes here or in
 * `copy.circles` in the config.
 */
import { z } from "zod";

const copyText = z.string().min(1);

/** One line per scope, said to the person whose it is ("yours") or to the one it serves. */
function scopeLines(lines: {
  readonly free_busy: string;
  readonly eta: string;
  readonly care_reminders: string;
  readonly escalate: string;
  readonly scam_alerts: string;
  readonly spend_approval: string;
  readonly messages: string;
}) {
  return z
    .strictObject({
      free_busy: z.string().min(1).default(lines.free_busy),
      eta: z.string().min(1).default(lines.eta),
      care_reminders: z.string().min(1).default(lines.care_reminders),
      escalate: z.string().min(1).default(lines.escalate),
      scam_alerts: z.string().min(1).default(lines.scam_alerts),
      spend_approval: z.string().min(1).default(lines.spend_approval),
      messages: z.string().min(1).default(lines.messages),
    })
    .prefault({});
}

/** The signs a scam check can name, each as a short phrase that reads after "This has signs of a scam:". */
function signLines(lines: {
  readonly asks_secret_code: string;
  readonly asks_to_click: string;
  readonly urgent_threat: string;
  readonly pretends_official: string;
  readonly asks_payment: string;
  readonly prize_or_job: string;
  readonly asks_install: string;
  readonly asks_details: string;
  readonly hidden_link: string;
  readonly bare_address_link: string;
}) {
  return z
    .strictObject({
      asks_secret_code: z.string().min(1).default(lines.asks_secret_code),
      asks_to_click: z.string().min(1).default(lines.asks_to_click),
      urgent_threat: z.string().min(1).default(lines.urgent_threat),
      pretends_official: z.string().min(1).default(lines.pretends_official),
      asks_payment: z.string().min(1).default(lines.asks_payment),
      prize_or_job: z.string().min(1).default(lines.prize_or_job),
      asks_install: z.string().min(1).default(lines.asks_install),
      asks_details: z.string().min(1).default(lines.asks_details),
      hidden_link: z.string().min(1).default(lines.hidden_link),
      bare_address_link: z.string().min(1).default(lines.bare_address_link),
    })
    .prefault({});
}

/** The lines a parent reads, in one language. English is the default set, at the top level. */
const parentLines = (lines: {
  readonly inviteCard: string;
  readonly inviteAgreeButton: string;
  readonly inviteNoButton: string;
  readonly inviteWaitingInviter: string;
  readonly inviteDeclinedJoiner: string;
  readonly inviteNothingKept: string;
  readonly joinedJoiner: string;
  readonly notThemJoiner: string;
  readonly circleFullJoiner: string;
  readonly careAsk: string;
  readonly careAskSetBy: string;
  readonly careDoneButton: string;
  readonly careSnoozeButton: string;
  readonly careDoneReply: string;
  readonly careSnoozedReply: string;
  readonly careDoneShown: string;
  readonly carePassed: string;
  readonly scamSigns: string;
  readonly scamWarning: string;
  readonly scamUnclear: string;
  readonly scamNoSigns: string;
  readonly scamCouldNotCheck: string;
  readonly parentOn: string;
  readonly parentOff: string;
  readonly circlesOff: string;
  readonly etaLine: string;
  readonly etaArrived: string;
  readonly window: string;
}) => ({
  inviteCard: copyText.default(lines.inviteCard),
  inviteAgreeButton: copyText.default(lines.inviteAgreeButton),
  inviteNoButton: copyText.default(lines.inviteNoButton),
  inviteWaitingInviter: copyText.default(lines.inviteWaitingInviter),
  inviteDeclinedJoiner: copyText.default(lines.inviteDeclinedJoiner),
  inviteNothingKept: copyText.default(lines.inviteNothingKept),
  joinedJoiner: copyText.default(lines.joinedJoiner),
  notThemJoiner: copyText.default(lines.notThemJoiner),
  circleFullJoiner: copyText.default(lines.circleFullJoiner),
  careAsk: copyText.default(lines.careAsk),
  careAskSetBy: copyText.default(lines.careAskSetBy),
  careDoneButton: copyText.default(lines.careDoneButton),
  careSnoozeButton: copyText.default(lines.careSnoozeButton),
  careDoneReply: copyText.default(lines.careDoneReply),
  careSnoozedReply: copyText.default(lines.careSnoozedReply),
  careDoneShown: copyText.default(lines.careDoneShown),
  carePassed: copyText.default(lines.carePassed),
  scamSigns: copyText.default(lines.scamSigns),
  scamWarning: copyText.default(lines.scamWarning),
  scamUnclear: copyText.default(lines.scamUnclear),
  scamNoSigns: copyText.default(lines.scamNoSigns),
  scamCouldNotCheck: copyText.default(lines.scamCouldNotCheck),
  parentOn: copyText.default(lines.parentOn),
  parentOff: copyText.default(lines.parentOff),
  // A circle's button tapped where circles are switched off: it did nothing (cold audit 34).
  circlesOff: copyText.default(lines.circlesOff),
  etaLine: copyText.default(lines.etaLine),
  etaArrived: copyText.default(lines.etaArrived),
  /** How long an escalation waits: `{{hours}}` or `{{minutes}}`, filled by code. */
  window: copyText.default(lines.window),
});

const english = {
  inviteCard:
    "{{inviter}} asks to add you to their circle on {{name}}, the AI agent. Tap a line to turn it on or off, then Agree. Nothing is shared until you both say yes, and you can take any of it back at any time.",
  inviteAgreeButton: "Agree",
  inviteNoButton: "No thanks",
  inviteWaitingInviter:
    "Done. I've asked {{inviter}} to confirm it's you. Nothing is shared until then.",
  inviteDeclinedJoiner:
    "Okay, nothing was shared. I'll tell {{inviter}} you said no thanks.",
  inviteNothingKept: "Turn at least one line on first, or tap No thanks.",
  joinedJoiner:
    "Done: you're in {{inviter}}'s circle.\n{{lines}}\nSay \"my circle\" any time to see it or take anything back.",
  notThemJoiner:
    "{{inviter}} says that invite wasn't meant for you, so nothing was shared.",
  circleFullJoiner:
    "Nothing was shared: a circle holds at most {{limit}} people, and yours or {{inviter}}'s is full. Someone has to leave one first.",
  careAsk: "⏰ Time for {{what}}.",
  careAskSetBy: "⏰ Time for {{what}}. ({{setter}} set this reminder.)",
  careDoneButton: "✅ Done",
  careSnoozeButton: "⏰ In 10 minutes",
  careDoneReply: "Great, noted ✅",
  careSnoozedReply: "Okay, I'll remind you again in 10 minutes.",
  careDoneShown: "✅ {{what}}: done at {{time}}.",
  carePassed: "That reminder has passed, so nothing changed.",
  scamSigns:
    "⚠️ This has signs of a scam: {{signs}}. I can't be sure, so don't click its links, don't share any code or PIN, and don't pay. If it says it's from your bank or a company, call them on the number in their own app or on your card, not one in the message.",
  scamWarning:
    "⚠️ Be careful with this one: {{signs}}. I can't be sure, so don't click its links or share any code until you've checked with the sender another way, on a number you already know.",
  scamUnclear:
    "I can't tell whether this is genuine, so treat it with care: don't click its links or share any code until you've checked with the sender another way.",
  scamNoSigns:
    "I don't see the usual signs of a scam, but I can't tell you it's safe. If it asks for money, a code or your details, check with the sender on a number you already know.",
  scamCouldNotCheck:
    "I couldn't check this properly just now. Until you can, don't click its links, share any code or pay.",
  parentOn:
    'Simple mode is on: big buttons, short answers, and I\'ll say them out loud too. Say "normal mode" any time to go back.',
  parentOff: "Back to normal mode.",
  circlesOff: "Circles are off here just now, so that did nothing.",
  etaLine:
    "{{subject}} is about {{minutes}} from {{place}} ({{distance}} in a straight line). Sent by {{subject}}'s AI assistant.",
  etaArrived:
    "{{subject}} is about at {{place}} now. Sent by {{subject}}'s AI assistant.",
  window: "{{amount}}",
} as const;

export const circleCopySchema = z.strictObject({
  ...parentLines(english),
  // The invite, as the inviter makes it (CR2).
  inviteMade: copyText.default(
    "Here's the invite for {{called}}. Send them this link: {{link}}\nOr they can send me {{code}} from their own chat with me. It works once, for 7 days. They'll see exactly what you asked for and choose, then you confirm it's them."
  ),
  inviteMadeNoLink: copyText.default(
    "Here's the invite for {{called}}: they send me {{code}} from their own chat with me. It works once, for 7 days. They'll see exactly what you asked for and choose, then you confirm it's them."
  ),
  inviteCopyButton: copyText.default("Copy the code"),
  inviteHindiButton: copyText.default("हिंदी में"),
  inviteEnglishButton: copyText.default("In English"),
  inviteDeclinedInviter: copyText.default(
    "{{called}} said no thanks to your circle invite. Nothing was shared."
  ),
  confirmQuestion: copyText.default(
    "{{who}} opened your invite for {{called}} and agreed to:\n{{lines}}\nIs that {{called}}?"
  ),
  confirmYesButton: copyText.default("Yes, that's {{called}}"),
  confirmNoButton: copyText.default("No, it isn't"),
  joinedInviter: copyText.default(
    'Done: {{called}} is in your circle.\n{{lines}}\nSay "my circle" any time to see it or take anything back.'
  ),
  notThemInviter: copyText.default(
    "Okay, nothing was shared. Make a new invite when you're ready."
  ),
  // A circle full on either side at the confirm: the cap the invite held, held again (cold audit 206).
  circleFullInviter: copyText.default(
    "{{called}} couldn't join, so nothing was shared: a circle holds at most {{limit}} people, and yours or theirs is full. Someone has to leave one first."
  ),
  codeWrong: copyText.default(
    "That circle code doesn't match an open invite. Check it with whoever sent it, or ask them for a new one."
  ),
  codeOwn: copyText.default(
    "That's your own invite. Send it to the person you want in your circle."
  ),
  codeSpent: copyText.default(
    "That invite has already been used or has run out. Ask for a new one."
  ),
  codeTooMany: copyText.default(
    "That's too many wrong codes for now. Try again in an hour."
  ),
  inviteRanOut: copyText.default(
    "That circle invite ran out before it was confirmed, so nothing was shared."
  ),
  // Each scope in plain words: to the person whose it is, and to the one it serves.
  yours: scopeLines({
    free_busy:
      "{{other}} can find a time with you from your free and busy times, never your events.",
    eta: "You can send {{other}} about how far away you are, from your live location.",
    care_reminders: "{{other}} can set reminders that come to you.",
    escalate:
      "{{other}} is told if you don't tap a reminder within {{window}}.",
    scam_alerts:
      "{{other}} is told when a message you ask me about has signs of a scam, never the message.",
    spend_approval: "Your spends over {{cap}} wait for {{other}}'s tap.",
    messages: "You can message {{other}} here, and send them things.",
  }),
  theirs: scopeLines({
    free_busy:
      "You can find a time with {{other}} from their free and busy times.",
    eta: "{{other}} can send you about how far away they are.",
    care_reminders: "You can set reminders that go to {{other}}.",
    escalate:
      "You're told if {{other}} doesn't tap a reminder within {{window}}.",
    scam_alerts:
      "You're told when a message {{other}} asks me about has signs of a scam, never the message.",
    spend_approval: "{{other}}'s spends over {{cap}} wait for your tap.",
    messages: "{{other}} can message you here, and send you things.",
  }),
  /** A scope's name on a toggle button. */
  short: scopeLines({
    free_busy: "Free and busy times",
    eta: "About how far away",
    care_reminders: "Reminders",
    escalate: "Told if no tap",
    scam_alerts: "Scam alerts",
    spend_approval: "Spend approvals",
    messages: "Messages",
  }),
  signs: signLines({
    asks_secret_code: "it asks for a code, an OTP or a PIN",
    asks_to_click: "it pushes you to open a link",
    urgent_threat: "it threatens something bad unless you act fast",
    pretends_official: "it says it's from a bank, an office or a company",
    asks_payment: "it asks you to pay or send money",
    prize_or_job:
      "it offers a prize, a refund or a job that's too good to be true",
    asks_install: "it asks you to install an app or share your screen",
    asks_details: "it asks for your personal or bank details",
    hidden_link: "its link hides where it really goes",
    bare_address_link: "its link is a bare number, not a site's name",
  }),
  // Waiting, pending and lists (CR3, CR4).
  waitingFor: copyText.default("(waiting for {{who}}'s yes)"),
  waitingForYou: copyText.default("(waiting for your yes)"),
  listEmpty: copyText.default(
    'Nobody is in your circle yet. Say "add Mum to my circle" to invite someone. Nothing is shared until you both say yes.'
  ),
  listHead: copyText.default("Your circle:"),
  scopeAsk: copyText.default(
    "{{asker}} asks for one more thing in your circle:\n{{line}}\nDo you agree?"
  ),
  scopeAgreed: copyText.default("Done: {{line}}"),
  scopeDeclined: copyText.default("{{other}} said no to: {{line}}"),
  scopeEnded: copyText.default("{{other}} stopped this: {{line}}"),
  circleLeft: copyText.default(
    "{{other}} left your circle, so nothing is shared between you any more."
  ),
  // A care reminder nobody tapped (CR-01): to the one told, with the reminder's own words.
  escalated: copyText.default(
    "{{subject}} hasn't tapped their {{time}} reminder ({{what}}) yet. It went {{ago}} ago."
  ),
  escalatedLaterDone: copyText.default(
    "Update: {{subject}} tapped done on their {{time}} reminder ({{what}})."
  ),
  unconfirmedLabel: copyText.default(
    "{{subject}}'s {{time}} reminder: told if no tap"
  ),
  // Scam alerts to the circle: the signs, never the message (CR8).
  scamAlert: copyText.default(
    "{{subject}} asked me about a message with signs of a scam: {{signs}}. I told them not to click, share any code or pay. It might be worth a call."
  ),
  // ETAs (CR9), to the person sharing.
  etaSent: copyText.default("Sent to {{other}}: about {{minutes}} away."),
  etaWatchSet: copyText.default(
    "I'll tell {{other}} once, when you're about {{minutes}} from {{place}}, while you share your live location."
  ),
  etaWatchFired: copyText.default(
    "Told {{other}} you're about {{minutes}} from {{place}}."
  ),
  // Two-person approvals (CR-02, CR10).
  spendAsk: copyText.default(
    "{{subject}} wants to spend {{amount}} at {{payee}}: {{what}}. It's over the {{cap}} you both agreed, so it waits for your tap."
  ),
  spendApproveButton: copyText.default("Approve {{amount}}"),
  spendDeclineButton: copyText.default("Decline"),
  spendApprovedSpender: copyText.default(
    "{{other}} approved {{amount}} at {{payee}} ({{what}})."
  ),
  spendGoAheadButton: copyText.default("Go ahead"),
  spendGoAheadWords: copyText.default(
    "{{other}} approved it. Go ahead with {{what}} at {{payee}} for {{amount}}."
  ),
  spendDeclinedSpender: copyText.default(
    "{{other}} declined {{amount}} at {{payee}} ({{what}}), so nothing will be paid."
  ),
  spendApprovedApprover: copyText.default(
    "Approved: {{amount}} at {{payee}}. I've told {{subject}}."
  ),
  spendDeclinedApprover: copyText.default("Declined. I've told {{subject}}."),
  spendExpired: copyText.default(
    "{{other}} didn't answer about {{amount}} at {{payee}} within a day, so it wasn't approved."
  ),
  // Said to the spender where no model speaks, such as a tap on the money card (XJ2).
  spendWaitsAsked: copyText.default(
    "That's over the {{cap}} you agreed with {{other}}, so it waits for {{other}}'s tap. I've asked them, and nothing was paid."
  ),
  spendStillWaits: copyText.default(
    "That still waits for {{other}}'s tap: it's over the {{cap}} you agreed. Nothing was paid."
  ),
  spendDeclinedStands: copyText.default(
    "{{other}} declined this today, so nothing was paid."
  ),
  // Finding a time between two of our people (MC-05, CR11).
  timeAsk: copyText.default(
    "{{asker}} asks for {{minutes}} minutes with you: {{when}} (your time). Both your calendars are free then. Does it work?"
  ),
  timeAskUnseen: copyText.default(
    "{{asker}} asks for {{minutes}} minutes with you: {{when}} (your time). Does it work?"
  ),
  timeYesButton: copyText.default("Yes, that works"),
  timeOtherButton: copyText.default("Other times"),
  timeNoButton: copyText.default("No"),
  timeBookedAsker: copyText.default(
    "{{other}} said yes: {{when}}. It's in your calendar and theirs, with one video link."
  ),
  timeBookedOther: copyText.default(
    "Done: {{when}} with {{asker}}. It's in your calendar, with the video link."
  ),
  timeBookedOtherNoCalendar: copyText.default(
    "Done: {{when}} with {{asker}}. I couldn't put it in your calendar, so add it there yourself."
  ),
  /** Their event's answer was lost (ONP10): it may be on their calendar already. */
  timeBookedOtherMaybeCalendar: copyText.default(
    "Done: {{when}} with {{asker}}. I couldn't tell whether it reached your calendar, so it may be there already: check before adding it yourself. I won't add it again unless you ask."
  ),
  /** The asker's event's answer was lost (ONP10): it may be on their calendar already. */
  timeAgreedMaybeCalendar: copyText.default(
    "{{other}} said yes to {{when}}. I couldn't tell whether it reached your calendar, so it may be there already: check before adding it yourself. I won't add it again unless you ask."
  ),
  timeAgreedNoCalendar: copyText.default(
    "{{other}} said yes to {{when}}, but I couldn't put it in your calendar, so add it there yourself or connect Google again."
  ),
  timeNoAsker: copyText.default(
    "{{other}} can't do {{when}}. Want me to look for other times?"
  ),
  timeOtherAsker: copyText.default(
    "{{other}} asked for other times than {{when}}. Want me to look again?"
  ),
  timeToldAsker: copyText.default("Okay, I've told {{asker}}."),
  timeExpired: copyText.default(
    "{{other}} didn't answer about {{when}}, so nothing was booked."
  ),
  // Simple mode, offered once a care circle is made (CR6).
  parentOffer: copyText.default(
    "Would you like simple mode? Big buttons, short answers, and spoken too."
  ),
  parentOfferHindi: copyText.default("हिंदी में"),
  parentOfferHinglish: copyText.default("Hinglish mein"),
  parentOfferEnglish: copyText.default("In English"),
  parentOfferNo: copyText.default("No thanks"),
  /** The same lines a parent reads, in Hindi. */
  hi: z
    .strictObject(
      parentLines({
        inviteCard:
          "{{inviter}} आपको {{name}} (AI एजेंट) पर अपने सर्कल में जोड़ना चाहते हैं। किसी लाइन को चालू या बंद करने के लिए उस पर टैप करें, फिर 'मंज़ूर है' दबाएँ। जब तक आप दोनों हाँ नहीं कहते, कुछ भी साझा नहीं होगा, और आप कभी भी कुछ भी वापस ले सकते हैं।",
        inviteAgreeButton: "मंज़ूर है",
        inviteNoButton: "नहीं, धन्यवाद",
        inviteWaitingInviter:
          "हो गया। मैंने {{inviter}} से पुष्टि करने को कहा है कि यह आप ही हैं। तब तक कुछ भी साझा नहीं होगा।",
        inviteDeclinedJoiner:
          "ठीक है, कुछ भी साझा नहीं हुआ। मैं {{inviter}} को बता दूँगा कि आपने मना कर दिया।",
        inviteNothingKept: "पहले कम से कम एक लाइन चालू करें, या 'नहीं, धन्यवाद' दबाएँ।",
        joinedJoiner:
          'हो गया: आप {{inviter}} के सर्कल में हैं।\n{{lines}}\nइसे देखने या कुछ भी वापस लेने के लिए कभी भी "मेरा सर्कल" कहें।',
        notThemJoiner:
          "{{inviter}} कहते हैं कि वह न्योता आपके लिए नहीं था, इसलिए कुछ भी साझा नहीं हुआ।",
        circleFullJoiner:
          "कुछ भी साझा नहीं हुआ: एक सर्कल में ज़्यादा से ज़्यादा {{limit}} लोग हो सकते हैं, और आपका या {{inviter}} का सर्कल भर चुका है। पहले किसी एक सर्कल से किसी को हटना होगा।",
        careAsk: "⏰ {{what}} का समय हो गया है।",
        careAskSetBy:
          "⏰ {{what}} का समय हो गया है। ({{setter}} ने यह रिमाइंडर लगाया है।)",
        careDoneButton: "✅ हो गया",
        careSnoozeButton: "⏰ 10 मिनट बाद",
        careDoneReply: "बढ़िया, नोट कर लिया ✅",
        careSnoozedReply: "ठीक है, 10 मिनट बाद फिर याद दिलाऊँगा।",
        careDoneShown: "✅ {{what}}: {{time}} पर हो गया।",
        carePassed: "वह रिमाइंडर निकल चुका है, इसलिए कुछ नहीं बदला।",
        scamSigns:
          "⚠️ इसमें धोखाधड़ी के संकेत हैं: {{signs}}। मैं पक्का नहीं कह सकता, इसलिए इसके लिंक न खोलें, कोई कोड या PIN न बताएँ, और पैसे न भेजें। अगर यह आपके बैंक या किसी कंपनी के नाम से है, तो उनके अपने ऐप या आपके कार्ड पर लिखे नंबर पर फ़ोन करें, मैसेज वाले नंबर पर नहीं।",
        scamWarning:
          "⚠️ इससे सावधान रहें: {{signs}}। मैं पक्का नहीं कह सकता, इसलिए जब तक आप भेजने वाले से किसी जाने-पहचाने नंबर पर पक्का न कर लें, इसके लिंक न खोलें और कोई कोड न बताएँ।",
        scamUnclear:
          "मैं नहीं बता सकता कि यह असली है या नहीं, इसलिए सावधान रहें: भेजने वाले से किसी और तरीके से पक्का करने तक इसके लिंक न खोलें और कोई कोड न बताएँ।",
        scamNoSigns:
          "मुझे धोखाधड़ी के आम संकेत नहीं दिखे, लेकिन मैं यह नहीं कह सकता कि यह सुरक्षित है। अगर इसमें पैसे, कोड या आपकी जानकारी माँगी गई है, तो भेजने वाले से किसी जाने-पहचाने नंबर पर पक्का कर लें।",
        scamCouldNotCheck:
          "मैं अभी इसे ठीक से जाँच नहीं पाया। तब तक इसके लिंक न खोलें, कोई कोड न बताएँ और पैसे न भेजें।",
        parentOn:
          'सरल मोड चालू है: बड़े बटन, छोटे जवाब, और मैं उन्हें बोलकर भी भेजूँगा। वापस जाने के लिए कभी भी "सामान्य मोड" कहें।',
        parentOff: "सामान्य मोड चालू है।",
        circlesOff: "सर्कल अभी यहाँ बंद हैं, इसलिए उससे कुछ नहीं हुआ।",
        etaLine:
          "{{subject}} {{place}} से लगभग {{minutes}} दूर हैं (सीधी रेखा में {{distance}})। {{subject}} के AI असिस्टेंट ने भेजा।",
        etaArrived:
          "{{subject}} लगभग {{place}} पहुँच गए हैं। {{subject}} के AI असिस्टेंट ने भेजा।",
        window: "{{amount}}",
      })
    )
    .prefault({}),
  hiYours: scopeLines({
    free_busy:
      "{{other}} आपके खाली और व्यस्त समय से आपके साथ समय तय कर सकते हैं, आपके इवेंट कभी नहीं दिखेंगे।",
    eta: "आप {{other}} को बता सकते हैं कि आप लगभग कितनी दूर हैं, आपकी लाइव लोकेशन से।",
    care_reminders: "{{other}} आपके लिए रिमाइंडर लगा सकते हैं।",
    escalate:
      "अगर आप {{window}} में किसी रिमाइंडर पर टैप नहीं करते, तो {{other}} को बताया जाएगा।",
    scam_alerts:
      "अगर आप मुझसे किसी ऐसे मैसेज के बारे में पूछें जिसमें धोखाधड़ी के संकेत हों, तो {{other}} को बताया जाएगा, मैसेज कभी नहीं।",
    spend_approval: "{{cap}} से ज़्यादा का आपका खर्च {{other}} के टैप का इंतज़ार करेगा।",
    messages: "आप यहाँ {{other}} को मैसेज और चीज़ें भेज सकते हैं।",
  }),
  hiTheirs: scopeLines({
    free_busy: "आप {{other}} के खाली और व्यस्त समय से उनके साथ समय तय कर सकते हैं।",
    eta: "{{other}} आपको बता सकते हैं कि वे लगभग कितनी दूर हैं।",
    care_reminders: "आप {{other}} के लिए रिमाइंडर लगा सकते हैं।",
    escalate:
      "अगर {{other}} {{window}} में किसी रिमाइंडर पर टैप नहीं करते, तो आपको बताया जाएगा।",
    scam_alerts:
      "अगर {{other}} मुझसे किसी ऐसे मैसेज के बारे में पूछें जिसमें धोखाधड़ी के संकेत हों, तो आपको बताया जाएगा, मैसेज कभी नहीं।",
    spend_approval: "{{cap}} से ज़्यादा का {{other}} का खर्च आपके टैप का इंतज़ार करेगा।",
    messages: "{{other}} यहाँ आपको मैसेज और चीज़ें भेज सकते हैं।",
  }),
  hiShort: scopeLines({
    free_busy: "खाली और व्यस्त समय",
    eta: "लगभग कितनी दूर",
    care_reminders: "रिमाइंडर",
    escalate: "टैप न हो तो बताना",
    scam_alerts: "धोखाधड़ी की चेतावनी",
    spend_approval: "खर्च की मंज़ूरी",
    messages: "मैसेज",
  }),
  hiSigns: signLines({
    asks_secret_code: "इसमें कोड, OTP या PIN माँगा गया है",
    asks_to_click: "यह आपको लिंक खोलने के लिए कह रहा है",
    urgent_threat: "यह जल्दी न करने पर नुकसान की धमकी देता है",
    pretends_official: "यह खुद को बैंक, दफ़्तर या कंपनी का बताता है",
    asks_payment: "इसमें पैसे भेजने को कहा गया है",
    prize_or_job:
      "इसमें इनाम, रिफ़ंड या नौकरी का ऐसा वादा है जो सच होने के लिए बहुत अच्छा है",
    asks_install: "इसमें कोई ऐप डालने या स्क्रीन दिखाने को कहा गया है",
    asks_details: "इसमें आपकी निजी या बैंक की जानकारी माँगी गई है",
    hidden_link: "इसका लिंक छिपाता है कि वह असल में कहाँ जाता है",
    bare_address_link: "इसका लिंक किसी साइट का नाम नहीं, सिर्फ़ नंबर है",
  }),
  /** The same lines a parent reads, in Hindi written in Latin letters. */
  hinglish: z
    .strictObject(
      parentLines({
        inviteCard:
          "{{inviter}} aapko {{name}} (AI agent) par apne circle mein jodna chahte hain. Kisi line ko on ya off karne ke liye us par tap kariye, phir 'Manzoor hai' dabaiye. Jab tak aap dono haan nahi kehte, kuch bhi share nahi hoga, aur aap kabhi bhi kuch bhi wapas le sakte hain.",
        inviteAgreeButton: "Manzoor hai",
        inviteNoButton: "Nahi, dhanyavaad",
        inviteWaitingInviter:
          "Ho gaya. Maine {{inviter}} se confirm karne ko kaha hai ki yeh aap hi hain. Tab tak kuch share nahi hoga.",
        inviteDeclinedJoiner:
          "Theek hai, kuch share nahi hua. Main {{inviter}} ko bata dunga ki aapne mana kar diya.",
        inviteNothingKept:
          "Pehle kam se kam ek line on kariye, ya 'Nahi, dhanyavaad' dabaiye.",
        joinedJoiner:
          'Ho gaya: aap {{inviter}} ke circle mein hain.\n{{lines}}\nIse dekhne ya kuch wapas lene ke liye kabhi bhi "mera circle" kahiye.',
        notThemJoiner:
          "{{inviter}} kehte hain ki woh invite aapke liye nahi tha, isliye kuch share nahi hua.",
        circleFullJoiner:
          "Kuch share nahi hua: ek circle mein zyada se zyada {{limit}} log ho sakte hain, aur aapka ya {{inviter}} ka circle bhar chuka hai. Pehle kisi ek circle se kisi ko hatna hoga.",
        careAsk: "⏰ {{what}} ka time ho gaya hai.",
        careAskSetBy:
          "⏰ {{what}} ka time ho gaya hai. ({{setter}} ne yeh reminder lagaya hai.)",
        careDoneButton: "✅ Ho gaya",
        careSnoozeButton: "⏰ 10 minute baad",
        careDoneReply: "Badhiya, note kar liya ✅",
        careSnoozedReply: "Theek hai, 10 minute baad phir yaad dilaunga.",
        careDoneShown: "✅ {{what}}: {{time}} par ho gaya.",
        carePassed: "Woh reminder nikal chuka hai, isliye kuch nahi badla.",
        scamSigns:
          "⚠️ Ismein fraud ke sign hain: {{signs}}. Main pakka nahi keh sakta, isliye iske link mat kholiye, koi code ya PIN mat bataiye, aur paise mat bhejiye. Agar yeh aapke bank ya kisi company ke naam se hai, to unke apne app ya aapke card par likhe number par phone kariye, message wale number par nahi.",
        scamWarning:
          "⚠️ Isse savdhaan rahiye: {{signs}}. Main pakka nahi keh sakta, isliye jab tak bhejne wale se kisi jaane-pehchaane number par pakka na kar lein, iske link mat kholiye aur koi code mat bataiye.",
        scamUnclear:
          "Main nahi bata sakta ki yeh asli hai ya nahi, isliye savdhaan rahiye: bhejne wale se kisi aur tareeke se pakka karne tak iske link mat kholiye aur koi code mat bataiye.",
        scamNoSigns:
          "Mujhe fraud ke aam sign nahi dikhe, lekin main yeh nahi keh sakta ki yeh safe hai. Agar ismein paise, code ya aapki jaankari maangi gayi hai, to bhejne wale se kisi jaane-pehchaane number par pakka kar lijiye.",
        scamCouldNotCheck:
          "Main abhi ise theek se check nahi kar paaya. Tab tak iske link mat kholiye, koi code mat bataiye aur paise mat bhejiye.",
        parentOn:
          'Simple mode on hai: bade button, chhote jawab, aur main bolkar bhi bhejunga. Wapas jaane ke liye kabhi bhi "normal mode" kahiye.',
        parentOff: "Normal mode on hai.",
        circlesOff: "Circles abhi yahan band hain, isliye usse kuch nahi hua.",
        etaLine:
          "{{subject}} {{place}} se lagbhag {{minutes}} door hain (seedhi line mein {{distance}}). {{subject}} ke AI assistant ne bheja.",
        etaArrived:
          "{{subject}} lagbhag {{place}} pahunch gaye hain. {{subject}} ke AI assistant ne bheja.",
        window: "{{amount}}",
      })
    )
    .prefault({}),
  hinglishSigns: signLines({
    asks_secret_code: "ismein code, OTP ya PIN maanga gaya hai",
    asks_to_click: "yeh aapko link kholne ko keh raha hai",
    urgent_threat: "yeh jaldi na karne par nuksaan ki dhamki deta hai",
    pretends_official: "yeh khud ko bank, office ya company ka batata hai",
    asks_payment: "ismein paise bhejne ko kaha gaya hai",
    prize_or_job: "ismein inaam, refund ya naukri ka bahut achha vaada hai",
    asks_install: "ismein koi app daalne ya screen dikhane ko kaha gaya hai",
    asks_details: "ismein aapki personal ya bank ki jaankari maangi gayi hai",
    hidden_link: "iska link chhupata hai ki woh asal mein kahan jaata hai",
    bare_address_link: "iska link kisi site ka naam nahi, sirf number hai",
  }),
});
export type CircleCopy = z.infer<typeof circleCopySchema>;

/** The languages a parent's lines go out in. */
export const careLanguages = ["en", "hi", "hinglish"] as const;
export type CareLanguage = (typeof careLanguages)[number];

/** A parent's lines in their language, with English for anything not written there. */
export function parentCopyIn(copy: CircleCopy, language: CareLanguage) {
  if (language === "hi") return copy.hi;
  if (language === "hinglish") return copy.hinglish;
  return copy;
}

/** `{{key}}` filled from the values, each value as given. A key with no value stays as written. */
export function fillCircle(
  text: string,
  values: Readonly<Record<string, string>>
) {
  return text.replaceAll(/\{\{(\w+)\}\}/gu, (whole, key: string) =>
    Object.hasOwn(values, key) ? (values[key] ?? whole) : whole
  );
}
