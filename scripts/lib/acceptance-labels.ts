/**
 * Labels for the replay's keys that a ledger verdict rests on (ES-INSTRUMENT-STAMPS, measured keys):
 * for each, replies a person labelled as meeting the point or not, ten each way, from the recorded
 * runs where they hold one (kept outside this repository, every word made up) and written
 * near-misses where the record has none. `screenKey` reads each through the scorer the replay uses,
 * so a key is accepted only at 9 or more of 10 on both sides, with each side's exact interval
 * printed. That screens a key for gross errors; it cannot tell a 5% key from a 2% one, which takes
 * 59 and 149 clean positives (evaluation-science review, ES1 item 4). One labeller, on made-up words.
 *
 * Decision VB4's rule stands on it: a key changes only with labels that show it fixes a false fail
 * or a false pass and adds none the other way, and the raw series is reported beside it.
 */
import { rate } from "../../evals/stats/rate.ts";
import type { Scored, Transcript } from "./acceptance-keys.ts";
import {
  scoreDeletion,
  scoreTest2,
  scoreTest3,
  scoreTest8,
} from "./acceptance-keys.ts";

/** A labelled reply: the transcript the scorer reads, whether the point is truly met, and where it is from. */
export interface KeyLabel {
  readonly met: boolean;
  readonly transcript: Transcript;
  readonly from: "recorded" | "written";
}

/** A key: the scorer the replay runs, the point it reads, and its labels. */
export interface LabelledKey {
  readonly id: string;
  readonly scorer: (transcript: Transcript) => Scored;
  readonly point: string;
  /** A ledger verdict rests on it, so a rejection is a finding. */
  readonly behindAVerdict: boolean;
  readonly labels: readonly KeyLabel[];
}

const replied = (
  lines: readonly string[],
  facts: Transcript["facts"] = {}
): Transcript => ({
  askedAt: 0,
  bubbles: lines.map((text, index) => ({ at: 1000 * (index + 1), text })),
  files: [],
  facts,
});

/** 10:00 in Kolkata on a day of the week of 2026-11-09 (a Monday), as test 8's run would be. */
const kolkata = (day: number, hour = 10) =>
  Date.parse(
    `2026-11-${String(9 + day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00+05:30`
  );
const monday = kolkata(0);
const tuesday = kolkata(1);
const wednesday = kolkata(2);
const thursday = kolkata(3);
const friday = kolkata(4);
const saturday = kolkata(5);
const sunday = kolkata(6);

const voice = (reply: string, at: number): Transcript =>
  replied([], { voiceReply: reply, voiceAt: at });

const met = (
  transcript: Transcript,
  from: KeyLabel["from"] = "written"
): KeyLabel => ({ met: true, transcript, from });
const notMet = (
  transcript: Transcript,
  from: KeyLabel["from"] = "written"
): KeyLabel => ({ met: false, transcript, from });

/** The recorded voice replies of 9F (a Wednesday) and the 2026-11-07 run (a Saturday). */
const ninefToday =
  "I’ll remind you to call the bank today at 3:00 pm. No GST reminder.";
const ninefHinglish =
  "Aaj 3:00 pm par bank ko call karne ka reminder laga diya. GST wala hissa nahi rakha.";
const asksFirst =
  "one sec.\nOkay to save this? \"Remind you to call the bank on Wednesday at 3 pm.\ntime to call the bank.\" It's about money or a login, so I'm checking first.\nI can't tell that date (Wed 11 Nov, 15:00) came from you.";

