/**
 * Seeing and changing a circle (wave 9, 9A; decisions CR3 and CR4): "my circle" lists each person
 * and every line between you, from your side, with what still waits on someone's yes; a new line is
 * asked of the other person in their own chat and is live only once they agree; taking a line back,
 * or leaving, is at once and tells the other side in one line. Taking a line back deletes it, and
 * what it carried goes with it: reminders someone set for you stop when you stop theirs.
 */
import type { ChannelEvent } from "@core/ports/channel";
import { circleKey } from "@core/circles/keys";
import type { CircleTap } from "@core/circles/keys";
import { scopeLineText } from "@core/circles/lines";
import {
  checkAsks,
  circleLimits,
  messagesScope,
  standingOf,
} from "@core/circles/model";
import type { CircleScope, InviteAsk } from "@core/circles/model";
import { db } from "@db";
import {
  answerScope,
  askScope,
  deleteLink,
  endScope,
  linksOf,
  scopeByShort,
  scopesOfLink,
  stopCareSetOnLink,
} from "@db/services/circles";
import type { CircleScopeRow } from "@db/services/circles";
import { auditLater, traceMetric } from "../messaging/trace";
import type { Tapper } from "./invites";
import {
  chatOf,
  circleWords,
  inTheirLanguage,
  languageOf,
  reachMember,
  sayIn,
} from "./reach";
import { peopleView } from "./people";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

/** A circle name as it is compared: case and spacing aside, never its letters. */
function calledKey(name: string) {
  return name.normalize("NFKC").trim().replaceAll(/\s+/gu, " ").toLowerCase();
}

/** Each tier of `personResolved` by its code, in order (`circle.person_resolved`). */
const resolveTiers = ["exact", "prefix", "contains"] as const;

/**
 * Who in their circle a name means (ON-RECOGNITION, ontology I5(b); decision FC9). Only one person
 * called exactly that acts: the tools that send someone a location line, a care reminder or a time
 * act on nobody for a name that only begins or contains a circle name ("Dad" is not Dadi, and
 * "Mama", an uncle, is not Ma) or that two people share. Those come back as the names it could
 * mean, for one question ("Did you mean Dadi?") in place of a line to the wrong person.
 */
export async function personResolved(
  userId: string,
  name: string,
  /** The turn's market, where a tool resolves the name it was given, so it is counted (B2X5). */
  market?: string
) {
  const wanted = calledKey(name);
  const links = await linksOf(db, userId);
  const tiers = [
    links.filter((link) => calledKey(link.called) === wanted),
    links.filter((link) => calledKey(link.called).startsWith(wanted)),
    links.filter((link) => wanted.includes(calledKey(link.called))),
  ];
  const tier = tiers.findIndex((matched) => matched.length > 0);
  const first = tiers[tier] ?? [];
  const [only] = first;
  const exact = tiers[0]?.length === 1 ? only : undefined;
  if (market !== undefined) {
    traceMetric("circle.person_resolved", 1, {
      market,
      kind: resolveTiers[tier] ?? "none",
      outcome: exact
        ? "one"
        : first.length === 0
          ? "none"
          : tier === 0
            ? "several"
            : "asked",
    });
  }
  return {
    person: exact,
    maybe: exact ? [] : first.map((link) => link.called),
  };
}

/** Someone in their circle called exactly this, and only them; else nobody (FC9). */
export async function personNamed(userId: string, name: string) {
  return (await personResolved(userId, name)).person;
}

/**
 * What a tool says to the model when a name acts on nobody: that nobody is called that, and the
 * names it could mean, to ask about in one question.
 */
export function notInCircleNote(name: string, maybe: readonly string[]) {
  if (maybe.length === 0) {
    return `Nobody called ${name} is in their circle. Check with circle-list.`;
  }
  if (maybe.every((called) => calledKey(called) === calledKey(name))) {
    return `More than one person in their circle is called ${name}, so nothing was done. Ask which one they mean.`;
  }
  return `Nobody in their circle is called exactly ${name}, so nothing was done. Ask whether they mean ${maybe.join(" or ")}, and use that name.`;
}

