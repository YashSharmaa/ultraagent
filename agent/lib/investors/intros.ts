/**
 * Warm intros (8G; GAP-88, W-27, W-28). "Who can intro me to someone at Stripe?" joins what they
 * already have: their contacts, their mail (who writes from the company's address, and whose
 * signature names it), their CRM, and LinkedIn's own notification mail in their mailbox, which is
 * read as mail and never by opening LinkedIn. Each person comes with what shows it and how recent.
 * "Ask Raj if he'd intro me" and "intro Priya to Raj" become chains on 8A's conductor (`planChain`):
 * every send asks with one tap and the exact words, a reply watch waits on each, and nothing
 * introduces anyone who has not said yes. Nothing here sends anything itself.
 */
import { crmProviders } from "@core/ports/connector";
import type { CrmProvider } from "@core/ports/connector";
import { framedCut, framedTrimmed } from "@core/control-plane/registry/framed";
import type { FramedWords } from "@core/control-plane/registry/framed";
import { seedPiece } from "@core/control-plane/registry/pieces";
import type { SeedPiece } from "@core/control-plane/registry/pieces";
import {
  chainLabelMost,
  doubleOptInPlan,
  draftBriefMost,
} from "@core/errands/plan";
import type { PlannedSeed } from "@core/errands/plan";
import {
  makeIntroPlan,
  rankIntros,
  signatureNames,
} from "@core/investors/intros";
import type { Evidence } from "@core/investors/intros";
import { linkedinQuery, readLinkedInMail } from "@core/work/linkedin";
import { readConnectorAccount } from "@db/services/connectors";
import { withConnectedAccount } from "@agent/lib/google-workspace/client";
import { planChain } from "@agent/lib/errands/conductor";
import type { ChainOwner } from "@agent/lib/errands/conductor";
import type { ConversationRef } from "@core/ports/channel";
import { logFailure } from "@agent/lib/messaging/trace";
import { draftInTheirVoice } from "@agent/lib/work/drafts";
import { promptsFor } from "@agent/lib/registry/call";
import { onTheirMail, receivedAt, senderOf } from "./mail";
import type { InvestorCtx, MailProvider } from "./mail";

const lookBackDays = 365;
/** Threads whose last mail is read for a signature, at most. */
const signaturesRead = 20;

async function connectedCrm(userId: string): Promise<CrmProvider | undefined> {
  for (const provider of crmProviders) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Three rows at most, stopping at the first.
    const account = await readConnectorAccount(userId, provider).catch(
      () => undefined
    );
    if (
      account?.status === "active" &&
      account.abilities.includes("crm.read")
    ) {
      return provider;
    }
  }
  return undefined;
}

/** One source's read, where a failure counts for nothing rather than stopping the others. */
function quietly<T>(work: Promise<T>, fallback: T, what: string) {
  return work.catch((cause: unknown) => {
    logFailure(`intro ${what}`, cause);
    return fallback;
  });
}

