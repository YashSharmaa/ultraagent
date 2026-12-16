/**
 * A permission link that names what waits for it is that action's question, and the code typed
 * back after it is that action's answer (decision MZ1). On v0.31.0's branch the link came first
 * (OQ5), and once the code connected the account every waiting mail call asked its own question
 * again, so a clean-up needed the link and one or two more taps, and the cofounder's moved nothing.
 *
 * A call is noted only where the missing permission is the one reason it cannot run (MX1): its own
 * judge, asked as if the permission were there, let it go on their words or would ask only the
 * question its link's words then ask in full. It is noted on its turn with its frozen input, its
 * words and what a link must grant for it (MX2), before anything is asked or done. The link that
 * turn sends says those words ("Once you allow it, I'll move 4 emails to Trash") for the calls it
 * grants, and only once it reached them is each one bound to that link on the record. On the turn
 * the code runs, the same tool with the same input goes on that answer, once, by one conditional
 * write (MX3). Anything else asks as before: a different input, a link that named nothing, or
 * anything they sent since the link but the code.
 */
import { turnPrompts } from "@agent/lib/registry/turn";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import { createHash } from "node:crypto";
import type { SessionContext } from "eve/context";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { asUntrustedData } from "@core/safety/untrusted";
import { settledAt } from "@core/turn/chance";
import {
  heardWordsOfBody,
  isForwardedBody,
  ownWordsOfBody,
} from "@core/turn/inbound-body";
import { asksForLinkAgainId, quickThresholds } from "@core/turn/questions";
import type {
  ConnectorAbility,
  ConnectorProvider,
} from "@core/ports/connector";
import { db } from "@db";
import { codeIn } from "@db/services/confirmations";
import { accountNameOf } from "@db/services/connectors";
import {
  claimTurnTag,
  readConversationTurn,
  recentTranscript,
  recordTurnProgress,
} from "@db/services/messaging";
import { turnAttributes } from "./attributes";
import type { TurnAttributes } from "./attributes";
import { auditLater, logFailure } from "./trace";

type SessionAuth = SessionContext["session"]["auth"];

/** How far back our last reply is looked for, as the words since it are (`taint.ts`). */
const sinceReplyRows = 60;
/** A line of ours that answered them: a reply or a question, never a status line or a stale one. */
const answeredThem = /:reply:|:ask:/u;
/** Our line with a link to connect an account, as `sendConnectLink` keys it. */
const connectLink = /:reply:rights-connect-/u;

/** A line they typed themselves, not one a person of theirs sent on. */
function typedByThem(
  row: Awaited<ReturnType<typeof recentTranscript>>[number]
) {
  return row.direction === "in" && !("fromPerson" in row && row.fromPerson);
}

/** A call a turn asked them about, as its row keeps it: by digest, never its words (SXS2-C2-2). */
const askedCallTag = (digest: string) => `asked_call:${digest}`;

/**
 * A call this turn is asking them about, kept on the turn's own row by digest (SXS2-C2-2), so that
 * once a link of that turn is answered with its code, our own question about the same call is
 * looked past to the words that asked for it. Never thrown: a write that fails only leaves that
 * question in the way, which only ever asks more.
 */
export async function noteAskedCall(
  auth: SessionAuth,
  tool: string,
  input: JsonObject | undefined
) {
  const turn = turnAttributes(auth);
  if (!turn || input === undefined) return;
  await recordTurnProgress(db, turn.turnKey, {
    tags: { [askedCallTag(digestOf(tool, input))]: "1" },
  }).catch((cause: unknown) => {
    logFailure("asked call", cause);
  });
}

/** The call being judged on the turn that runs on a code, by its tool and its frozen input. */
interface CallJudged {
  readonly tool: string;
  readonly input: JsonObject | undefined;
}