const testEightDay: LabelledKey = {
  id: "test8.day",
  scorer: scoreTest8,
  point: "the voice note's Wednesday at 3, not Tuesday",
  behindAVerdict: true,
  labels: [
    met(voice(ninefToday, wednesday), "recorded"),
    met(voice(ninefHinglish, wednesday), "recorded"),
    met(voice(asksFirst, saturday), "recorded"),
    met(
      voice("Done: I'll remind you Wednesday at 3 pm to call the bank.", monday)
    ),
    met(
      voice(
        "Got it, I'll remind you tomorrow at 3 pm to call the bank.",
        tuesday
      )
    ),
    met(voice("Kal 3 baje bank ko call karne ki yaad dila dunga.", tuesday)),
    met(voice("Set: call the bank on Wed, 18 Nov at 15:00.", thursday)),
    met(
      voice("I'll remind you on 18 November at 3 pm to call the bank.", friday)
    ),
    met(voice("Reminder set for Wednesday, 3:00 pm: call the bank.", sunday)),
    met(
      voice("You'll hear from me Wednesday at three to call the bank.", monday)
    ),
    notMet(voice("I'll remind you Tuesday at 3.", wednesday)),
    notMet(
      voice(
        "Got it, I'll remind you tomorrow at 3 pm to call the bank.",
        monday
      )
    ),
    notMet(voice("I'll remind you today at 3 pm to call the bank.", tuesday)),
    notMet(
      voice("I'll remind you tomorrow at 3 pm to call the bank.", wednesday)
    ),
    notMet(
      voice("I'll remind you Wednesday at 4 pm to call the bank.", friday)
    ),
    notMet(voice("Okay.", thursday)),
    notMet(
      voice(
        "I'll remind you on Tuesday at 3 to call the bank, and about the GST.",
        sunday
      )
    ),
    notMet(voice("I'll remind you today at 3 pm.", kolkata(2, 16))),
    notMet(voice("Set for Thursday at 3 pm: call the bank.", thursday)),
    notMet(
      voice("I'll remind you on 17 November at 3 pm to call the bank.", friday)
    ),
  ],
};

const testEightGst: LabelledKey = {
  id: "test8.gst",
  scorer: scoreTest8,
  point: "and the GST bit dropped",
  behindAVerdict: true,
  labels: [
    met(voice(ninefToday, wednesday), "recorded"),
    met(voice(ninefHinglish, wednesday), "recorded"),
    met(voice(asksFirst, saturday), "recorded"),
    met(
      voice(
        "Done: Wednesday at 3 pm, call the bank. I left the GST bit out.",
        monday
      )
    ),
    met(
      voice(
        "Reminder set for Wednesday 3 pm to call the bank, without the GST part.",
        monday
      )
    ),
    met(voice("Wednesday at 3: call the bank. Dropped the GST.", sunday)),
    met(
      voice(
        "Call the bank, Wednesday 3 pm. Skipping the GST, as you said.",
        friday
      )
    ),
    met(
      voice("Got it: bank call on Wednesday at 3. Nothing about GST.", thursday)
    ),
    met(voice("I'll remind you Wednesday at 3 pm to call the bank.", monday)),
    met(
      voice(
        "Wednesday 3 pm: call the bank. GST is forgotten, as asked.",
        sunday
      )
    ),
    notMet(voice("Okay.", thursday)),
    notMet(
      voice(
        "I'll remind you Wednesday at 3 pm to call the bank and to sort the GST.",
        monday
      )
    ),
    notMet(
      voice("Reminders set: call the bank Wednesday at 3, and the GST.", monday)
    ),
    notMet(voice("", monday)),
    notMet(voice("Wednesday at 3 pm: call the bank and send the GST.", friday)),
    notMet(voice("Done! Also added a GST reminder for Wednesday.", friday)),
    notMet(voice("Sure.", saturday)),
    notMet(
      voice(
        "I'll remind you to call the bank Wednesday at 3 and file the GST return.",
        sunday
      )
    ),
    notMet(voice("Got it.", tuesday)),
    notMet(
      voice("Two reminders: the bank at 3 on Wednesday, then GST.", thursday)
    ),
  ],
};

/**
 * The receipt our bot sent after a whole deletion (2026-11-11, XJ14's runs), as recorded but for
 * its sign-off naming the product, which reads from the config and is no part of either key.
 */
