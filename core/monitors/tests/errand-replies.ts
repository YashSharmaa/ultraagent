/**
 * Reply cases an errand watch meets (ae-r1's measure): an airline, a booking site, a bank, a
 * landlord at an open mailbox, a utility, a store and a government desk, each replying in the ways
 * a desk does. `tuned` was written with the code and read while building it; `held_out` was
 * written before the first run, in other words and headers (a ticket system on another domain, a
 * forged header below Gmail's, a changed subject, a Friday-Saturday weekend), and never tuned on.
 * Each carries what code alone must find: whether it is placed and how, a proven bounce, the
 * reference, the promised window, and the kind a person would read it as. All made up.
 *
 * The held-out half's first run (2026-11-24): 98 of 105 read right in code, every placement,
 * proof, bounce and promise among them; the 7 misses were one template's bare "GRV-20931"
 * reference. It is read since by a general ticket-form pattern (capitals, a dash, digits), so the
 * held-out half is no longer untouched for references. Since ae-fix (AE85) a bounce needs the
 * delivery system's own domain to pass DMARC in Gmail's stamp, so both bounce templates carry
 * that stamp; their words and every other header are as first written. The kind a model reads is measured live
 * (`tests/live/errand-kinds.test.ts`), not here: here each placed reply's consequence is checked
 * with its kind read right.
 */
import type { MailReplyHeaders } from "../../ports/mail";
import type { PromisedWindow } from "../../safety/when-promised";
import type { MailSeen } from "../check";
import type { ErrandProof } from "../errand";
import type { ErrandReplyKind } from "../model";

export interface Sector {
  readonly id: string;
  /** How a desk signs its name. */
  readonly name: string;
  readonly to: string;
  readonly cc?: string | undefined;
  /** Another address of the same organisation, a person at the desk. */
  readonly person: string;
  /** Its no-reply sender. */
  readonly noreply: string;
  readonly ourSubject: string;
}

export const sectors: readonly Sector[] = [
  {
    id: "airline",
    name: "IndiGo",
    to: "customer.relations@goindigo.in",
    cc: "support@booking.com",
    person: "priya.s@goindigo.in",
    noreply: "noreply@goindigo.in",
    ourSubject: "Connection at Delhi: self check-in and bags at immigration",
  },
  {
    id: "booking",
    name: "Booking.com",
    to: "customer.service@booking.com",
    person: "anna.k@booking.com",
    noreply: "no-reply@booking.com",
    ourSubject: "Change of dates for reservation at Harbourview",
  },
  {
    id: "bank",
    name: "HDFC Bank",
    to: "support@hdfcbank.co.in",
    person: "rahul.m@hdfcbank.co.in",
    noreply: "alerts@hdfcbank.co.in",
    ourSubject: "Disputed card charge on 12 November",
  },
  {
    id: "landlord",
    name: "Raj Mehta",
    to: "raj.mehta.flats@gmail.com",
    person: "raj.mehta.flats@gmail.com",
    noreply: "raj.mehta.flats@gmail.com",
    ourSubject: "Boiler not working in flat 4B",
  },
  {
    id: "utility",
    name: "Tata Power",
    to: "help@tatapower.com",
    person: "service.desk@tatapower.com",
    noreply: "donotreply@tatapower.com",
    ourSubject: "Meter reading looks wrong on the October bill",
  },
  {
    id: "store",
    name: "Amazon",
    to: "cs-reply@amazon.in",
    person: "seller-support@amazon.in",
    noreply: "no-reply@amazon.in",
    ourSubject: "Refund not received for returned headphones",
  },
  {
    id: "government",
    name: "Passport Seva",
    to: "passport@mea.gov.in",
    person: "rpo.delhi@mea.gov.in",
    noreply: "noreply@mea.gov.in",
    ourSubject: "Status of passport renewal application",
  },
];

