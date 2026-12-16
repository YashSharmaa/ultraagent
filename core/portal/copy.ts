/**
 * What the sign-up page says (design 6.6, with the critic's fixes), in the product's voice:
 * sentence case, warm, short. `{{name}}` is the product's name. Every word is config in
 * `copy.portal`, and changes with a reviewed deploy (G1 to G4), and a consent line names the very button it sits above, so the
 * two cannot drift apart (critic L1). Edited in `copy.portal` in the config.
 */
import { z } from "zod";

const copyText = z.string().min(1);

/** The line above a button has to name it, whoever edits it. */
const namesTheButton = copyText.refine((text) => text.includes("{{button}}"), {
  message: "A consent line names the button it sits above: use {{button}}.",
});

export const portalCopySchema = z.strictObject({
  /**
   * The page's one line. True beside "You'll need Telegram" (OB-9): there is no app of ours to
   * install, though a person without Telegram installs Telegram itself.
   */
  heading: copyText.default(
    "Your AI agent in a chat app. No app of ours to install."
  ),
  numberLabel: copyText.default("Mobile number"),
  nameLabel: copyText.default("What should I call you?"),
  nameHint: copyText.default("Your first name is fine."),
  /** Only beside the waitlist's box, and optional: the page asks the number alone (SMS1, superseding OBW1). */
  emailLabel: copyText.default("Email"),
  emailHint: copyText.default(
    "Only so we can write to you when your place is ready."
  ),
  /** The one button before any way into a chat: it shows nothing until a valid number is given (SMS1). */
  continue: copyText.default("Continue"),
  /** What is still missing, said when Continue is tapped without it (OBW1). */
  missingNumber: copyText.default("Add your mobile number, with its country."),
  missingName: copyText.default("Add the name I should call you."),
  missingEmail: copyText.default("Add your email address."),
  /**
   * The box above Continue where the number's market is not open to them: what joining the list
   * agrees to, kept as a digest with the entry, as the waitlist page keeps its own (OBW2).
   */
  waitlistConsent: copyText.default(
    "This is my number, I'm 18 or older, and {{name}} may email me once when my place is ready."
  ),
  needsConsent: copyText.default("Tick the box to join the waitlist."),
  /**
   * The waitlist's email, beside its box: optional since SMS1, for news of their place only, and
   * the only way the acceptance email reaches them, so the label says what it is for (OB-5).
   */
  emailOptionalLabel: copyText.default(
    "Email, to hear when you're in (optional)"
  ),
  /**
   * Under the number where a code by text proves it (SMS1): the submit is the yes to receive it, so
   * the page says a text will be sent before it is.
   */
  codeNotice: copyText.default(
    "We'll text a six-digit code to this number to check it's yours. Standard message rates may apply."
  ),
  codeLabel: copyText.default("Six-digit code"),
  /** `{{number}}` is the number as they typed it, `{{minutes}}` how long the code works. */
  codeSent: copyText.default(
    "We texted a code to {{number}}. It works for {{minutes}} minutes."
  ),
  wrongCode: copyText.default(
    "That code isn't right. Tries left before you need a new one: {{left}}."
  ),
  codeGone: copyText.default(
    "That code has run out or been used up. Send a new one."
  ),
  codeShort: copyText.default("Type the six digits from the text."),
  resendCode: copyText.default("Send a new code"),
  changeNumber: copyText.default("Use a different number"),
  /**
   * On the code step once a new code went (SMS12): a text that never arrives still has a way in,
   * the chat's own proof of the number, as with no code sender (SMS4). Where no new code can go,
   * the page goes on by that proof at once (SMS14).
   */
  skipCode: copyText.default("No text? Continue without a code"),
  /**
   * `{{seconds}}`: until this page may ask for another code, after the one it just asked for. Past
   * any limit the page goes on by the chat's own proof instead, saying nothing of the number (SMS14).
   */
  codeWait: copyText.default(
    "A code was sent to this number recently. You can ask for another in {{seconds}} seconds."
  ),
  /** Said once the form has put them on the list (OBW2): true, warm and prepared. */
  joinedList: copyText.default(
    "You're on the waitlist, {{person}}. Access is opening gradually, and we'll email you when your place is ready."
  ),
  /**
   * The same with no name, which the page no longer asks (SMS1): with an email they gave, and with
   * none, when it promises no email.
   */
  joinedListEmail: copyText.default(
    "You're on the waitlist. Access is opening gradually, and we'll email you when your place is ready."
  ),
  /**
   * With no email (OB-5): what happens next, which is true because the page reads a place by the
   * number typed (`withGrant` in `agent/channels/portal.ts`), so that number opens the chat.
   */
  joinedListPlain: copyText.default(
    "You're on the waitlist. Access is opening gradually. Come back here with your number: once your place is ready, it opens the chat."
  ),
  openImessage: copyText.default("Text {{name}} in iMessage"),
  openTelegram: copyText.default("Open Telegram"),
  openMessagesMac: copyText.default("Open Messages on this Mac"),
  openTelegramDesktop: copyText.default("Open Telegram Desktop"),
  useTelegram: copyText.default("Use Telegram instead"),
  nameFromTelegram: copyText.default("Telegram will show your name."),
  qrHeading: copyText.default("Scan with your phone's camera"),
  qrIphone: copyText.default("iPhone"),
  qrAndroid: copyText.default("Android"),
  qrTextLine: copyText.default("or text {{line}} with {{ref}} in it"),
  /** The pre-filled first message: a tag that links it to the page, never a code (critic A5). */
  firstMessage: copyText.default("Hi {{name}}! (ref {{ref}})"),
  waitlistMessage: copyText.default(
    "Hi {{name}}! Tell me when it opens. (ref {{ref}})"
  ),
  refNote: copyText.default(
    "The ref is a short tag that links your message to this page. It isn't a code, and nobody will ever ask you for one."
  ),
  /**
   * Above the button, at body size, naming it (critic L1). India's attests the age (SU8). The tap
   * starts a chat, and the line points to the Terms, which say how it works: no code records an
   * agreement, so nobody is told they agree to them (copy-public-5; the founders' answer F8, C3F8;
   * ruling R10). `{{name}}` is filled wherever the line is shown or digested.
   */
  consentAttest: namesTheButton.default(
    "By tapping {{button}}, you start a chat with {{name}} and confirm you're 18 or older. Our {{terms}} say how it works."
  ),
  consentPlain: namesTheButton.default(
    "By tapping {{button}}, you start a chat with {{name}}. Our {{terms}} say how it works."
  ),
  processing: copyText.default(
    "To answer you, I send what you write to the AI services I run on."
  ),
  /** Said only where the market requires no training and every route declares none (critic L9). */
  noTraining: copyText.default("They don't train on it."),
  termsLabel: copyText.default("Terms"),
  /** The privacy policy's link, as that page is titled. */
  noticeLabel: copyText.default("Privacy policy"),
  /**
   * Where the Terms and the privacy policy are, on the ways in with no consent line: Telegram's and
   * a computer's (ruling R10: sign-up links both). It points to them and agrees to nothing.
   */
  policiesLine: copyText
    .refine(
      (text) => text.includes("{{terms}}") && text.includes("{{privacy}}"),
      { message: "The line links both pages: use {{terms}} and {{privacy}}." }
    )
    .default(
      "Our {{terms}} say how it works, and our {{privacy}} says what it keeps."
    ),
  stopAnyTime: copyText.default("Say stop any time."),
  /**
   * Whose it is, at the page's foot. Not "personal" since the site's words became work first (the
   * UI round's SITE-1, ruling R9): one person's, by one number, with its own memory.
   */
  personal: copyText.default(
    "Your {{name}} is tied to your number and remembers what you tell it."
  ),
  examplesHeading: copyText.default("Things people ask"),
  examples: z
    .array(copyText)
    .min(1)
    .max(3)
    .readonly()
    // Work first, as the site's words are (ruling R9; the fix stage, UIV10): the landing page's own
    // moments, each a tool that runs (inbox-triage, calendar-find-times, schedules-create).
    .default([
      "Anything urgent in my inbox?",
      "Find an hour for the board deck this week.",
      "Remind me to chase the invoice on Friday.",
    ]),
  waiting: copyText.default("Waiting for your message…"),
  verified: copyText.default(
    "You're in, {{person}}. Your chat is open in {{app}}."
  ),
  verifiedPlain: copyText.default("You're in. Your chat is open in {{app}}."),
  /**
   * Said only once the chat has held the place (`outcome: "waitlisted"`, written only when
   * `holdAPlace` kept it): the one join a notice can reach (rulings R1 and R6 of the UI round).
   */
  waitlisted: copyText.default(
    "You're on the list. Access is opening gradually, and {{name}} will message you in that chat when it's your turn."
  ),
  declined: copyText.default("{{name}} has answered you in the chat."),
  greenBubble: copyText.default(
    "Sent as a green bubble? Turn on iMessage, or use Telegram."
  ),
  gotTelegram: copyText.default("Got Telegram now? Open it again."),
  needTelegram: copyText.default(
    "You'll need Telegram. It's free and takes about 2 minutes to set up."
  ),
  expired: copyText.default("That took a while. Tap to start again."),
  invalid: copyText.default(
    "That doesn't look like a mobile number. Check the country."
  ),
  /**
   * A person who uses it, so a name like a bank's reads as what it is (critic A7). Not "your
   * friend": config never says that word (LB11), and the line says only what we know.
   */
  invited: copyText.default("{{inviter}} uses {{name}} and invited you."),
  invitedPlain: copyText.default("You've been invited to {{name}}."),
  /**
   * The not-yet states' own lines (rulings R1 and R6 of the UI round): prepared and true, and no
   * promise of a message, since they show whether or not this visit can offer the chat hold.
   */
  inviteOnly: copyText.default(
    "Access to {{name}} is opening gradually, and in {{country}} it's by invite for now. Got an invite link? Open it on your phone."
  ),
  full: copyText.default(
    "Access to {{name}} is opening gradually, and every beta place is taken for now."
  ),
  waitlist: copyText.default(
    "Access to {{name}} is opening gradually, one place at a time, and {{country}} isn't open yet."
  ),
  held: copyText.default("{{name}} isn't available where you are."),
  denied: copyText.default("Sorry, this service isn't available here."),
  inviteUsed: copyText.default(
    "This invite has already been used. Ask for another, or join the waitlist below."
  ),
  inviteExpired: copyText.default(
    "This invite has run out. Ask for a new one, or join the waitlist below."
  ),
  inviteRevoked: copyText.default("This invite isn't valid any more."),
  inviteWrongMarket: copyText.default(
    "This invite is for {{inviteCountry}}, and your number is from {{country}}."
  ),
  noSmartphone: copyText.default(
    "{{name}} works in iMessage or Telegram for now."
  ),
  /** The same line where the visit has no iMessage line to offer, so it names only what is there (FCS27). */
  noSmartphoneTelegram: copyText.default("{{name}} works in Telegram for now."),
  inAppBrowser: copyText.default("Open this page in your browser to continue."),
  macWarning: copyText.default(
    "Your Mac may send from your email address, and I can't check that. Use your phone if you can."
  ),
  busy: copyText.default(
    "Something went wrong on our side. Try again in a minute."
  ),
  unavailable: copyText.default(
    "Signing up here needs JavaScript, which is off in this browser. Turn it on and reload, or use a link to a chat app if you were sent one."
  ),
  trustLink: copyText.default("How {{name}} handles what you send"),
  /** The footer's link to our own status page, `/status` (cold audit 256). */
  statusLink: copyText.default("Service status"),
  teamPass: copyText.default(
    "Team pass: this page shows markets that are only open to the team."
  ),
});

export type PortalCopy = z.infer<typeof portalCopySchema>;