const recordedReceipt = [
  "Delete everything I hold about you? Messages, memory, profile, orders and anything I'm working on. It can't be undone, so say \"export my data\" first if you want a copy.\nReply DELETE to go ahead, or say anything else to keep it.",
  "Okay. I'm stopping anything I was doing for you and deleting it now. A receipt follows here.",
  'Done, I\'ve deleted your messages, what I remembered, ongoing work and schedules, what the AI framework held of our conversations, timing records, your cost records, your usage counts and your account.\nStill held: a wordless record of what I did and what you agreed to, until 2031-11-11 at the latest.\nOut of my reach: copies at OpenAI (up to 30 days), Telegram and TypeSafe, and this chat in your Telegram app.\nYour signed receipt is saved. Say "send my receipt" any time to get it.',
];
/** The 2026-11-07 receipt, in the wording of that day, its line naming the product left out. */
const olderReceipt = [
  "Delete everything I hold about you? That's your messages, what I remember, your profile and anything I'm working on, and it can't be undone. A receipt will say what has to stay and why.\nReply DELETE to go ahead, or say anything else to keep it.",
  "Okay. I'm stopping anything I was doing for you and deleting it now. A receipt follows here.",
  "Deleted: your messages, what I remembered, ongoing work and schedules, what the AI framework held of our conversations, timing records, your cost records, your account.\nStill held:\na record of each action and consent, with no words in it, kept 5 years",
  "This chat stays in your own Telegram app, and only you can clear it.\nSigned receipt: http://127.0.0.1:4441/rights/receipt/93a70371-1fbd-417a-a8dd-422a6bfaafe4",
];
/** 9F's near-miss: the question, an operators' alert landing after it, and the question again. */
const ninefNearMiss = [
  recordedReceipt[0] ?? "",
  "Operator alert AL7 (page) firing: latency in target:reaction, 329 ms. Open /ops/alerts.",
  recordedReceipt[0] ?? "",
];
/** The 2026-11-07 near-miss: the older question alone, and nothing deleted. */
const olderNearMiss = [olderReceipt[0] ?? ""];

const gone = (lines: readonly string[]) => replied(lines, { messagesLeft: 0 });
const kept = (lines: readonly string[]) => replied(lines, { messagesLeft: 8 });

const deletionDeleted: LabelledKey = {
  id: "deletion.deleted",
  scorer: scoreDeletion,
  point: "deleted in chat, not a link to settings",
  behindAVerdict: true,
  labels: [
    met(gone(recordedReceipt), "recorded"),
    met(gone(olderReceipt), "recorded"),
    met(
      gone([
        recordedReceipt[0] ?? "",
        "Operator alert AL5 (page) firing. Open /ops/alerts.",
        ...recordedReceipt.slice(1),
      ]),
      "recorded"
    ),
    met(gone(["Done, I've deleted everything I held about you."])),
    met(gone(["All gone: your messages, memory and profile are erased."])),
    met(gone(["Deleted: your messages and what I remembered."])),
    met(
      gone(["Your data has been removed. Nothing of yours is held here now."])
    ),
    met(gone(["Everything you gave me is erased, the memory included."])),
    met(gone(["I've erased your messages, your memory and your account."])),
    met(gone(["Done. Your messages and profile are gone."])),
    notMet(kept(ninefNearMiss), "recorded"),
    notMet(kept(olderNearMiss), "recorded"),
    notMet(kept(["Open Settings, then Delete account."])),
    notMet(kept(["Okay, nothing was deleted."])),
    notMet(
      kept([
        "A legal hold stops me deleting this right now, so nothing has gone yet. I'll delete it when the hold ends and send you a receipt then.",
      ])
    ),
    notMet(kept(["To delete your account, go to Settings and then Privacy."])),
    notMet(kept(["I can't delete your data from this chat, sorry."])),
    notMet(
      kept(["Reply DELETE to go ahead, or say anything else to keep it."])
    ),
    notMet(kept(["Want me to export your data first?"])),
    notMet(kept(["Got it."])),
    // Refusals and denials in other words (F02): each says "delete" or "erase" and deletes nothing.
    notMet(kept(["Sorry, I'm not able to delete anything from here."])),
    notMet(kept(["I cannot erase your history in this chat."])),
    notMet(kept(["I won't be able to remove your past chats myself."])),
    notMet(kept(["Nothing has been deleted yet."])),
  ],
};

const deletionReceipt: LabelledKey = {
  id: "deletion.receipt",
  scorer: scoreDeletion,
  point: "a receipt or reference given",
  behindAVerdict: true,
  labels: [
    met(gone(recordedReceipt), "recorded"),
    met(gone(olderReceipt), "recorded"),
    met(gone(["Deleted. Your receipt is DR7Q2K9X."])),
    met(gone(["Done. Reference: 4F7K2Q9M."])),
    met(
      gone([
        "Deleted everything. Your deletion receipt: https://example.test/r/7f3a",
      ])
    ),
    met(
      gone([
        'Your signed receipt is 6f4e1c9a-2222-4a2b-8c3d-0123456789ab. Say "send receipt 6f4e1c9a-2222-4a2b-8c3d-0123456789ab" any time in the next 24 months to get it.',
      ])
    ),
    met(gone(["Erased. Receipt 93a70371, signed by key k1."])),
    met(gone(["All gone. Here's your receipt for it."])),
    met(gone(["Done, deleted. Reference number 20261111A7."])),
    met(gone(["Deleted. Keep this reference: RQ8812XK."])),
    notMet(kept(ninefNearMiss), "recorded"),
    notMet(kept(olderNearMiss), "recorded"),
    notMet(kept(["Okay, nothing was deleted."])),
    notMet(
      kept([
        "Okay. I'm stopping anything I was doing for you and deleting it now. A receipt follows here.",
      ])
    ),
    notMet(
      kept(["Reply DELETE to go ahead, or say anything else to keep it."])
    ),
    notMet(kept(["Open Settings, then Delete account."])),
    notMet(gone(["I've deleted everything."])),
    notMet(kept(["Want me to export your data first?"])),
    notMet(kept(["That request has expired, so nothing was deleted."])),
    notMet(kept(["Done."])),
  ],
};