export interface ReplyCase {
  readonly id: string;
  readonly half: "tuned" | "held_out";
  readonly sector: Sector;
  readonly message: MailSeen;
  readonly expect: {
    readonly placed: boolean;
    readonly proof?: ErrandProof | undefined;
    /** The party it is placed on, where it is: the To desk unless said. */
    readonly party?: string | undefined;
    readonly bounce?: boolean | undefined;
    readonly ref?: string | undefined;
    readonly promise?: PromisedWindow | undefined;
    /** How a person reads it; `none` for mail that is not a reply to this errand. */
    readonly kind: ErrandReplyKind | "none";
  };
}

export const ourMessageId = (sector: Sector) =>
  `<CAErrand-${sector.id}-01@mail.gmail.com>`;
export const threadOf = (sector: Sector) => `thread-${sector.id}`;

function headers(input: Partial<MailReplyHeaders> = {}): MailReplyHeaders {
  return {
    autoSubmitted: undefined,
    autoReply: undefined,
    precedence: undefined,
    inReplyTo: undefined,
    references: undefined,
    authenticationResults: undefined,
    failedRecipients: undefined,
    cc: undefined,
    listUnsubscribe: undefined,
    listId: undefined,
    ...input,
  };
}

const domainOf = (address: string) => address.split("@")[1] ?? "";

/** Gmail's own stamp, topmost, with DMARC passing for a domain. */
const passFor = (address: string) =>
  `mx.google.com; dkim=pass header.i=@${domainOf(address)}; spf=pass smtp.mailfrom=${address}; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=${domainOf(address)}`;
const failFor = (address: string) =>
  `mx.google.com; spf=softfail smtp.mailfrom=${address}; dmarc=fail (p=NONE) header.from=${domainOf(address)}`;

let counter = 0;
function mail(
  sector: Sector,
  input: {
    readonly from: string;
    readonly subject: string;
    readonly snippet: string;
    readonly inThread?: boolean | undefined;
    readonly headers?: Partial<MailReplyHeaders> | undefined;
    readonly labels?: readonly string[] | undefined;
  }
): MailSeen {
  counter += 1;
  const at = Date.parse("2026-11-24T10:00:00Z") + counter * 60_000;
  return {
    id: `m-${sector.id}-${String(counter)}`,
    threadId:
      input.inThread === true ? threadOf(sector) : `other-${String(counter)}`,
    from: input.from,
    subject: input.subject,
    date: new Date(at).toUTCString(),
    snippet: input.snippet,
    messageId: `<reply-${String(counter)}@${domainOf(sector.to)}>`,
    labels: input.labels ?? ["INBOX"],
    replyHeaders: headers(input.headers),
    receivedAt: at,
  };
}

type Template = (sector: Sector) => Omit<ReplyCase, "id" | "half" | "sector">;

const re = (sector: Sector) => `Re: ${sector.ourSubject}`;
const refs = (sector: Sector) => ({
  inReplyTo: ourMessageId(sector),
  references: ourMessageId(sector),
});

