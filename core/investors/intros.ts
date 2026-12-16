/**
 * Warm intros (8G; GAP-88, W-27, W-28): who they know at a company, each with what shows it and
 * how recent, from four sources they already have (their contacts, their mail, their CRM, and
 * LinkedIn's own notification mail in their mailbox, never a LinkedIn page); and the double opt-in,
 * which asks each side first and introduces nobody who has not said yes. Who is warmest is decided
 * here, in code, from the evidence alone. Pure.
 */
import type { ChainPlanInput } from "../errands/plan";

const evidenceSources = ["mail", "crm", "contacts", "linkedin"] as const;
type EvidenceSource = (typeof evidenceSources)[number];

/** One thing that shows they know someone there. Someone else's words, said as our own line. */
export interface Evidence {
  readonly source: EvidenceSource;
  /** Who: as the source names them. */
  readonly name: string;
  readonly email: string | undefined;
  /** Epoch ms, where the source says when. */
  readonly at: number | undefined;
  /** Mail: they wrote back as well as being written to. */
  readonly twoWay?: boolean | undefined;
  /** What ties them to the company: their address, a signature, a CRM record, a headline. */
  readonly tie: "address" | "signature" | "record" | "headline";
}

export interface IntroCandidate {
  readonly name: string;
  readonly email: string | undefined;
  readonly evidence: readonly Evidence[];
  /** Days since the most recent of it, where any says. */
  readonly daysAgo: number | undefined;
  readonly warmth: number;
}

const dayMs = 86_400_000;

/** How much each kind of evidence says about knowing someone, before how recent it is. */
const weights: Readonly<Record<EvidenceSource, number>> = {
  mail: 4,
  crm: 3,
  contacts: 2,
  linkedin: 1,
};

function keyOf(evidence: Evidence) {
  return (evidence.email ?? evidence.name).trim().toLowerCase();
}

/**
 * Up to five people, warmest first: what shows it and how recent counts, mail they answered most.
 * The same person found in two sources is one candidate with both.
 */
export function rankIntros(
  evidence: readonly Evidence[],
  now: number,
  most = 5
): readonly IntroCandidate[] {
  const byPerson = new Map<string, Evidence[]>();
  // What names an address goes first, so who has one is settled before a name alone is joined to
  // anyone, whatever order the sources came in.
  const ordered = [
    ...evidence.filter((one) => one.email !== undefined),
    ...evidence.filter((one) => one.email === undefined),
  ];
  for (const one of ordered) {
    const key = keyOf(one);
    const nameKey = one.name.trim().toLowerCase();
    // A LinkedIn headline names someone, not an address: it joins the one person held with that
    // name. Evidence with an address of its own joins nobody by name, and a name two people share
    // joins neither, so two Rahul Sharmas stay two (ON-RECOGNITION, decision FC10).
    const named =
      one.email === undefined
        ? [...byPerson.keys()].filter(
            (held) =>
              byPerson
                .get(held)
                ?.some((each) => each.name.trim().toLowerCase() === nameKey) ===
              true
          )
        : [];
    const joined = byPerson.has(key)
      ? key
      : named.length === 1
        ? named[0]
        : undefined;
    const at = joined ?? key;
    byPerson.set(at, [...(byPerson.get(at) ?? []), one]);
  }
  return [...byPerson.values()]
    .map((found) => {
      const newest = Math.max(...found.map((one) => one.at ?? 0));
      const daysAgo =
        newest > 0
          ? Math.max(0, Math.floor((now - newest) / dayMs))
          : undefined;
      const recency =
        daysAgo === undefined
          ? 0
          : daysAgo <= 30
            ? 3
            : daysAgo <= 120
              ? 2
              : daysAgo <= 365
                ? 1
                : 0;
      const strongest = Math.max(
        ...found.map(
          (one) => weights[one.source] + (one.twoWay === true ? 2 : 0)
        )
      );
      const sources = new Set(found.map((one) => one.source)).size;
      const email = found.find((one) => one.email !== undefined)?.email;
      const name =
        found.find((one) => one.source !== "linkedin")?.name ??
        found[0]?.name ??
        "";
      return {
        name,
        email,
        evidence: found.toSorted(
          (left, right) => (right.at ?? 0) - (left.at ?? 0)
        ),
        daysAgo,
        warmth: strongest + recency + (sources - 1),
      };
    })
    .toSorted(
      (left, right) =>
        right.warmth - left.warmth ||
        (left.daysAgo ?? Number.MAX_SAFE_INTEGER) -
          (right.daysAgo ?? Number.MAX_SAFE_INTEGER)
    )
    .slice(0, most);
}