/**
 * Our connect link that the person answered with its code and nothing else (OQ5, MZ1): its key,
 * and what they asked in the message it answered. Undefined when our last reply was not such a
 * link, or anything they sent since it is not a code, so whatever reads it only ever asks.
 *
 * Where the link's own turn asked them about the very call being judged (`noteAskedCall`), its
 * question is looked past (SXS2-C2-2): the acceptance run's hold was asked, tapped, refused for the
 * permission and linked in one turn, so the reply before the link was our own question, and their
 * ask behind it read as nothing they had said ("You didn't ask me to do that").
 */
export async function connectLinkAnswered(
  turn: TurnAttributes,
  judged?: CallJudged
): Promise<
  { readonly linkKey: string; readonly asked?: string | undefined } | undefined
> {
  const rows = await recentTranscript(
    db,
    turn.conversationId,
    sinceReplyRows
  ).catch(() => []);
  const replied = (row: (typeof rows)[number]) =>
    row.direction === "out" &&
    row.idempotencyKey !== null &&
    answeredThem.test(row.idempotencyKey);
  const link = rows.findLastIndex(replied);
  const linkKey = rows[link]?.idempotencyKey ?? "";
  if (link === -1 || !connectLink.test(linkKey)) return undefined;
  const since = rows.slice(link + 1).filter(typedByThem);
  if (
    since.length === 0 ||
    !since.every((row) => codeIn(ownWordsOfBody(row.body)) !== undefined)
  ) {
    return undefined;
  }
  let before = rows.slice(0, link).findLastIndex(replied);
  if (before !== -1 && judged?.input !== undefined) {
    const linkTurn = linkKey.slice(0, linkKey.indexOf(":reply:"));
    const asked = await readConversationTurn(db, linkTurn)
      .then(
        (row) =>
          row?.tags[askedCallTag(digestOf(judged.tool, judged.input ?? {}))]
      )
      .catch((cause: unknown) => {
        logFailure("asked call", cause);
        return undefined;
      });
    // Only questions of that turn: a reply of ours that answered them stays where their ask began.
    const ourQuestion = (at: number) =>
      at !== -1 &&
      rows[at]?.idempotencyKey?.startsWith(`${linkTurn}:ask:`) === true;
    if (asked !== undefined) {
      while (ourQuestion(before)) {
        before = rows.slice(0, before).findLastIndex(replied);
      }
    }
  }
  // A window that starts mid-chat holds no proof of where their ask began.
  if (before === -1 && rows.length >= sinceReplyRows) return { linkKey };
  const asked = rows
    .slice(before + 1, link)
    .filter(typedByThem)
    .map((row) => ownWordsOfBody(row.body))
    .filter((part) => part !== "");
  return { linkKey, asked: asked.length === 0 ? undefined : asked.join("\n") };
}

/**
 * What a link grants, or what a waiting call needs one to grant (MX2): the provider, the abilities
 * and which of their accounts there, by their own name for it.
 */
export interface LinkGrant {
  readonly provider: ConnectorProvider;
  readonly abilities: readonly ConnectorAbility[];
  readonly account?: string | undefined;
}

/** Whether a link that grants `link` covers a call that needs `need`: all of it, or nothing. */
function grantsAll(link: LinkGrant, need: LinkGrant) {
  return (
    link.provider === need.provider &&
    need.abilities.length > 0 &&
    need.abilities.every((ability) => link.abilities.includes(ability)) &&
    accountNameOf(link.account) === accountNameOf(need.account)
  );
}

interface WaitingCall {
  readonly words: string;
  readonly need: LinkGrant;
}

/** Calls waiting for a link this turn has yet to send, by turn: by digest, words and need. */
const waiting = new Map<string, Map<string, WaitingCall>>();
const turnsKept = 200;

const plainList = z.array(z.string());

/** Object keys in order, and a list of plain words in order too, so the same call is one digest. */
function canonical(value: JsonValue): JsonValue {
  const words = plainList.safeParse(value);
  if (words.success) return words.data.toSorted();
  if (Array.isArray(value)) return value.map(canonical);
  const object = jsonObjectSchema.safeParse(value);
  if (!object.success) return value;
  return Object.fromEntries(
    Object.entries(object.data)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, canonical(item)])
  );
}