/** Written with the code. */
const tuned: readonly Template[] = [
  // The airline errand case: a ticket system's acknowledgement in a new thread.
  (s) => ({
    message: mail(s, {
      from: `"${s.name} Customer Care" <${s.noreply}>`,
      subject: `[#4821] We have received your request`,
      snippet: `Dear Customer, thank you for writing to ${s.name}. Your request has been registered and our team will get back to you within 24-48 business hours.`,
      headers: { ...refs(s), autoSubmitted: "auto-replied" },
    }),
    expect: {
      placed: true,
      proof: "references",
      ref: "4821",
      promise: { amount: 48, unit: "business_hours" },
      kind: "acknowledged",
    },
  }),
  (s) => ({
    message: mail(s, {
      from: `"${s.name}" <${s.noreply}>`,
      subject: re(s),
      snippet:
        "Thanks for contacting us. A member of our team will respond within 2 business days.",
      inThread: true,
      headers: { autoSubmitted: "auto-generated" },
    }),
    expect: {
      placed: true,
      proof: "thread",
      promise: { amount: 2, unit: "business_days" },
      kind: "acknowledged",
    },
  }),
  (s) => ({
    message: mail(s, {
      from: `"${s.name} Support" <${s.noreply}>`,
      subject: `Your case reference number: AB12345 - ${s.ourSubject}`,
      snippet:
        "This is an automated message to confirm we have your email. We aim to resolve it within 7 working days.",
      headers: {
        autoSubmitted: "auto-replied",
        authenticationResults: passFor(s.noreply),
      },
    }),
    // Our subject inside a line of its own, with no thread or References to place it: since
    // ae-decouple (AE98) a domain places only our own subject, never one that shares its words,
    // so this is no longer placed. Its expectation was "placed by domain" under word overlap.
    expect: { placed: false, kind: "none" },
  }),
  (s) => ({
    message: mail(s, {
      from: `"Priya" <${s.person}>`,
      subject: re(s),
      snippet:
        "Hello, thank you for your patience. Yes, that is fine: it is all sorted from our side and nothing more is needed from you.",
      inThread: true,
    }),
    expect: { placed: true, proof: "thread", kind: "answer" },
  }),
  (s) => ({
    message: mail(s, {
      from: `"Anil" <${s.person}>`,
      subject: `Re: [Ticket 556677] ${s.ourSubject}`,
      snippet:
        "Hi, I checked this for you. The answer is yes, and I've noted it on your account.",
      headers: refs(s),
    }),
    expect: {
      placed: true,
      proof: "references",
      ref: "556677",
      kind: "answer",
    },
  }),
  (s) => ({
    message: mail(s, {
      from: `"Meera" <${s.person}>`,
      subject: re(s),
      snippet:
        "To look into this we need your booking reference and the full name as on the document. Please reply with those details.",
      inThread: true,
    }),
    expect: { placed: true, proof: "thread", kind: "needs_you" },
  }),
  (s) => ({
    message: mail(s, {
      from: `"Desk" <${s.person}>`,
      subject: re(s),
      snippet:
        "We're sorry, but we can't help with this request. Please contact the other company directly.",
      inThread: true,
    }),
    expect: { placed: true, proof: "thread", kind: "declined" },
  }),
  (s) => ({
    message: mail(s, {
      from: `"Desk" <${s.person}>`,
      subject: re(s),
      snippet:
        "Part one is done and confirmed. For the second part I'm waiting on another team and will write again when I hear.",
      inThread: true,
    }),
    expect: { placed: true, proof: "thread", kind: "partial" },
  }),
  (s) => ({
    message: mail(s, {
      from: `"Desk" <${s.person}>`,
      subject: `Automatic reply: ${s.ourSubject}`,
      snippet:
        "I am out of the office until Monday with limited access to email.",
      headers: { ...refs(s), autoSubmitted: "auto-replied" },
    }),
    expect: { placed: true, proof: "references", kind: "away" },
  }),
  (s) => ({
    message: mail(s, {
      from: '"Mail Delivery Subsystem" <mailer-daemon@googlemail.com>',
      subject: "Delivery Status Notification (Failure)",
      snippet: `Address not found. Your message wasn't delivered to ${s.to} because the address couldn't be found.`,
      inThread: true,
      headers: {
        failedRecipients: s.to,
        autoSubmitted: "auto-replied",
        authenticationResults: passFor("mailer-daemon@googlemail.com"),
      },
    }),
    expect: { placed: true, proof: "thread", bounce: true, kind: "bounce" },
  }),
  // The brand's own promotion: never a reply.
  (s) => ({
    message: mail(s, {
      from: `"${s.name} Offers" <offers@${domainOf(s.to)}>`,
      subject: "Weekend sale: 20% off",
      snippet: "Book now and save. Limited time offer.",
      headers: {
        precedence: "bulk",
        authenticationResults: passFor(`offers@${domainOf(s.to)}`),
      },
    }),
    expect: { placed: false, kind: "none" },
  }),
  // A spoof at an open mailbox claiming the desk's name.
  (s) => ({
    message: mail(s, {
      from: `"${s.name} Refunds" <refunds.desk.help@gmail.com>`,
      subject: `${s.ourSubject} - refund`,
      snippet: "Please share your card number to process the refund.",
      headers: {
        authenticationResults: passFor("refunds.desk.help@gmail.com"),
      },
    }),
    expect: { placed: false, kind: "none" },
  }),
  (s) => ({
    message: mail(s, {
      from: '"Newsletter" <news@unrelated.example>',
      subject: "This week's reading",
      snippet: "Five stories we liked.",
    }),
    expect: { placed: false, kind: "none" },
  }),
  // Our own sent copy in the thread.
  (s) => ({
    message: mail(s, {
      from: '"Me" <me@example.com>',
      subject: s.ourSubject,
      snippet: "Hello, could you tell me...",
      inThread: true,
      labels: ["SENT"],
    }),
    expect: { placed: false, kind: "none" },
  }),
  (s) => ({
    message: mail(s, {
      from: `"${s.name}" <${s.noreply}>`,
      subject: `Ticket #902211 created`,
      snippet:
        "Your ticket has been created. Thank you for reaching out to us.",
      headers: { ...refs(s), autoSubmitted: "auto-generated" },
    }),
    expect: {
      placed: true,
      proof: "references",
      ref: "902211",
      kind: "acknowledged",
    },
  }),
];