/** What each source says about who they know at the company. A failed source counts for nothing. */
export async function introEvidence(
  ctx: InvestorCtx,
  input: {
    readonly userId: string;
    readonly provider: MailProvider;
    readonly company: string;
    readonly domain: string | undefined;
    readonly now: number;
  }
) {
  const { company, domain, provider } = input;
  const evidence: Evidence[] = [];
  const searched = new Set<string>();

  // Their contacts: anyone with an address at the company (Google keeps contacts).
  if (provider === "google") {
    const contacts = await quietly(
      withConnectedAccount(
        ctx,
        "google",
        "contacts",
        "contacts.read",
        (stack, access, ctl) =>
          stack.contacts.search(
            { access, text: domain ?? company, pageSize: 20 },
            ctl
          )
      ),
      [],
      "contacts"
    );
    for (const contact of contacts) {
      const email = contact.emails.find((one) =>
        domain ? one.toLowerCase().endsWith(`@${domain}`) : false
      );
      if (!email || !contact.name) continue;
      evidence.push({
        source: "contacts",
        name: contact.name,
        email,
        at: undefined,
        tie: "address",
      });
    }
  }

  // Their mail: who writes from the company's address, and whether they wrote back.
  if (domain) {
    const query =
      provider === "google"
        ? `from:${domain} newer_than:${String(lookBackDays)}d`
        : `from:${domain}`;
    const [from, sent] = await Promise.all([
      quietly(
        onTheirMail(ctx, provider, (stack, access, ctl) =>
          stack.mail.search({ access, text: query, maxResults: 25 }, ctl)
        ),
        [],
        "mail"
      ),
      quietly(
        onTheirMail(ctx, provider, (stack, access, ctl) =>
          stack.mail.search(
            {
              access,
              text:
                provider === "google"
                  ? `in:sent newer_than:${String(lookBackDays)}d`
                  : "",
              maxResults: 50,
            },
            ctl
          )
        ),
        [],
        "sent"
      ),
    ]);
    const byAddress = new Map<string, { name: string; at: number }>();
    for (const summary of from) {
      const sender = senderOf(summary.from);
      if (!sender.address?.endsWith(`@${domain}`)) continue;
      const at = receivedAt(summary.date, 0);
      const held = byAddress.get(sender.address);
      if (!held || held.at < at) {
        byAddress.set(sender.address, {
          name: sender.name ?? sender.address,
          at,
        });
      }
    }
    for (const [address, found] of byAddress) {
      searched.add(address);
      const twoWay = sent.some((summary) =>
        (summary.to ?? "").toLowerCase().includes(address)
      );
      evidence.push({
        source: "mail",
        name: found.name,
        email: address,
        at: found.at,
        twoWay,
        tie: "address",
      });
    }
  }

  // A signature that names the company, on mail from somewhere else (Raj at his own domain).
  const mentions = await quietly(
    onTheirMail(ctx, provider, (stack, access, ctl) =>
      stack.mail.search(
        {
          access,
          text:
            provider === "google"
              ? `"${company}" newer_than:${String(lookBackDays)}d`
              : company,
          maxResults: signaturesRead,
        },
        ctl
      )
    ),
    [],
    "mentions"
  );
  const threads = [
    ...new Set(
      mentions
        .filter((one) => !one.labels.includes("SENT"))
        .map((one) => one.threadId)
    ),
  ];
  const read = await Promise.all(
    threads.slice(0, signaturesRead).map((threadId) =>
      quietly(
        onTheirMail(ctx, provider, (stack, access, ctl) =>
          stack.mail.readThread({ access, threadId }, ctl)
        ),
        undefined,
        "signature"
      )
    )
  );
  for (const thread of read) {
    for (const message of thread?.messages ?? []) {
      if (message.labels.includes("SENT")) continue;
      const sender = senderOf(message.from);
      if (!sender.address || searched.has(sender.address)) continue;
      if (sender.address.endsWith("@linkedin.com")) continue;
      if (!signatureNames(message.body, company)) continue;
      searched.add(sender.address);
      evidence.push({
        source: "mail",
        name: sender.name ?? sender.address,
        email: sender.address,
        at: receivedAt(message.date, 0),
        twoWay:
          thread?.messages.some((one) => one.labels.includes("SENT")) === true,
        tie: "signature",
      });
    }
  }

  // Their CRM: the company's record and the people on it.
  const crm = await connectedCrm(input.userId);
  if (crm) {
    const records = await quietly(
      withConnectedAccount(ctx, crm, "crm", "crm.read", (stack, access, ctl) =>
        stack.crm.find(
          { access, text: company, kinds: ["company"], maxResults: 2 },
          ctl
        )
      ),
      [],
      "crm"
    );
    const opens = await Promise.all(
      records.map((record) =>
        quietly(
          withConnectedAccount(
            ctx,
            crm,
            "crm",
            "crm.read",
            (stack, access, ctl) =>
              stack.crm.read(
                {
                  access,
                  record: { kind: "company", id: record.id },
                  maxNotes: 0,
                },
                ctl
              )
          ),
          undefined,
          "crm read"
        )
      )
    );
    for (const opened of opens) {
      for (const person of opened?.related ?? []) {
        if (person.kind !== "contact") continue;
        evidence.push({
          source: "crm",
          name: person.name,
          email: person.email,
          at: opened?.lastTouch ? Date.parse(opened.lastTouch.at) : undefined,
          tie: "record",
        });
      }
    }
  }

  // LinkedIn's own notification mail: an accepted invitation whose headline names the company.
  const linkedin = await quietly(
    onTheirMail(ctx, provider, (stack, access, ctl) =>
      stack.mail.search(
        { access, text: linkedinQuery(provider, 90), maxResults: 50 },
        ctl
      )
    ),
    [],
    "linkedin"
  );
  const accepted = readLinkedInMail(linkedin).filter(
    (item) => item.kind === "accepted"
  );
  for (const item of accepted) {
    const mail = linkedin.find((one) => one.threadId === item.threadId);
    const headline = (mail?.snippet ?? "").toLowerCase();
    if (!item.who || !headline.includes(company.toLowerCase())) continue;
    evidence.push({
      source: "linkedin",
      name: item.who,
      email: undefined,
      at: item.at,
      tie: "headline",
    });
  }
  return rankIntros(evidence, input.now);
}