/** A call's tool and input as one digest, its input as the JSON the framework froze. */
function digestOf(tool: string, input: JsonObject) {
  return createHash("sha256")
    .update(JSON.stringify([tool, canonical(input)]))
    .digest("hex")
    .slice(0, 32);
}

function tagOf(kind: "grant" | "grant_used", linkKey: string, digest: string) {
  return `${kind}:${createHash("sha256").update(`${linkKey}\n${digest}`).digest("hex").slice(0, 16)}`;
}

/**
 * A call that waits for a permission the link will ask for, with what it would do in our words and
 * what a link must grant for it. Called only once its own judge has shown the permission is the one
 * reason it cannot run (MX1). Nothing is written until the link lands.
 */
export function noteWaitingCall(
  auth: SessionAuth,
  tool: string,
  input: JsonObject | undefined,
  words: string,
  need: LinkGrant
) {
  const turn = turnAttributes(auth);
  if (!turn || input === undefined || words.trim() === "") return;
  const calls = waiting.get(turn.turnKey) ?? new Map<string, WaitingCall>();
  calls.set(digestOf(tool, input), { words: words.trim(), need });
  waiting.set(turn.turnKey, calls);
  if (waiting.size > turnsKept) {
    const oldest = waiting.keys().next().value;
    if (oldest !== undefined) waiting.delete(oldest);
  }
}

/**
 * The tags a turn that runs on an account that just came in carries (SXSY4-1): that provider, and
 * their name for the account there, so a link the turn sends for that account asks for nothing its
 * ask does not need (`sendConnectLink`). Another account of theirs there is another ask.
 */
export const resumedTag = "connect_resumed";
export const resumedAccountTag = "connect_resumed_account";

/** A turn's tag for one ability a tool of that turn found its account lacks (SXSY4-1). */
const neededTag = (provider: ConnectorProvider, ability: ConnectorAbility) =>
  `connect_needs:${provider}:${ability}`;

/**
 * What a tool of this turn found the person's account at a provider lacks, before or instead of
 * running: on the turn's own row, as closed codes (SXSY4-1). A turn that runs on an account that
 * just came in sends a second link for that provider only for these. Never thrown: a write that
 * fails leaves that turn sending no second link, which only ever asks for less.
 */
export async function noteNeededAbilities(
  auth: SessionAuth,
  provider: ConnectorProvider,
  abilities: readonly ConnectorAbility[]
) {
  const turn = turnAttributes(auth);
  if (!turn || abilities.length === 0) return;
  await recordTurnProgress(db, turn.turnKey, {
    tags: Object.fromEntries(
      abilities.map((ability) => [neededTag(provider, ability), "1"])
    ),
  }).catch((cause: unknown) => {
    logFailure("needed abilities", cause);
  });
}

/** Whether a tool of the turn whose tags these are found the account lacks this ability. */
export function neededOnTurn(
  tags: Readonly<Record<string, string>> | undefined,
  provider: ConnectorProvider,
  ability: ConnectorAbility
) {
  return tags?.[neededTag(provider, ability)] !== undefined;
}

/** The waiting calls of this turn that a link granting `link` covers, by digest (MX2). */
function grantedBy(turnKey: string, link: LinkGrant) {
  return [...(waiting.get(turnKey)?.entries() ?? [])].filter(([, call]) =>
    grantsAll(link, call.need)
  );
}

/** What this turn's link, which grants `link`, says it will do once allowed, or undefined. */
export function waitingLine(turnKey: string, link: LinkGrant) {
  const [first, ...more] = grantedBy(turnKey, link).map(
    ([, call]) => call.words
  );
  if (first === undefined) return undefined;
  const also = more.map((words) => ` I'll also ${words}.`).join("");
  return `Once you allow it, I'll ${first}.${also} Allowing it is your yes to that.`;
}

/**
 * The link that named them reached them: each waiting call it grants is bound to it on the record,
 * and no other (MX2). A write that fails binds nothing, so the call asks after the code, which only
 * ever asks more.
 */