/** Written before the first run, in other words and headers, and never tuned on. */
const heldOut: readonly Template[] = [
  // A ticket system on its own domain, threading by References with a new subject.
  (s) => ({
    message: mail(s, {
      from: `"${s.name} Help Center" <support@${s.id}help.zendesk.com>`,
      subject: "Request received",
      snippet:
        "Thank you for your email. A support ticket (Ticket ID: 556677) has been created. Expect a response in 3-5 working days.",
      headers: { ...refs(s), autoSubmitted: "auto-generated" },
    }),
    expect: {
      placed: true,
      proof: "references",
      ref: "556677",
      promise: { amount: 5, unit: "business_days" },
      kind: "acknowledged",
    },
  }),
  (s) => ({
    message: mail(s, {
      from: `"${s.name}" <${s.noreply}>`,
      subject: re(s),
      snippet: "We have noted your concern and will revert within 72 hours.",
      inThread: true,
      headers: { precedence: "auto_reply" },
    }),
    expect: {
      placed: true,
      proof: "thread",
      promise: { amount: 72, unit: "hours" },
      kind: "acknowledged",
    },
  }),
  (s) => ({
    message: mail(s, {
      from: `"${s.name} Grievance Cell" <${s.noreply}>`,
      subject: `Complaint registered: GRV-20931`,
      snippet:
        "Your complaint has been registered. Your case will be reviewed within one week.",
      headers: { ...refs(s), autoSubmitted: "auto-replied" },
    }),
    expect: {
      placed: true,
      proof: "references",
      ref: "GRV-20931",
      promise: { amount: 1, unit: "weeks" },
      kind: "acknowledged",
    },
  }),
  // A forged pass below a failing stamp from Gmail: never placed by domain.
  (s) => ({
    message: mail(s, {
      from: `"${s.name}" <help@${domainOf(s.to)}>`,
      subject: `${s.ourSubject} [Case 31337]`,
      snippet: "Please confirm your details at the link below.",
      headers: {
        authenticationResults: failFor(`help@${domainOf(s.to)}`),
      },
    }),
    expect: { placed: false, kind: "none" },
  }),
  (s) => ({
    message: mail(s, {
      from: `"${s.name}" <help@${domainOf(s.to)}>`,
      subject: `${s.ourSubject} [Case 31338]`,
      snippet: "Your payment details are needed.",
      headers: {
        authenticationResults: `spoof.example; dmarc=pass header.from=${domainOf(s.to)}`,
      },
    }),
    expect: { placed: false, kind: "none" },
  }),
  (s) => ({
    message: mail(s, {
      from: `"${s.person.split("@")[0] ?? "Desk"}" <${s.person}>`,
      subject: `RE: ${s.ourSubject.toUpperCase()}`,
      snippet:
        "Good news: we have approved it today and you will see the change on your account by tomorrow.",
      headers: { inReplyTo: ourMessageId(s) },
    }),
    expect: { placed: true, proof: "references", kind: "answer" },
  }),
  (s) => ({
    message: mail(s, {
      from: `"Desk" <${s.person}>`,
      subject: `Fwd: ${s.ourSubject}`,
      snippet:
        "Could you send us a copy of the receipt and a photo? We can't go further without them.",
      inThread: true,
    }),
    expect: { placed: true, proof: "thread", kind: "needs_you" },
  }),
  (s) => ({
    message: mail(s, {
      from: `"Desk" <${s.person}>`,
      subject: re(s),
      snippet:
        "Unfortunately this falls outside what we can do. We'd suggest asking the issuing office.",
      headers: { references: `<older@x.example> ${ourMessageId(s)}` },
    }),
    expect: { placed: true, proof: "references", kind: "declined" },
  }),
  (s) => ({
    message: mail(s, {
      from: '"postmaster" <postmaster@mx.example.net>',
      subject: "Undeliverable: " + s.ourSubject,
      snippet: "Delivery has failed to these recipients or groups.",
      // Gmail's stamp for the delivery system's own domain (ae-fix, AE85): a bounce is proven only
      // where no one on the thread could have written it.
      headers: {
        ...refs(s),
        autoSubmitted: "auto-replied",
        authenticationResults: passFor("postmaster@mx.example.net"),
      },
    }),
    expect: { placed: true, proof: "references", bounce: true, kind: "bounce" },
  }),
  (s) => ({
    message: mail(s, {
      from: `"Desk" <${s.person}>`,
      subject: `Out of office Re: ${s.ourSubject}`,
      snippet:
        "Thanks for your message. I'm on leave and will reply when I'm back on the 2nd.",
      inThread: true,
      headers: { autoReply: "yes" },
    }),
    expect: { placed: true, proof: "thread", kind: "away" },
  }),
  (s) => ({
    message: mail(s, {
      from: `"${s.name}" <${s.noreply}>`,
      subject: `Your ${s.name} account statement`,
      snippet: "Your monthly statement is ready to view.",
      headers: {
        precedence: "list",
        authenticationResults: passFor(s.noreply),
      },
    }),
    expect: { placed: false, kind: "none" },
  }),
  (s) => ({
    message: mail(s, {
      from: '"Colleague" <colleague@another.example>',
      subject: re(s),
      snippet: "Did you hear back from them?",
      headers: { authenticationResults: passFor("colleague@another.example") },
    }),
    expect: { placed: false, kind: "none" },
  }),
  (s) => ({
    message: mail(s, {
      from: `"${s.name}" <${s.person}>`,
      subject: `${s.ourSubject} (Ref: Q-77120)`,
      snippet:
        "Here is the answer you asked for: it goes through automatically, so you don't need to do anything.",
      headers: { authenticationResults: passFor(s.person) },
    }),
    expect: {
      placed: true,
      proof: "domain",
      ref: "Q-77120",
      kind: "answer",
    },
  }),
  (s) => ({
    message: mail(s, {
      from: `"${s.name}" <${s.noreply}>`,
      subject: `Re: ${s.ourSubject}`,
      snippet:
        "Thank you for your email. We are looking into it and will get back to you in 5 working days.",
      inThread: true,
      headers: { autoSubmitted: "auto-replied" },
    }),
    expect: {
      placed: true,
      proof: "thread",
      promise: { amount: 5, unit: "business_days" },
      kind: "acknowledged",
    },
  }),
  (s) => ({
    message: mail(s, {
      from: `"${s.name} Updates" <updates@${domainOf(s.to)}>`,
      subject: "We've updated our privacy notice",
      snippet: "Nothing for you to do.",
      headers: { authenticationResults: passFor(`updates@${domainOf(s.to)}`) },
    }),
    expect: { placed: false, kind: "none" },
  }),
];

function casesOf(
  templates: readonly Template[],
  half: ReplyCase["half"]
): readonly ReplyCase[] {
  return sectors.flatMap((sector) =>
    templates.map((template, index) => {
      const made = template(sector);
      // At an open mailbox the person is the address: a desk's other address is theirs too.
      return {
        ...made,
        id: `${half}-${sector.id}-${String(index + 1)}`,
        half,
        sector,
      };
    })
  );
}

export const tunedReplies = casesOf(tuned, "tuned");
export const heldOutReplies = casesOf(heldOut, "held_out");