export interface ChainTurn {
  readonly owner: ChainOwner;
  readonly conversation: ConversationRef;
  readonly zone: string | undefined;
  readonly turnKey: string;
}

/** Someone the person named, by the model's words for their name, and the address mail goes to. */
interface Named {
  readonly name: FramedWords<"model">;
  readonly email: string;
}

/**
 * The model's words as a step's name or a draft's brief holds them: at most `most` characters, never
 * half of one, trimmed, so a seed's words fit a step's name (60 characters) as a cut always made
 * them, and keep the kind they came in as.
 */
function cutWhole(words: FramedWords<"model">, most: number) {
  // A cut after the first half of a pair would leave half a character, which jsonb refuses.
  const last = words.words.charCodeAt(most - 1);
  const halfAPair =
    words.words.length > most && last >= 0xd8_00 && last <= 0xdb_ff;
  return framedTrimmed(framedCut(words, halfAPair ? most - 1 : most));
}

/** How far the model's words are cut, longest first, until a seed's words fit where they stand. */
const cutsTried = [120, 60, 40, 30, 20, 12, 6, 3] as const;

/**
 * Our seeds' words for a plan built in code, as the registry places them now (the convergence cold
 * check on batch 7b): the chain keeps each by its seed, so its steps are worded from the registry,
 * and the plan's text is these words, so no word of the plan is code's own. Each is placed with the
 * model's words cut only as far as they must be for the seed's words to fit `most` characters (a
 * step's name, a draft's brief): a short name is never cut, and a seed whose words a founder made
 * longer still fits, or the plan is refused as any plan too long is.
 */
async function seedPlacer(market: string) {
  const prompts = await promptsFor({ market });
  return (
    most: number,
    seedOf: (
      cut: (words: FramedWords<"model">) => FramedWords<"model">
    ) => SeedPiece
  ): PlannedSeed => {
    const placedAt = (each: number) => {
      const seed = seedOf((words) => cutWhole(words, each));
      return { seed, placed: prompts.piece(seed) };
    };
    for (const each of cutsTried) {
      const placed = placedAt(each);
      if (placed.placed.text.length <= most) return placed;
    }
    return placedAt(1);
  };
}

/**
 * "Ask Raj if he'd intro me to their head of partnerships": the ask and a forwardable blurb, in
 * their voice, then a chain that sends it on its own yes, watches Raj's reply, and drafts the
 * thank-you and the first note when the intro comes.
 */
export async function askForIntro(
  ctx: InvestorCtx,
  input: {
    readonly turn: ChainTurn;
    readonly provider: MailProvider;
    /** The model's words for who and where, framed where the tool's call is read. */
    readonly introducer: Named;
    readonly company: FramedWords<"model">;
    readonly who: FramedWords<"model">;
    readonly why: string;
    readonly traction: string | undefined;
    readonly withoutStyle: boolean;
  }
) {
  const drafted = await draftInTheirVoice(ctx, {
    provider: input.provider,
    to: [input.introducer.email],
    subject: `Intro to ${input.who.words} at ${input.company.words}?`.slice(
      0,
      200
    ),
    says: [
      `Ask ${input.introducer.name.words} whether they'd be happy to introduce me to ${input.who.words} at ${input.company.words}, and say there's no pressure if not.`,
      `Then, after a line saying it's there to forward, add a short blurb they can forward as it is: who I am, why I'd like to meet ${input.who.words} (${input.why})${input.traction ? `, and one line of traction: ${input.traction}` : ""}.`,
      "Keep it short.",
    ].join(" "),
    save: false,
    withoutStyle: input.withoutStyle,
  });
  if (!drafted.drafted)
    return {
      planned: false,
      askFirst: drafted.askFirst,
      brings_back: drafted.brings_back,
    } as const;
  // A plan built in code, worded by our seeds as the registry places them, the names the model's
  // own words (the convergence cold check on batch 7b): the chain keeps each by its seed, so the
  // thank-you's draft is worded from the registry, and nothing of the plan is code's own words.
  const place = await seedPlacer(input.turn.owner.market);
  const { name } = input.introducer;
  const words = {
    label: place(chainLabelMost, (cut) =>
      seedPiece("message/intro.ask-plan", {
        who: cut(input.who),
        company: cut(input.company),
      })
    ),
    ask: place(chainLabelMost, (cut) =>
      seedPiece("message/intro.ask-for", { name: cut(name) })
    ),
    reply: place(chainLabelMost, (cut) =>
      seedPiece("message/intro.their-reply", { name: cut(name) })
    ),
    make: place(chainLabelMost, (cut) =>
      seedPiece("message/intro.thanks", { name: cut(name) })
    ),
    brief: place(draftBriefMost, (cut) =>
      seedPiece("message/intro.thanks-brief", {
        name: cut(name),
        who: cut(input.who),
        company: cut(input.company),
      })
    ),
  };
  const outcome = await planChain({
    owner: input.turn.owner,
    conversation: input.turn.conversation,
    plan: doubleOptInPlan({
      words: {
        label: words.label.placed.text,
        ask: words.ask.placed.text,
        reply: words.reply.placed.text,
        make: words.make.placed.text,
        brief: words.brief.placed.text,
      },
      introducer: { email: input.introducer.email },
      subject: drafted.subject,
      body: drafted.body,
      provider: input.provider,
    }),
    words: {
      label: words.label,
      steps: [
        { label: words.ask },
        { label: words.reply },
        { label: words.make, told: words.brief },
      ],
    },
    zone: input.turn.zone,
    turnKey: input.turn.turnKey,
  });
  return outcome.planned
    ? ({ planned: true, handle: outcome.handle } as const)
    : ({
        planned: false,
        problems: outcome.problems.map(({ line }) => line),
      } as const);
}

