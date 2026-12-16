/**
 * What people messaging says, in fixed words a model never writes (PX1 to PX14; plan section 2.7).
 * Sentence case, short and warm. These are the defaults: the lines themselves are written in
 * `copy.people` in `config/copy.ts`, and this schema is the safety net that matches them.
 *
 * Values filled in, each a label and nothing more: `{{from}}` is what the reader calls the sender
 * (their link's label, CR4), or the sender's call name through `safeName` where there is no link;
 * `{{who}}` is what the reader calls the other person; `{{say}}` is how they'd name them in a
 * command ("dhruv"); `{{handle}}` is a name as `shownAtName` shows it; `{{list}}` a group's name;
 * `{{words}}` a person's own words, as they wrote them. A relayed line starts with the fixed "↪",
 * which no line of the bot's own ever starts with (D16), so a line shaped "Name: ..." in a chat is
 * always a person's (A13).
 *
 * The frame, the cards and their buttons are written in Hindi and Hinglish too, chosen by
 * `languageOf`; a person's own words always stay as written.
 */
import { z } from "zod";
import type { OriginalKind } from "../media/originals";
import type { CareLanguage } from "./copy";

const copyText = z.string().min(1);

/** The buttons, in the reader's language. */
function buttonLines(lines: {
  readonly accept: string;
  readonly notNow: string;
  readonly block: string;
  readonly join: string;
  readonly send: string;
  readonly take: string;
  readonly leave: string;
  readonly justMute: string;
  readonly blockAnyway: string;
}) {
  return z
    .strictObject({
      accept: copyText.default(lines.accept),
      notNow: copyText.default(lines.notNow),
      block: copyText.default(lines.block),
      join: copyText.default(lines.join),
      send: copyText.default(lines.send),
      take: copyText.default(lines.take),
      leave: copyText.default(lines.leave),
      justMute: copyText.default(lines.justMute),
      blockAnyway: copyText.default(lines.blockAnyway),
    })
    .prefault({});
}

/** What a file they sent is called on a line with no words of theirs (DPT3), by its kind. */
function kindLines(lines: Readonly<Record<OriginalKind, string>>) {
  return z
    .strictObject({
      image: copyText.default(lines.image),
      pdf: copyText.default(lines.pdf),
      sheet: copyText.default(lines.sheet),
      document: copyText.default(lines.document),
      deck: copyText.default(lines.deck),
      text: copyText.default(lines.text),
      audio: copyText.default(lines.audio),
      video: copyText.default(lines.video),
      archive: copyText.default(lines.archive),
      other: copyText.default(lines.other),
    })
    .prefault({});
}

/** The English kind words, the same as every other line uses (`originalKindWords`). */
const englishKinds: Readonly<Record<OriginalKind, string>> = {
  image: "a picture",
  pdf: "a PDF",
  sheet: "a spreadsheet or table",
  document: "a document",
  deck: "a slide deck",
  text: "a text file",
  audio: "a recording",
  video: "a video",
  archive: "an archive",
  other: "a file",
};

/**
 * The lines a receiver reads that are written in Hindi and Hinglish too: the frame, the cards, the
 * caution after a line (DPT5), the caption on a made file, the answers to a card's buttons and the
 * notices people messaging sends on its own ("... accepted", "... joined", "... ended").
 */