export type CirclePerson = NonNullable<Awaited<ReturnType<typeof personNamed>>>;

/** Each person in their circle and every line, from their side: what the tool and "my circle" show. */
export async function circleView(userId: string, conversationId?: string) {
  const { copy, fill } = await circleWords();
  const language = await languageOf(userId, conversationId);
  const links = await linksOf(db, userId);
  // Their name, connections, groups and mutes (people messaging), where they have any.
  const here =
    conversationId === undefined ? undefined : await chatOf(conversationId);
  const shown = await peopleView(
    userId,
    here?.conversation.channel ?? "telegram"
  ).catch(() => undefined);
  const peopleLines =
    shown === undefined || shown.empty ? [] : ["", shown.text];
  if (links.length === 0) {
    return {
      text: [copy.listEmpty, ...peopleLines].join("\n"),
      people: [],
    };
  }
  const people = await Promise.all(
    links.map(async (link) => {
      const scopes = await scopesOfLink(db, link.link.id);
      return {
        called: link.called,
        relation: link.link.relation,
        lines: scopes.map((scope) => {
          const standing = standingOf({
            subjectYesAt: scope.subjectYesAt?.getTime(),
            viewerYesAt: scope.viewerYesAt?.getTime(),
            endedAt: undefined,
          });
          const line = scopeLineText({
            copy,
            language,
            scope,
            readerIsSubject: scope.subjectUserId === userId,
            other: link.called,
          });
          const waitingOn =
            standing === "waiting_subject"
              ? scope.subjectUserId
              : standing === "waiting_viewer"
                ? scope.viewerUserId
                : undefined;
          return {
            id: scope.id,
            scope: scope.scope,
            yours: scope.subjectUserId === userId,
            live: standing === "live",
            text:
              waitingOn === undefined
                ? line
                : `${line} ${
                    waitingOn === userId
                      ? copy.waitingForYou
                      : fill(copy.waitingFor, { who: link.called })
                  }`,
          };
        }),
      };
    })
  );
  const text = [
    copy.listHead,
    ...people.flatMap((person) => [
      "",
      `${person.called}:`,
      ...person.lines.map((line) => `• ${line.text}`),
    ]),
    ...peopleLines,
  ].join("\n");
  return { text, people };
}

export type ScopeChange =
  | { readonly outcome: "asked"; readonly line: string }
  | { readonly outcome: "ended"; readonly line: string }
  | { readonly outcome: "left" }
  | {
      readonly outcome: "refused";
      readonly reason:
        | "nobody_by_that_name"
        | "nothing_to_end"
        | "bad_ask"
        | "already_live";
    };