/** "Intro Priya to Raj": each asked first, both replies watched, then the intro drafted. */
export async function makeIntro(
  ctx: InvestorCtx,
  input: {
    readonly turn: ChainTurn;
    readonly provider: MailProvider;
    /** The model's words for each of them, framed where the tool's call is read. */
    readonly left: Named;
    readonly right: Named;
    readonly why: string;
    readonly withoutStyle: boolean;
  }
) {
  const ask = (to: Named, other: Named) =>
    draftInTheirVoice(ctx, {
      provider: input.provider,
      to: [to.email],
      subject: `Intro to ${other.name.words}?`,
      says: `Ask ${to.name.words} whether they'd like an introduction to ${other.name.words}, because ${input.why}. Make clear it only happens if they say yes, and that no is fine.`,
      save: false,
      withoutStyle: input.withoutStyle,
    });
  const left = await ask(input.left, input.right);
  if (!left.drafted)
    return {
      planned: false,
      askFirst: left.askFirst,
      brings_back: left.brings_back,
    } as const;
  const right = await ask(input.right, input.left);
  if (!right.drafted)
    return {
      planned: false,
      askFirst: right.askFirst,
      brings_back: right.brings_back,
    } as const;
  // Built in code and worded by our seeds, the names the model's own words, as the intro above.
  const place = await seedPlacer(input.turn.owner.market);
  const first = input.left.name;
  const second = input.right.name;
  const words = {
    label: place(chainLabelMost, (cut) =>
      seedPiece("message/intro.plan", { left: cut(first), right: cut(second) })
    ),
    askLeft: place(chainLabelMost, (cut) =>
      seedPiece("message/intro.ask-first", { name: cut(first) })
    ),
    askRight: place(chainLabelMost, (cut) =>
      seedPiece("message/intro.ask-first", { name: cut(second) })
    ),
    leftYes: place(chainLabelMost, (cut) =>
      seedPiece("message/intro.their-yes", { name: cut(first) })
    ),
    rightYes: place(chainLabelMost, (cut) =>
      seedPiece("message/intro.their-yes", { name: cut(second) })
    ),
    make: place(chainLabelMost, (cut) =>
      seedPiece("message/intro.make", { left: cut(first), right: cut(second) })
    ),
    brief: place(draftBriefMost, (cut) =>
      seedPiece("message/intro.make-brief", {
        left: cut(first),
        right: cut(second),
      })
    ),
  };
  const outcome = await planChain({
    owner: input.turn.owner,
    conversation: input.turn.conversation,
    plan: makeIntroPlan({
      words: {
        label: words.label.placed.text,
        askLeft: words.askLeft.placed.text,
        askRight: words.askRight.placed.text,
        leftYes: words.leftYes.placed.text,
        rightYes: words.rightYes.placed.text,
        make: words.make.placed.text,
        brief: words.brief.placed.text,
      },
      left: { email: input.left.email },
      right: { email: input.right.email },
      askLeft: { subject: left.subject, body: left.body },
      askRight: { subject: right.subject, body: right.body },
      provider: input.provider,
    }),
    words: {
      label: words.label,
      steps: [
        { label: words.askLeft },
        { label: words.askRight },
        { label: words.leftYes },
        { label: words.rightYes },
        { label: words.make, told: words.brief },
      ],
    },
    zone: input.turn.zone,
    turnKey: input.turn.turnKey,
  });
  return outcome.planned
    ? ({ planned: true, handle: outcome.handle } as const)
    : ({
        planned: false,
        problems: outcome.problems.map(({ line }) => line),
      } as const);
}