function ago(at: number | undefined, now: number) {
  if (at === undefined) return undefined;
  const days = Math.floor((now - at) / dayMs);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${String(days)} days ago`;
  if (days < 60) return `${String(Math.round(days / 7))} weeks ago`;
  if (days < 730) return `${String(Math.round(days / 30))} months ago`;
  return `${String(Math.round(days / 365))} years ago`;
}

/** One piece of evidence as a line: "you emailed 3 weeks ago, and his signature says Stripe". */
export function evidenceSaid(one: Evidence, company: string, now: number) {
  const when = ago(one.at, now);
  switch (one.source) {
    case "mail": {
      const wrote = one.twoWay
        ? "you've emailed each other"
        : "you emailed them";
      const tie =
        one.tie === "signature"
          ? `their signature says ${company}`
          : `they write from ${company}'s address`;
      return `${wrote}${when ? ` (${when})` : ""}, and ${tie}`;
    }
    case "crm":
      return `they're in your CRM at ${company}${when ? `, last touched ${when}` : ""}`;
    case "contacts":
      return `they're in your contacts with a ${company} address`;
    case "linkedin":
      return `LinkedIn emailed you that they accepted your invitation${when ? ` ${when}` : ""}, with ${company} in their headline`;
    default:
      return `they're linked to ${company}`;
  }
}

/** Where the evidence came from, said once under the list. */
export function sourcesSaid(candidates: readonly IntroCandidate[]) {
  const names: Readonly<Record<EvidenceSource, string>> = {
    mail: "your mail",
    crm: "your CRM",
    contacts: "your contacts",
    linkedin: "LinkedIn's notification emails",
  };
  const used = evidenceSources.filter((source) =>
    candidates.some((candidate) =>
      candidate.evidence.some((one) => one.source === source)
    )
  );
  return used.map((source) => names[source]);
}

/** A signature that names the company: in the last lines of a mail, its name on a line. */
export function signatureNames(body: string, company: string) {
  const lines = body
    .split(/\r?\n/u)
    .map((one) => one.trim())
    .filter((one) => one !== "" && !one.startsWith(">"));
  const tail = lines.slice(-6).join("\n").toLowerCase();
  const name = company.trim().toLowerCase();
  return (
    name.length >= 2 &&
    new RegExp(
      `(?:^|[\\s,|@-])${name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?:$|[\\s,.|-])`,
      "mu"
    ).test(tail)
  );
}

// The double opt-in, as a chain ------------------------------------------------------------------

/**
 * "Intro Priya to Raj": each of them is asked first, in their own mail, whether they would like it;
 * a watch waits on each reply; and only then is the introduction drafted, for its own yes. A chain
 * on 8A's conductor, whose every send asks with one tap (N10). Its name, its steps' names and what
 * its draft says are not written here: they are our seeds' words as the registry placed them
 * (`words`, the convergence cold check on batch 7b), which the chain keeps by their seeds.
 */
export function makeIntroPlan(input: {
  readonly words: {
    readonly label: string;
    readonly askLeft: string;
    readonly askRight: string;
    readonly leftYes: string;
    readonly rightYes: string;
    readonly make: string;
    readonly brief: string;
  };
  readonly left: { readonly email: string };
  readonly right: { readonly email: string };
  /** Each side's ask, in their voice, as it will be sent. */
  readonly askLeft: { readonly subject: string; readonly body: string };
  readonly askRight: { readonly subject: string; readonly body: string };
  readonly provider?: "google" | "microsoft" | undefined;
  readonly days?: number | undefined;
}): ChainPlanInput {
  const days = input.days ?? 14;
  const { words } = input;
  return {
    label: words.label,
    steps: [
      {
        kind: "act",
        label: words.askLeft,
        action: "mail_send",
        to: [input.left.email],
        subject: input.askLeft.subject,
        body: input.askLeft.body,
        provider: input.provider,
      },
      {
        kind: "act",
        label: words.askRight,
        action: "mail_send",
        to: [input.right.email],
        subject: input.askRight.subject,
        body: input.askRight.body,
        provider: input.provider,
      },
      {
        kind: "watch",
        label: words.leftYes,
        target: { kind: "reply", from: input.left.email },
        days,
      },
      {
        kind: "watch",
        label: words.rightYes,
        target: { kind: "reply", from: input.right.email },
        days,
      },
      {
        kind: "make",
        label: words.make,
        what: "draft",
        from: [3, 4],
        to: [input.left.email, input.right.email],
        brief: words.brief,
      },
    ],
  };
}