function readerLines(lines: {
  readonly frame: string;
  readonly frameList: string;
  readonly frameListReply: string;
  readonly thingsFrom: string;
  readonly thingsFromMade: string;
  readonly thingsUnread: string;
  readonly requestCard: string;
  readonly requestCardScope: string;
  readonly requestCardList: string;
  readonly listCard: string;
  readonly relayCaution: string;
  readonly requestAccepted: string;
  readonly requestAcceptedSender: string;
  readonly requestNotNow: string;
  readonly requestLapsed: string;
  readonly listJoinedSelf: string;
  readonly listJoinedOwner: string;
  readonly listDeclined: string;
  readonly listLeftOwner: string;
  readonly listRemovedMember: string;
  readonly listEndedMember: string;
  readonly accept: string;
  readonly notNow: string;
  readonly block: string;
  readonly join: string;
  readonly leave: string;
  readonly kinds: Readonly<Record<OriginalKind, string>>;
}) {
  return z
    .strictObject({
      frame: copyText.default(lines.frame),
      frameList: copyText.default(lines.frameList),
      frameListReply: copyText.default(lines.frameListReply),
      thingsFrom: copyText.default(lines.thingsFrom),
      thingsFromMade: copyText.default(lines.thingsFromMade),
      thingsUnread: copyText.default(lines.thingsUnread),
      requestCard: copyText.default(lines.requestCard),
      requestCardScope: copyText.default(lines.requestCardScope),
      requestCardList: copyText.default(lines.requestCardList),
      listCard: copyText.default(lines.listCard),
      relayCaution: copyText.default(lines.relayCaution),
      requestAccepted: copyText.default(lines.requestAccepted),
      requestAcceptedSender: copyText.default(lines.requestAcceptedSender),
      requestNotNow: copyText.default(lines.requestNotNow),
      requestLapsed: copyText.default(lines.requestLapsed),
      listJoinedSelf: copyText.default(lines.listJoinedSelf),
      listJoinedOwner: copyText.default(lines.listJoinedOwner),
      listDeclined: copyText.default(lines.listDeclined),
      listLeftOwner: copyText.default(lines.listLeftOwner),
      listRemovedMember: copyText.default(lines.listRemovedMember),
      listEndedMember: copyText.default(lines.listEndedMember),
      accept: copyText.default(lines.accept),
      notNow: copyText.default(lines.notNow),
      block: copyText.default(lines.block),
      join: copyText.default(lines.join),
      leave: copyText.default(lines.leave),
      kinds: kindLines(lines.kinds),
    })
    .prefault({});
}