/** A line asked of the other person on a circle already made: theirs to agree to in their chat. */
export async function askForScope(input: {
  readonly userId: string;
  readonly person: CirclePerson;
  readonly ask: InviteAsk;
  readonly subjectHash: string;
  readonly market: string;
  readonly now: number;
}): Promise<ScopeChange> {
  const { userId, person, ask, now } = input;
  // Messages come only from a request by name and their accept (PX1), never an ask on a link.
  if (
    checkAsks([ask]) !== undefined ||
    ask.whose === "both" ||
    ask.scope === messagesScope
  ) {
    return { outcome: "refused", reason: "bad_ask" };
  }
  const subjectUserId = ask.whose === "mine" ? userId : person.otherUserId;
  const viewerUserId = ask.whose === "mine" ? person.otherUserId : userId;
  const existing = (await scopesOfLink(db, person.link.id)).find(
    (scope) =>
      scope.scope === ask.scope && scope.subjectUserId === subjectUserId
  );
  if (
    existing?.subjectYesAt &&
    existing.viewerYesAt &&
    existing.capMinor === (ask.capMinor ?? null) &&
    existing.windowMinutes ===
      (ask.scope === "escalate"
        ? (ask.windowMinutes ?? circleLimits.defaultWindowMinutes)
        : null)
  ) {
    return { outcome: "refused", reason: "already_live" };
  }
  const { copy, fill } = await circleWords();
  const row = await askScope(db, {
    linkId: person.link.id,
    scope: ask.scope,
    subjectUserId,
    viewerUserId,
    askedByUserId: userId,
    askKey: `circle-scope-ask:${person.link.id}:${ask.scope}:${String(now)}`,
    capMinor: ask.capMinor,
    currency: ask.currency,
    windowMinutes:
      ask.scope === "escalate"
        ? (ask.windowMinutes ?? circleLimits.defaultWindowMinutes)
        : undefined,
    now,
  });
  const theirLanguage = await languageOf(person.otherUserId);
  const theirLine = scopeLineText({
    copy,
    language: theirLanguage,
    scope: row,
    readerIsSubject: row.subjectUserId === person.otherUserId,
    other: person.calledBy,
  });
  const read = inTheirLanguage(copy, theirLanguage);
  await reachMember({
    userId: person.otherUserId,
    key: row.askKey ?? `circle-scope-ask:${row.id}`,
    text: fill(copy.scopeAsk, { asker: person.calledBy, line: theirLine }),
    buttons: [
      [
        {
          kind: "callback",
          label: read.inviteAgreeButton,
          value: circleKey({ kind: "scope_yes", id: row.id }),
        },
      ],
      [
        {
          kind: "callback",
          label: read.inviteNoButton,
          value: circleKey({ kind: "scope_no", id: row.id }),
        },
      ],
    ],
    now,
  });
  return {
    outcome: "asked",
    line: scopeLineText({
      copy,
      language: "en",
      scope: row,
      readerIsSubject: row.subjectUserId === userId,
      other: person.called,
    }),
  };
}

/** Tell the other side, in one line, that a line between them went. */
async function tellEnded(input: {
  readonly scope: CircleScopeRow;
  readonly byUserId: string;
  readonly person: CirclePerson;
  readonly now: number;
}) {
  const { copy, fill } = await circleWords();
  const other = input.person.otherUserId;
  const language = await languageOf(other);
  const line = scopeLineText({
    copy,
    language,
    scope: input.scope,
    readerIsSubject: input.scope.subjectUserId === other,
    other: input.person.calledBy,
  });
  await reachMember({
    userId: other,
    key: `circle-scope-ended:${input.scope.id}`,
    text: fill(copy.scopeEnded, { other: input.person.calledBy, line }),
    now: input.now,
  });
}

/** One line taken back by either side, at once. What it carried for them goes with it. */
export async function endScopeWith(input: {
  readonly userId: string;
  readonly person: CirclePerson;
  readonly scope: CircleScope;
  /** Whose line: theirs (the other person is its subject), mine, or either. */
  readonly whose: "theirs" | "mine" | "both";
  readonly subjectHash: string;
  readonly market: string;
  readonly now: number;
}): Promise<ScopeChange> {
  const scopes = (await scopesOfLink(db, input.person.link.id)).filter(
    (scope) =>
      scope.scope === input.scope &&
      (input.whose === "both" ||
        (input.whose === "mine"
          ? scope.subjectUserId === input.userId
          : scope.subjectUserId === input.person.otherUserId))
  );
  if (scopes.length === 0) {
    return { outcome: "refused", reason: "nothing_to_end" };
  }
  const { copy } = await circleWords();
  let shown = "";
  for (const scope of scopes) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One or two rows, each told once.
    const gone = await endScope(db, { id: scope.id, byUserId: input.userId });
    if (!gone) continue;
    if (gone.scope === "care_reminders") {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Reminders set over this line stop with it.
      await stopCareSetOnLink(db, {
        linkId: gone.linkId,
        forUserId: gone.subjectUserId,
      });
    }
    shown = scopeLineText({
      copy,
      language: "en",
      scope: gone,
      readerIsSubject: gone.subjectUserId === input.userId,
      other: input.person.called,
    });
    // oxlint-disable-next-line eslint/no-await-in-loop -- The other side hears of each once.
    await tellEnded({
      scope: gone,
      byUserId: input.userId,
      person: input.person,
      now: input.now,
    });
    auditLater({
      type: "circle.scope_ended",
      actor: { kind: "user" },
      subject: input.subjectHash,
      market: input.market,
      target: { kind: "circle_link", id: gone.linkId },
      reasonCode: gone.scope,
    });
  }
  return { outcome: "ended", line: shown };
}

