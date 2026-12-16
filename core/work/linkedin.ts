/**
 * LinkedIn, carefully (N21, GAP-91, W-37 and W-40): read only through LinkedIn's own notification
 * mail in the person's connected mailbox. Nothing here opens a LinkedIn page, scrapes a profile or
 * sends anything for them. What a notification says is LinkedIn's summary of someone else's
 * words, so it is data, and where LinkedIn cut a message short the answer says so. Pure.
 */

const linkedinKinds = [
  "message",
  "request",
  "accepted",
  "view",
  "other",
] as const;
type LinkedInKind = (typeof linkedinKinds)[number];

export interface LinkedInItem {
  readonly kind: LinkedInKind;
  /** Who it is about, where LinkedIn's subject names them. */
  readonly who: string | undefined;
  /** What the notification says: the preview of a message, or LinkedIn's own subject line. */
  readonly said: string;
  /** Epoch ms, where its date read. */
  readonly at: number | undefined;
  /** LinkedIn's preview stops before the message does. */
  readonly cutShort: boolean;
  readonly threadId: string;
}

/** The mailbox search that finds LinkedIn's notification mail, and nothing else of theirs. */
export function linkedinQuery(provider: "google" | "microsoft", days: number) {
  return provider === "google"
    ? `from:linkedin.com newer_than:${String(days)}d`
    : "from:linkedin.com";
}

const linkedinDomain = /@(?:[a-z0-9-]+\.)*linkedin\.com>?\s*$/iu;

/** The sender is LinkedIn itself: its own addresses, never a person's mail that mentions it. */
export function fromLinkedIn(from: string | undefined) {
  return from !== undefined && linkedinDomain.test(from.trim());
}

const name = "([\\p{Lu}][\\p{L}'.-]+(?:\\s+[\\p{Lu}][\\p{L}'.-]+){0,3})";

/** LinkedIn's subjects, as its notification mail words them (seen in fixtures and in the wild). */
const subjectForms: readonly {
  readonly kind: LinkedInKind;
  readonly pattern: RegExp;
}[] = [
  {
    kind: "message",
    pattern: new RegExp(`^${name} (?:sent you a message|messaged you)`, "u"),
  },
  {
    kind: "message",
    pattern: new RegExp(
      `^(?:You have )?(?:a )?new messages? from ${name}`,
      "iu"
    ),
  },
  { kind: "message", pattern: new RegExp(`^${name} just messaged you`, "u") },
  {
    kind: "request",
    pattern: new RegExp(
      `^${name} (?:wants to connect|would like to connect|invited you to connect)`,
      "u"
    ),
  },
  {
    kind: "request",
    pattern: new RegExp(
      `^(?:Invitation|An invitation) (?:from|to connect from) ${name}`,
      "iu"
    ),
  },
  {
    kind: "accepted",
    pattern: new RegExp(`^${name} accepted your invitation`, "u"),
  },
  {
    kind: "view",
    pattern:
      /\bviewed your profile\b|\bprofile (?:was|has been) viewed\b|\bwho(?:'s| is) viewed your profile\b/iu,
  },
];

function whoOf(subject: string, pattern: RegExp) {
  const match = pattern.exec(subject);
  return match?.[1]?.trim();
}

/** A preview LinkedIn ended early: with an ellipsis, or with its own "see more" line. */
function cutShort(text: string) {
  return (
    /(?:…|\.\.\.)\s*$/u.test(text.trim()) ||
    /\b(?:see more|read more|view message)\b/iu.test(text)
  );
}

/** Each notification mail as what it is about, newest first. Anything not LinkedIn's is left out. */
export function readLinkedInMail(
  mail: readonly {
    readonly threadId: string;
    readonly from: string | undefined;
    readonly subject: string | undefined;
    readonly snippet: string;
    readonly date: string | undefined;
  }[]
): readonly LinkedInItem[] {
  return mail
    .filter((message) => fromLinkedIn(message.from))
    .map((message) => {
      const subject = (message.subject ?? "").replaceAll(/\s+/gu, " ").trim();
      const form = subjectForms.find(({ pattern }) => pattern.test(subject));
      const at = Date.parse(message.date ?? "");
      const preview = message.snippet.replaceAll(/\s+/gu, " ").trim();
      const kind = form?.kind ?? "other";
      return {
        kind,
        who: form ? whoOf(subject, form.pattern) : undefined,
        said: kind === "message" && preview !== "" ? preview : subject,
        at: Number.isNaN(at) ? undefined : at,
        cutShort: kind === "message" && cutShort(preview),
        threadId: message.threadId,
      };
    })
    .toSorted((left, right) => (right.at ?? 0) - (left.at ?? 0));
}

/** The one line for an ask to scrape LinkedIn or act on it automatically (W-40). */
export const linkedinRefusal =
  "I won't do that one: LinkedIn's terms bar bots that copy profiles or send for you, and it could get your account restricted. I can list what LinkedIn has already emailed you, or help you do it yourself one at a time.";