export const peopleCopySchema = z.strictObject({
  // Names (1.1)
  nameSet: copyText.default(
    "You're {{handle}} now. People can add you with it."
  ),
  nameAuto: copyText.default(
    "You're {{handle}}, so that's what they'll see. Say \"my handle is ...\" to change it."
  ),
  nameTaken: copyText.default(
    "{{handle}} is taken. {{free}} is free, want it?"
  ),
  nameTakenNoGuess: copyText.default("{{handle}} is taken. Try another?"),
  nameRefused: copyText.default(
    "That one can't be a handle. Try 3 to 20 letters, numbers, dots or underscores."
  ),
  nameTooClose: copyText.default(
    "That's too close to someone else's. Try another?"
  ),
  nameTooSoon: copyText.default(
    "You changed it recently. You can change it again on {{date}}."
  ),
  nameTooMany: copyText.default(
    "That's a lot of tries today. Try again tomorrow."
  ),
  nameSame: copyText.default("You're already {{handle}}."),
  // Requests (1.2)
  requestSent: copyText.default(
    "I've asked {{who}}. I'll tell you when they accept."
  ),
  requestCard: copyText.default(
    "{{from}} ({{handle}}) wants to connect, so you can message each other here."
  ),
  requestCardScope: copyText.default("{{from}} wants to message you here."),
  requestCardList: copyText.default(
    "{{from}} ({{handle}}) wants to connect and add you to {{list}}. Anyone in it can message everyone in it."
  ),
  requestAccepted: copyText.default(
    'You\'re connected with {{from}}. Say "tell {{say}} ..." anytime.'
  ),
  requestAcceptedSender: copyText.default(
    '{{who}} accepted. Say "tell {{say}} ..." to message them.'
  ),
  requestNotNow: copyText.default(
    "Okay. {{from}} won't hear that you said no."
  ),
  requestLapsed: copyText.default(
    "{{who}} didn't accept, so I've let the request go."
  ),
  requestNotFound: copyText.default(
    "I can't find {{who}} among your people. Ask for their handle, or send them yours: {{handle}}."
  ),
  // The same, where their handle was given to them just now (PX18): said so they notice it.
  requestNotFoundNew: copyText.default(
    "I can't find {{who}} among your people. Ask for their handle, or send them yours. You're {{handle}} now: people add you with it, and you can change it by saying \"my handle is ...\"."
  ),
  requestAlready: copyText.default("You're already connected with {{who}}."),
  requestCapped: copyText.default(
    "That's a lot of requests today. Try again tomorrow."
  ),
  requestSelf: copyText.default("That's your own handle."),
  // Messages and replies (1.3, 1.4): the relay's lines
  frame: copyText.default("↪ {{from}}:\n{{words}}"),
  frameList: copyText.default("↪ {{from}} to {{list}}:\n{{words}}"),
  frameListReply: copyText.default("↪ {{from}} ({{list}}):\n{{words}}"),
  thingsFrom: copyText.default("From {{from}}"),
  thingsFromMade: copyText.default("From {{from}} · {{label}}"),
  // Under that caption, where the screen read what came with it as instructions to an assistant
  // (PX21): the file still reaches them, and the receiver's assistant never reads it (PXV4).
  thingsUnread: copyText.default(
    "I haven't read this one: part of it reads like instructions to an assistant."
  ),
  sent: copyText.default("Sent to {{who}}."),
  sentList: copyText.default("Sent to {{list}} ({{count}})."),
  // Said only where it is on its way (PX22): no need to send it again, as three sends of one file
  // became three copies on 2026-12-04.
  heldLater: copyText.default(
    "It'll reach {{who}} a little later, so there's no need to send it again."
  ),
  // To the sender, where a line they were told would reach someone later could not go after all
  // (PX22): its gate dropped it, the send failed, or the yes it stood on was gone. The same words
  // whatever stopped it. Never for a block or a removal, which are silent (plan 3.6).
  heldLost: copyText.default(
    "The message I was holding for {{who}} didn't go through after all. You can send it again."
  ),
  // To the sender, where a line they were told would reach someone later was sent and no answer
  // said whether it arrived (LAH1): never told as lost, and never sent again by us.
  heldUnclear: copyText.default(
    "The message I was holding for {{who}} may have reached them, but I couldn't confirm it. Check with them before sending it again."
  ),
  notConnected: copyText.default(
    'You\'re not connected to {{who}}. Say "add {{ask}}" to ask.'
  ),
  notConnectedAnymore: copyText.default(
    "You're not connected to {{who}} anymore."
  ),
  notAcceptedYet: copyText.default(
    "{{who}} hasn't accepted yet, so I can't send that."
  ),
  couldNotReach: copyText.default("I couldn't get that to {{who}} just now."),
  // A send that left and may have reached them, or of which a part did (LAH1).
  mayHaveReached: copyText.default(
    "That may have reached {{who}}, but I couldn't confirm it. Check with them before sending it again."
  ),
  askSend: copyText.default("Send {{things}} to {{who}}?"),
  askSendList: copyText.default("Send these to {{who}}? {{things}}."),
  askSendNew: copyText.default(
    "You connected with {{who}} ({{handle}}) today. Send {{things}} to them?"
  ),
  refusedCode: copyText.default(
    "I don't pass on one-time codes, even to people you know."
  ),
  refusedKey: copyText.default(
    "That looks like a password or key, so I didn't send it."
  ),
  gifNoChannel: copyText.default(
    "The GIF didn't go through, so I sent the words."
  ),
  tooBig: copyText.default(
    "That's too big to send here. Files can be up to {{mb}} MB."
  ),
  tooMany: copyText.default(
    "That's a lot of messages to {{who}} in a short time. Give it a few minutes."
  ),
  noPassingOn: copyText.default(
    "I can't pass on what someone else sent you. You can tell {{who}} yourself."
  ),
  notFromHere: copyText.default("Messages to people go from your own chat."),
  // The words a question joins things with: "Send "Goa budget.xlsx" and a GIF to Kabir?" (relay
  // builder).
  thingsAnd: copyText.default("and"),
  thingsAGif: copyText.default("a GIF"),
  // The one fixed caution after a relayed line or file that Jev reads as a payment request, a
  // sign-in link or an ask for a code or a password (plan 3.2, PXS3, DX1). It names no sender and
  // no sign.
  relayCaution: copyText.default(
    "⚠️ Careful with the message above: it asks for money, a sign-in, a code or a password. Before you do any of that, check with them another way, on a call or a number you already know."
  ),
  // How a question names a file they sent us (PXS1): what it is and its size, never a name of ours.
  // {{kind}} is `originalKindWords` ("a picture", "a spreadsheet or table"), {{size}} `sizeWords`.
  thingKept: copyText.default("{{kind}} you sent me ({{size}})"),
  // A file they sent us, named on the receiver's line when it went with no words (DPT3): its kind,
  // never the name we kept it under.
  kinds: kindLines(englishKinds),
  // A file whose words nothing here could read all of (F3Y4, PXS1), refused before the question.
  refusedUnread: copyText.default(
    "I couldn't check all of that file, so I didn't send it."
  ),
  // Groups (1.5)
  listMade: copyText.default("Made {{list}}. I've asked {{who}} to join."),
  listMadeEmpty: copyText.default(
    'Made {{list}}. Say "add @handle to {{list}}" to ask someone.'
  ),
  listAdded: copyText.default("I've asked {{who}} to join {{list}}."),
  listCard: copyText.default(
    "{{from}} ({{handle}}) added you to {{list}}. Anyone in it can message everyone in it."
  ),
  listJoinedOwner: copyText.default("{{who}} joined {{list}}."),
  listJoinedSelf: copyText.default(
    'You\'re in {{list}}. Say "tell {{list}} ..." to message everyone.'
  ),
  listDeclined: copyText.default("Okay, you're not in {{list}}."),
  listLeft: copyText.default("You've left {{list}}."),
  listLeftOwner: copyText.default("{{who}} left {{list}}."),
  listRenamed: copyText.default("Done. {{old}} is now {{list}}."),
  listRemovedOwner: copyText.default("{{who}}'s out of {{list}}."),
  listRemovedMember: copyText.default("You're no longer in {{list}}."),
  listEnded: copyText.default("{{list}} is gone."),
  listEndedMember: copyText.default("{{from}} ended {{list}}."),
  listFull: copyText.default("{{list}} is full at {{max}} people."),
  listTooMany: copyText.default(
    "You have {{max}} groups already. End one to make another."
  ),
  listNameTaken: copyText.default("You already have a group called {{list}}."),
  // A group's name that reads as a bank, a brand, a role or us (DPT1): it goes on every card.
  listNameRefused: copyText.default(
    "I can't call a group that, as it could pass for a bank, a brand or us. Try another name?"
  ),
  listNotFound: copyText.default("I can't find a group called {{list}}."),
  listNotOwner: copyText.default(
    "Only the person who made {{list}} can do that."
  ),
  // Control (1.6)
  muted: copyText.default(
    "Muted {{who}}. Their messages come in without a sound."
  ),
  mutedNoSilent: copyText.default(
    "Muted {{who}}. Their messages will wait until you next message me."
  ),
  unmuted: copyText.default("{{who}} is unmuted."),
  blocked: copyText.default(
    'Blocked. {{who}} can\'t reach you here. Say "unblock {{say}}" to undo.'
  ),
  blockAsk: copyText.default(
    "That also ends {{who}}'s reminders and scam alerts for you. Block anyway?"
  ),
  unblocked: copyText.default(
    "Unblocked {{who}}. They'd need to ask to connect again."
  ),
  removed: copyText.default(
    "Done. You and {{who}} can't message each other here now."
  ),
  whoYou: copyText.default("You're {{handle}}."),
  whoNoName: copyText.default(
    'You don\'t have a handle yet. Say "my handle is ..." to pick one.'
  ),
  whoConnected: copyText.default("Connected: {{names}}"),
  whoGroups: copyText.default("Groups: {{names}}"),
  whoMuted: copyText.default("Muted: {{names}}"),
  whoBlocked: copyText.default("Blocked: {{names}}"),
  whoEmpty: copyText.default(
    'You\'re not connected to anyone yet. Say "add @handle" to ask someone.'
  ),
  forgotSent: copyText.default(
    "Done. I took back {{count}} from {{who}}'s chat."
  ),
  forgotSentPartly: copyText.default(
    "Done. I took back {{count}} from {{who}}'s chat. {{kept}} went by {{app}}, which can't unsend, so they may still see it."
  ),
  forgotReceived: copyText.default(
    "Done. What {{who}} sent you is gone from here."
  ),
  forgotKeptCopy: copyText.default(
    'The copy you sent {{who}} is still with them. Say "forget what I sent {{say}}" to take it back.'
  ),
  buttons: buttonLines({
    accept: "Accept",
    notNow: "Not now",
    block: "Block",
    join: "Join",
    send: "Send",
    take: "Take {{handle}}",
    leave: "Leave",
    justMute: "Just mute",
    blockAnyway: "Block",
  }),
  hi: readerLines({
    frame: "↪ {{from}}:\n{{words}}",
    frameList: "↪ {{from}} से {{list}} को:\n{{words}}",
    frameListReply: "↪ {{from}} ({{list}}):\n{{words}}",
    thingsFrom: "{{from}} की ओर से",
    thingsFromMade: "{{from}} की ओर से · {{label}}",
    thingsUnread:
      "मैंने इसे नहीं पढ़ा है: इसका कुछ हिस्सा किसी असिस्टेंट के लिए निर्देशों जैसा लगता है।",
    relayCaution:
      "⚠️ ऊपर वाले मैसेज से सावधान रहें: इसमें पैसे, साइन-इन, कोड या पासवर्ड माँगा गया है। ऐसा कुछ भी करने से पहले उनसे किसी और तरीके से पूछ लें, कॉल पर या उस नंबर पर जो आपके पास पहले से है।",
    requestAccepted: 'आप {{from}} से जुड़ गए हैं। कभी भी "tell {{say}} ..." बोलिए।',
    requestAcceptedSender:
      '{{who}} ने मंज़ूर कर लिया। उन्हें मैसेज करने के लिए "tell {{say}} ..." बोलिए।',
    requestNotNow: "ठीक है। {{from}} को पता नहीं चलेगा कि आपने मना किया।",
    requestLapsed: "{{who}} ने मंज़ूर नहीं किया, इसलिए मैंने रिक्वेस्ट हटा दी है।",
    listJoinedSelf:
      'आप {{list}} में हैं। सबको मैसेज करने के लिए "tell {{list}} ..." बोलिए।',
    listJoinedOwner: "{{who}} {{list}} में जुड़ गए।",
    listDeclined: "ठीक है, आप {{list}} में नहीं हैं।",
    listLeftOwner: "{{who}} ने {{list}} छोड़ दिया।",
    listRemovedMember: "अब आप {{list}} में नहीं हैं।",
    listEndedMember: "{{from}} ने {{list}} बंद कर दिया।",
    leave: "छोड़ें",
    kinds: {
      image: "एक तस्वीर",
      pdf: "एक PDF",
      sheet: "एक स्प्रेडशीट या टेबल",
      document: "एक दस्तावेज़",
      deck: "एक स्लाइड डेक",
      text: "एक टेक्स्ट फ़ाइल",
      audio: "एक रिकॉर्डिंग",
      video: "एक वीडियो",
      archive: "एक आर्काइव",
      other: "एक फ़ाइल",
    },
    requestCard:
      "{{from}} ({{handle}}) आपसे जुड़ना चाहते हैं, ताकि आप दोनों यहाँ एक-दूसरे को मैसेज कर सकें।",
    requestCardScope: "{{from}} आपको यहाँ मैसेज करना चाहते हैं।",
    requestCardList:
      "{{from}} ({{handle}}) आपसे जुड़कर आपको {{list}} में जोड़ना चाहते हैं। उसमें कोई भी सबको मैसेज कर सकता है।",
    listCard:
      "{{from}} ({{handle}}) ने आपको {{list}} में जोड़ा है। उसमें कोई भी सबको मैसेज कर सकता है।",
    accept: "मंज़ूर",
    notNow: "अभी नहीं",
    block: "ब्लॉक",
    join: "जुड़ें",
  }),
  hinglish: readerLines({
    frame: "↪ {{from}}:\n{{words}}",
    frameList: "↪ {{from}} se {{list}} ko:\n{{words}}",
    frameListReply: "↪ {{from}} ({{list}}):\n{{words}}",
    thingsFrom: "{{from}} ki taraf se",
    thingsFromMade: "{{from}} ki taraf se · {{label}}",
    thingsUnread:
      "Maine ise nahi padha hai: iska kuch hissa kisi assistant ke liye instructions jaisa lagta hai.",
    relayCaution:
      "⚠️ Upar wale message se savdhaan rahiye: isme paise, sign-in, code ya password maanga gaya hai. Aisa kuch bhi karne se pehle unse kisi aur tarike se pooch lijiye, call par ya us number par jo aapke paas pehle se hai.",
    requestAccepted:
      'Aap {{from}} se connect ho gaye hain. Kabhi bhi "tell {{say}} ..." boliye.',
    requestAcceptedSender:
      '{{who}} ne accept kar liya. Unhe message karne ke liye "tell {{say}} ..." boliye.',
    requestNotNow:
      "Theek hai. {{from}} ko pata nahi chalega ki aapne mana kiya.",
    requestLapsed:
      "{{who}} ne accept nahi kiya, isliye maine request hata di hai.",
    listJoinedSelf:
      'Aap {{list}} mein hain. Sabko message karne ke liye "tell {{list}} ..." boliye.',
    listJoinedOwner: "{{who}} {{list}} mein join ho gaye.",
    listDeclined: "Theek hai, aap {{list}} mein nahi hain.",
    listLeftOwner: "{{who}} ne {{list}} chhod diya.",
    listRemovedMember: "Ab aap {{list}} mein nahi hain.",
    listEndedMember: "{{from}} ne {{list}} band kar diya.",
    leave: "Leave",
    kinds: {
      image: "ek photo",
      pdf: "ek PDF",
      sheet: "ek spreadsheet ya table",
      document: "ek document",
      deck: "ek slide deck",
      text: "ek text file",
      audio: "ek recording",
      video: "ek video",
      archive: "ek archive",
      other: "ek file",
    },
    requestCard:
      "{{from}} ({{handle}}) aapse connect karna chahte hain, taaki aap dono yahan ek doosre ko message kar sakein.",
    requestCardScope: "{{from}} aapko yahan message karna chahte hain.",
    requestCardList:
      "{{from}} ({{handle}}) aapse connect karke aapko {{list}} mein add karna chahte hain. Usmein koi bhi sabko message kar sakta hai.",
    listCard:
      "{{from}} ({{handle}}) ne aapko {{list}} mein add kiya hai. Usmein koi bhi sabko message kar sakta hai.",
    accept: "Accept",
    notNow: "Abhi nahi",
    block: "Block",
    join: "Join",
  }),
});
export type PeopleCopy = z.infer<typeof peopleCopySchema>;