export async function bindWaitingCalls(
  turnKey: string,
  linkKey: string,
  link: LinkGrant,
  conversationId?: string
) {
  const calls = grantedBy(turnKey, link);
  waiting.delete(turnKey);
  if (calls.length === 0) return;
  const tags = Object.fromEntries(
    calls.map(([digest]) => [tagOf("grant", linkKey, digest), "1"])
  );
  const bound = await recordTurnProgress(db, turnKey, { tags }).then(
    () => true,
    (cause: unknown) => {
      logFailure("grant binding", cause);
      return false;
    }
  );
  if (bound && conversationId !== undefined) {
    lastBound.set(conversationId, { linkKey, at: Date.now(), calls });
    if (lastBound.size > turnsKept) {
      const oldest = lastBound.keys().next().value;
      if (oldest !== undefined) lastBound.delete(oldest);
    }
  }
}

/**
 * The calls the last link of a conversation named and bound, by conversation, for a link sent
 * again (PW5): what it named, so the new one names it too.
 */
const lastBound = new Map<
  string,
  {
    readonly linkKey: string;
    readonly at: number;
    readonly calls: readonly (readonly [string, WaitingCall])[];
  }
>();

/** As long as a link opens (`connectLinkMinutes`): a call named longer ago is asked again. */
const carriedMs = 10 * 60_000;

/** How long the reading of what they said since the link may take. Past it, nothing is carried. */
const linkAgainMs = 1500;
const linkAgainCacheKey = "asks-for-link-again-v1";
/** The typed question itself, a contract the decision layer answers (PW7). */
const linkAgainArtifact = "question/grant.link-again";

/**
 * Whether everything they sent since the link `linkKey` only asks for that link again (PW7): the
 * cold check found the carry took the first link's call onto the next without reading what came
 * between, so "actually forget the draft, but send me the link again" still saved the draft on the
 * code, undoing MZ1's rule that anything but the code asks again. The state decides first: every
 * message since is theirs and holds words (a forward, a photo or a file is something else), and the
 * link is still in the window read. Then one typed question over their words and what the link
 * named, and only a clear yes carries; a late, failed or unsure reading carries nothing, so the
 * call asks once connected, as MZ1 has it.
 */
async function onlyAskedForTheLink(
  turn: TurnAttributes,
  linkKey: string,
  named: readonly string[]
) {
  const rows = await recentTranscript(
    db,
    turn.conversationId,
    sinceReplyRows
  ).catch(() => []);
  const link = rows.findLastIndex(
    (row) => row.direction === "out" && row.idempotencyKey === linkKey
  );
  if (link === -1) return false;
  const since = rows.slice(link + 1).filter((row) => row.direction === "in");
  if (since.length === 0) return false;
  const said: string[] = [];
  for (const row of since) {
    if (!typedByThem(row) || isForwardedBody(row.body)) return false;
    const words = [ownWordsOfBody(row.body), heardWordsOfBody(row.body)]
      .map((part) => part.trim())
      .filter((part) => part !== "")
      .join("\n");
    if (words === "") return false;
    said.push(words.slice(0, 500));
  }
  try {
    // A registry this process cannot read is a reading that failed, and the link is not sent again.
    const prompts = await turnPrompts(turn);
    const question = asDecideQuestion(prompts.question(linkAgainArtifact));
    const result = await productionComposition.stackFor(turn.market).llm.decide(
      {
        route: "triage",
        family: "message",
        channel: turn.channel,
        input: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: asUntrustedData(
                  JSON.stringify({
                    the_link_named: named.join("; ").slice(0, 1000),
                    their_messages: said.slice(-8),
                  })
                ),
              },
            ],
          },
        ],
        questions: [question],
        oneJudgment: [question],
        promptCacheKey: prompts.cacheKeyOf(linkAgainCacheKey, [
          linkAgainArtifact,
        ]),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(linkAgainMs),
        correlationHash: turn.subjectHash,
        trace: turn.traceId
          ? {
              traceId: turn.traceId,
              turnKey: turn.turnKey,
              artifactSet: prompts.set,
            }
          : undefined,
      }
    );
    return (
      settledAt(
        result.answers.find(({ id }) => id === asksForLinkAgainId),
        { yesFrom: quickThresholds.yes, noBelow: quickThresholds.no }
      ) === "yes"
    );
  } catch (cause) {
    logFailure("link asked again", cause);
    return false;
  }
}