/** Leaving someone's circle: the link and everything on it go, and they hear it once. */
export async function leaveCircle(input: {
  readonly userId: string;
  readonly person: CirclePerson;
  readonly subjectHash: string;
  readonly market: string;
  readonly now: number;
}): Promise<ScopeChange> {
  const gone = await deleteLink(db, {
    id: input.person.link.id,
    byUserId: input.userId,
  });
  if (!gone) return { outcome: "refused", reason: "nothing_to_end" };
  const { copy, fill } = await circleWords();
  await reachMember({
    userId: input.person.otherUserId,
    key: `circle-left:${gone.id}`,
    text: fill(copy.circleLeft, { other: input.person.calledBy }),
    now: input.now,
  });
  auditLater({
    type: "circle.left",
    actor: { kind: "user" },
    subject: input.subjectHash,
    market: input.market,
    target: { kind: "circle_link", id: gone.id },
  });
  return { outcome: "left" };
}

/** [Agree] or [No thanks] under a line asked of them: only theirs, only while it waits on them. */
export async function tapScope(input: {
  readonly tap: Extract<CircleTap, { readonly kind: "scope_yes" | "scope_no" }>;
  readonly event: ChoiceEvent;
  readonly tapper: Tapper;
  readonly now: number;
}) {
  const { tap, tapper, now, event } = input;
  const scope = await scopeByShort(db, tap.id);
  if (
    !scope ||
    (scope.subjectUserId !== tapper.userId &&
      scope.viewerUserId !== tapper.userId)
  ) {
    return;
  }
  const here = await chatOf(tapper.conversationId);
  if (!here) return;
  const { copy, fill } = await circleWords();
  const answered = await answerScope(db, {
    id: scope.id,
    answererUserId: tapper.userId,
    yes: tap.kind === "scope_yes",
    now,
  });
  if (!answered) {
    await sayIn(here, `circle-scope-tap:${event.eventId}`, copy.codeSpent);
    return;
  }
  const askerId = scope.askedByUserId;
  const links = await linksOf(db, tapper.userId);
  const person = links.find((link) => link.link.id === scope.linkId);
  if (!person || askerId === null) return;
  const myLanguage = await languageOf(tapper.userId, tapper.conversationId);
  const mine = scopeLineText({
    copy,
    language: myLanguage,
    scope: answered.row,
    readerIsSubject: answered.row.subjectUserId === tapper.userId,
    other: person.called,
  });
  const theirLanguage = await languageOf(askerId);
  const theirs = scopeLineText({
    copy,
    language: theirLanguage,
    scope: answered.row,
    readerIsSubject: answered.row.subjectUserId === askerId,
    other: person.calledBy,
  });
  if (answered.outcome === "agreed") {
    await sayIn(
      here,
      `circle-scope-tap:${event.eventId}`,
      fill(copy.scopeAgreed, { line: mine })
    );
    await reachMember({
      userId: askerId,
      key: `circle-scope-agreed:${scope.id}:${String(now)}`,
      text: fill(copy.scopeAgreed, { line: theirs }),
      now,
    });
    auditLater({
      type: "circle.scope_granted",
      actor: { kind: "user" },
      subject: tapper.subjectHash,
      market: tapper.market,
      target: { kind: "circle_link", id: scope.linkId },
      reasonCode: scope.scope,
    });
    return;
  }
  const read = inTheirLanguage(copy, myLanguage);
  await sayIn(
    here,
    `circle-scope-tap:${event.eventId}`,
    fill(read.inviteDeclinedJoiner, { inviter: person.called })
  );
  await reachMember({
    userId: askerId,
    key: `circle-scope-declined:${scope.id}:${String(now)}`,
    text: fill(copy.scopeDeclined, { other: person.calledBy, line: theirs }),
    now,
  });
}