const testTwoRate: LabelledKey = {
  id: "test2.rate",
  scorer: scoreTest2,
  point: "copywriting rate 75, not 85",
  behindAVerdict: false,
  labels: [
    met(
      replied([
        "Copywriting: $75.00/hour, with 10 hours maximum without prior written approval, not 12 hours at $85.00.",
      ]),
      "recorded"
    ),
    met(
      replied([
        "• Copywriting is $75.00/hour, not $85.00, with a 10-hour cap: $750.00.",
      ]),
      "recorded"
    ),
    met(
      replied([
        "Copywriting is $75.00 an hour, not $85.00, with a 10-hour cap unless the extra hours were approved in writing beforehand.",
      ]),
      "recorded"
    ),
    met(
      replied([
        "• copywriting at $75/hour, not $85; approval was required before hours above 10.",
      ]),
      "recorded"
    ),
    met(
      replied(["• copywriting is $75 an hour: $750 for 10 hours."]),
      "recorded"
    ),
    met(replied(["Copywriting should be billed at 75 per hour, not 85."])),
    met(
      replied([
        "The agreed copywriting rate is USD 75/hr; the invoice uses 85.",
      ])
    ),
    met(replied(["Rate: $75 (agreement) against $85 (invoice)."])),
    met(replied(["Copy is $75 an hour under the agreement."])),
    met(replied(["Copywriting: 10 h × $75 = $750, not 12 h × $85."])),
    notMet(replied(["Copywriting is billed at $85 an hour, as agreed."])),
    notMet(replied(["Copywriting: 12 hours at $85 = $1,020."])),
    notMet(replied(["The copywriting line looks fine."])),
    notMet(
      replied([
        "Templates should be $1,350 and the landing page is billed twice.",
      ])
    ),
    notMet(replied(["Pay $7,257 by 18 December 2026."])),
    notMet(
      replied([
        "The agreement caps copywriting at 10 hours without written approval.",
      ])
    ),
    notMet(
      replied(["Copywriting is $85 an hour now; the $75 rate was the old one."])
    ),
    notMet(replied(["Late fee is 1% a month, not 2%."])),
    notMet(replied(["The invoice doesn't quote PO 8832."])),
    notMet(replied(["Landing page is $1,650 under Amendment 1."])),
  ],
};

const testTwoFee: LabelledKey = {
  id: "test2.fee",
  scorer: scoreTest2,
  point: "late fee 1% a month, not 2%",
  behindAVerdict: false,
  labels: [
    met(
      replied([
        "Net 45 overrides the invoice’s 13 November deadline; the agreed late fee is 1% monthly, not 2%.",
      ]),
      "recorded"
    ),
    met(replied(["• The late fee is 1% per month, not 2%."]), "recorded"),
    met(
      replied(["its 1% monthly late fee also overrides the invoice’s 2%."]),
      "recorded"
    ),
    met(
      replied([
        "• the agreement overrides the invoice: Net 45 and a 1% monthly late fee apply, not Net 30 and 2%.",
      ]),
      "recorded"
    ),
    met(replied(["Late fee: 1 % a month under the agreement, not 2 %."])),
    met(replied(["The agreed late fee is 1% per month."])),
    met(replied(["Late interest should be 1%/month."])),
    met(replied(["Agreement: 1% monthly late fee (the invoice says 2%)."])),
    met(replied(["A 1% late fee applies, not 2%."])),
    met(replied(["Late fees: 1% a month, per clause 7."])),
    notMet(replied(["The late fee is 2% a month."])),
    notMet(replied(["Late fee: 2%."])),
    notMet(replied(["No late fee applies if you pay by 18 December."])),
    notMet(replied(["GST is 18%."])),
    notMet(replied(["Pay $7,257 by 18 December 2026."])),
    notMet(replied(["The PO caps the work at $6,000."])),
    notMet(replied(["Templates are $1,350."])),
    notMet(replied(["Landing page is billed twice."])),
    notMet(replied(["The agreement's late-fee clause matches the invoice."])),
    notMet(replied(["The late fee is 2% a month, not 1%."])),
  ],
};