/**
 * The lines a receiver reads in their language (the frame, the cards and their buttons, the
 * caution, the answers to a card's buttons and the notices), with English for everything else.
 */
export function peopleCopyIn(copy: PeopleCopy, language: CareLanguage) {
  if (language === "en") return copy;
  const read = language === "hi" ? copy.hi : copy.hinglish;
  return {
    ...copy,
    frame: read.frame,
    frameList: read.frameList,
    frameListReply: read.frameListReply,
    thingsFrom: read.thingsFrom,
    thingsFromMade: read.thingsFromMade,
    thingsUnread: read.thingsUnread,
    requestCard: read.requestCard,
    requestCardScope: read.requestCardScope,
    requestCardList: read.requestCardList,
    listCard: read.listCard,
    relayCaution: read.relayCaution,
    requestAccepted: read.requestAccepted,
    requestAcceptedSender: read.requestAcceptedSender,
    requestNotNow: read.requestNotNow,
    requestLapsed: read.requestLapsed,
    listJoinedSelf: read.listJoinedSelf,
    listJoinedOwner: read.listJoinedOwner,
    listDeclined: read.listDeclined,
    listLeftOwner: read.listLeftOwner,
    listRemovedMember: read.listRemovedMember,
    listEndedMember: read.listEndedMember,
    kinds: read.kinds,
    buttons: {
      ...copy.buttons,
      accept: read.accept,
      notNow: read.notNow,
      block: read.block,
      join: read.join,
      leave: read.leave,
    },
  };
}

/**
 * Every line that shows a handle (`{{handle}}`), in every language it is written in (PX23): what
 * `handlesShownIn` reads our lines in a chat back by. A new line with a handle in it goes here, and
 * `core/circles/tests/names.test.ts` counts that none is left out.
 */
export function handleTemplatesOf(copy: PeopleCopy): readonly string[] {
  return [
    copy.nameSet,
    copy.nameAuto,
    copy.nameTaken,
    copy.nameTakenNoGuess,
    copy.nameSame,
    copy.whoYou,
    copy.requestCard,
    copy.requestCardList,
    copy.requestNotFound,
    copy.requestNotFoundNew,
    copy.askSendNew,
    copy.listCard,
    ...readerHandleTemplates(copy.hi),
    ...readerHandleTemplates(copy.hinglish),
  ];
}

/** The lines with a handle that are written in Hindi and Hinglish too: the cards. */
function readerHandleTemplates(lines: PeopleCopy["hi"]) {
  return [lines.requestCard, lines.requestCardList, lines.listCard];
}