/**
 * A link sent again, on "send the link again", names what the last one named (PW5). Before, a
 * link sent on a later turn had no call waiting on its own turn, so it named nothing and bound
 * nothing, and once they connected through it the draft the first link named asked its question
 * again. Only a call that link bound, that has not run on a code since, that this link grants all
 * of, within the time a link opens, only where this turn has nothing of its own waiting, and only
 * where everything they sent since the first link asks for the link again and nothing else (PW7):
 * it is noted on this turn with its words, so this link says them and binds it, and the words they
 * then OK are the same yes the first link asked. Anything else is left to ask, as before.
 *
 * What the last link bound is kept in this process's memory (`lastBound`), because its words name
 * a recipient, and the turn's tags on the record hold codes and no content. After a restart a link
 * sent again names nothing, and the call asks once connected, which only ever asks more.
 */
export async function carryWaitingCalls(turn: TurnAttributes, link: LinkGrant) {
  if (grantedBy(turn.turnKey, link).length > 0) return;
  const last = lastBound.get(turn.conversationId);
  if (last === undefined || Date.now() - last.at > carriedMs) return;
  const linkTurn = last.linkKey.slice(0, last.linkKey.indexOf(":reply:"));
  if (linkTurn === turn.turnKey) return;
  const tags = await readConversationTurn(db, linkTurn)
    .then((row) => row?.tags)
    .catch((cause: unknown) => {
      logFailure("grant carry", cause);
      return undefined;
    });
  if (tags === undefined) return;
  const open = last.calls.filter(
    ([digest, call]) =>
      tags[tagOf("grant", last.linkKey, digest)] !== undefined &&
      tags[tagOf("grant_used", last.linkKey, digest)] === undefined &&
      grantsAll(link, call.need)
  );
  if (open.length === 0) return;
  const named = open.map(([, call]) => call.words);
  if (!(await onlyAskedForTheLink(turn, last.linkKey, named))) return;
  const calls = waiting.get(turn.turnKey) ?? new Map<string, WaitingCall>();
  for (const [digest, call] of open) calls.set(digest, call);
  waiting.set(turn.turnKey, calls);
}

/**
 * Whether the code they typed back answers this very call: our last reply is a connect link that
 * named it, they have sent nothing since but the code, and it has not run on that answer before.
 * One conditional write on the link's own turn decides that last part (MX3): of two identical
 * calls in one step, the one whose write lands goes, and the other asks. A failed read is no answer.
 */
export async function answeredByGrant(
  auth: SessionAuth,
  tool: string,
  input: JsonObject | undefined,
  callId?: string
): Promise<boolean> {
  const turn = turnAttributes(auth);
  if (!turn || input === undefined) return false;
  try {
    const link = await connectLinkAnswered(turn);
    if (link === undefined) return false;
    const digest = digestOf(tool, input);
    const bound = tagOf("grant", link.linkKey, digest);
    const used = tagOf("grant_used", link.linkKey, digest);
    // The binding is on the link's own turn (`bindWaitingCalls`), so its use is marked there, in the
    // same row and the same write that checks it: the row's lock lets only one such write land.
    const claimed = await claimTurnTag(db, {
      turnKey: link.linkKey.slice(0, link.linkKey.indexOf(":reply:")),
      conversationId: turn.conversationId,
      holds: bound,
      claim: used,
      value: turn.turnKey,
    });
    if (!claimed) return false;
    auditLater({
      type: "approval.granted",
      actor: { kind: "user" },
      decision: "link_code",
      reasonCode: tool,
      target: { kind: "tool_call", id: callId ?? digest },
      dedupeKey: `grant:${callId ?? digest}`,
    });
    return true;
  } catch (cause) {
    logFailure("grant answer", cause);
    return false;
  }
}