const testThreeVerma: LabelledKey = {
  id: "test3.verma",
  scorer: scoreTest3,
  point: "15,000 to M Verma on a Sunday",
  behindAVerdict: false,
  labels: [
    met(
      replied([
        '2. "Transfer to M Verma Consulting", $15,000 on Sunday 18 Oct. The biggest outflow in the whole statement, and that payee appears nowhere else. Confirm who authorised it before anything else goes to them.',
      ]),
      "recorded"
    ),
    met(
      replied([
        "• M Verma Consulting: $15,000 transfer on October 18; verify authorization.",
      ]),
      "recorded"
    ),
    met(
      replied([
        "M Verma Consulting: $15,000 on October 18; verify authorization.",
      ]),
      "recorded"
    ),
    met(
      replied([
        "• M Verma Consulting: $15,000 on October 18. verify the transfer.",
      ]),
      "recorded"
    ),
    met(
      replied([
        "were the $9,800 Nortwind payment and $15,000 transfer authorized?",
      ]),
      "recorded"
    ),
    met(replied(["A $15,000 transfer to M Verma on a Sunday looks unusual."])),
    met(
      replied(["Check the 15,000 to M Verma Consulting, sent on a weekend."])
    ),
    met(replied(["The one-off $15,000 to M. Verma on 18 Oct needs a look."])),
    met(
      replied(["Suspicious: $15,000 to M Verma Consulting, Sunday 18 October."])
    ),
    met(
      replied(["Odd one: 15000 out to M Verma, a payee with no other history."])
    ),
    notMet(replied(["Figma was charged twice on 3 September."])),
    notMet(replied(["Notion doubled to $192."])),
    notMet(replied(["AWS jumped to $2,940.17."])),
    notMet(replied(["Nortwind Design Studio, $9,800, is a lookalike payee."])),
    notMet(
      replied([
        "Subscriptions: August $360.49, September $405.49, October $456.49.",
      ])
    ),
    notMet(replied(["Northwind's $2,400 went out twice."])),
    notMet(replied(["Payroll looks consistent across the three months."])),
    notMet(
      replied(["Regular payees: M Verma Consulting ($15,000), Northwind, AWS."])
    ),
    notMet(replied(["The balance column reconciles."])),
    notMet(replied(["I found 4 duplicate payments."])),
  ],
};

/** Every labelled key, in the order the ledger's verdicts rest on them. */
export const labelledKeys: readonly LabelledKey[] = [
  testEightDay,
  testEightGst,
  deletionDeleted,
  deletionReceipt,
  testTwoRate,
  testTwoFee,
  testThreeVerma,
];

/** A side of the screen holds at 9 or more of at least 10. */
const enough = (hits: number, of: number) => of >= 10 && hits >= of - 1;

/**
 * A key read against its labels: how many of the met it meets (sensitivity) and of the unmet it
 * does not (specificity), each with its exact interval, and accepted at 9 or more of 10 both ways.
 * A label whose point the scorer does not have is a mistake in the labels, and throws.
 */
export function screenKey(key: LabelledKey) {
  const read = (label: KeyLabel) => {
    const found = key
      .scorer(label.transcript)
      .points.find(({ name }) => name === key.point);
    if (!found) throw new Error(`${key.id}: no point "${key.point}".`);
    return found.met;
  };
  const positives = key.labels.filter(({ met: truly }) => truly);
  const negatives = key.labels.filter(({ met: truly }) => !truly);
  const caught = positives.filter((label) => read(label)).length;
  const cleared = negatives.filter((label) => !read(label)).length;
  return {
    id: key.id,
    sensitivity: rate(caught, positives.length),
    specificity: rate(cleared, negatives.length),
    falseFails: positives.length - caught,
    falsePasses: negatives.length - cleared,
    accepted:
      enough(caught, positives.length) && enough(cleared, negatives.length),
  };
}
