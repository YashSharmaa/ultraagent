/**
 * Their terms, enforced in code (ahead-email round 3, decisions AE40 to AE49). What they asked to
 * keep out of anything sent for them is read from their own words as a turn starts
 * (`noteKeepOutSaid`), and every send is read for it before they are asked and once more as it goes:
 *
 * - Before the card, `keptOutFirst` wraps a send's approval. A draft that holds a kept-out kind is
 *   turned back to the model to be written again, once; a second draft that still holds it is put
 *   to them saying so plainly. Every card it reads carries one "About you" line, from the whole
 *   message, not only the part the card shows.
 * - As it goes, `refuseKeptOut` (called by `asThirdPartyMessage`, and by the assistant address's
 *   own send) stops a send that holds a kept-out kind on positive proof that the card did not say.
 *
 * Their own value written out is proof; a kind found only on its look is confirmed by one typed
 * question, and a question that cannot be answered counts it as there, so it is said, never missed.
 * The round's other builders call `keptOutOfDraft` and `aboutYouFor` rather than this file's
 * insides (the chaser's draft, a chain's mail).
 */
import type { SessionAuth } from "eve/context";
import type { ApprovalPolicy } from "eve/tools/approval";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { keepOut as keepOutSettings } from "@config/settings";
import {
  aboutYouLine,
  activeKeepOut,
  detailsShared,
  fenceReason,
  keepOutCandidates,
  keepOutSaidIn,
  keepOutArtifact,
  keepOutQuestion,
  provenKeptOut,
  redraftReason,
  saysStanding,
  withKeepOut,
} from "@core/safety/keep-out";
import type {
  KeepOutCandidate,
  KeepOutCategory,
  OutgoingText,
  OwnDetails,
} from "@core/safety/keep-out";
import { settledAt } from "@core/turn/chance";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { quickThresholds } from "@core/turn/questions";
import { db } from "@db";
import { ownIdentifiersOf } from "@db/services/forgetting";
import { bodiesOfTurn } from "@db/services/messaging";
import {
  readKeepOut,
  readUserProfile,
  writeKeepOut,
} from "@db/services/user-profile";
import { accessScopeForUser } from "@shared/identity/access-scope";
import type { AccessScope } from "@shared/identity/access-scope";
import { scopeFromPrincipal } from "../principal-scope";
import { incognitoOn, turnAttributes } from "./attributes";
import { subjectHash } from "./subject";
import { currentTrace, logFailure } from "./trace";
import { turnPrompts } from "../registry/turn";

/** What one send is, for the check: its words, and whether it goes from their own mailbox. */
export interface CheckedSend extends OutgoingText {
  /** It goes from their own mailbox, so their address is on it. */
  readonly fromTheirAddress: boolean;
  /**
   * The line saying whose assistant wrote it, its signature or its sender's name names them;
   * `when_known` where that is their first name, if we have one.
   */
  readonly namesThem: boolean | "when_known";
}

/** A mail from their own mailbox, which carries their address and names them (AE42). */
export function ownMailboxSend(input: {
  readonly subject: string;
  readonly body: string;
}): CheckedSend {
  return {
    subject: input.subject,
    body: input.body,
    fromTheirAddress: true,
    namesThem: true,
  };
}

/** What the check found: the kinds that hold, those this send holds, and what of theirs it says. */
export interface KeepOutReading {
  readonly kept: readonly KeepOutCategory[];
  readonly found: readonly KeepOutCategory[];
  readonly line: string;
}

/** The account id a send is for, from a session, as `asThirdPartyMessage` takes it. */
function userOf(auth: SessionAuth) {
  const current = auth.current;
  if (current?.principalType !== "user") return undefined;
  try {
    return scopeFromPrincipal(current).userId.replace(/^better-auth:/u, "");
  } catch {
    return undefined;
  }
}

/** What is known of them, to find their own values, and the kinds they ruled out that hold now. */
async function termsOf(userId: string) {
  const scope = accessScopeForUser(`better-auth:${userId}`);
  const [rules, profile, ids] = await Promise.all([
    readKeepOut(scope),
    readUserProfile(scope),
    ownIdentifiersOf(db, { userId, workspaceId: scope.workspaceId }),
  ]);
  const own: OwnDetails = {
    phones: ids.phones,
    emails: ids.emails,
    mainEmail: profile.email ?? ids.emails[0],
    firstName: profile.firstName,
    lastName: profile.lastName,
    dateOfBirth: profile.dateOfBirth,
    addressLine1: profile.addressLine1,
    addressLine2: profile.addressLine2,
    city: profile.city,
    postalCode: profile.postalCode,
  };
  return {
    kept: activeKeepOut(rules, Date.now(), keepOutSettings.errandDays),
    own,
  };
}

const questionPrefix = "keeps_out_";

/**
 * Which of the kinds found only on their look are really there: one typed question each, in one
 * call. A clear no takes a kind off; a yes, an unsure answer, a late one or a failure keeps it,
 * so a kept-out kind is said rather than missed (fail closed).
 */
async function confirmed(
  candidates: readonly KeepOutCandidate[],
  where: { readonly market: string; readonly correlationHash: string }
): Promise<readonly KeepOutCategory[]> {
  const looks = candidates.filter((candidate) => candidate.proof === "pattern");
  if (looks.length === 0) return [];
  try {
    // The words are the turn's view of the registry, where this send is part of one, so the check
    // reads the version the rest of its turn does (decision PRG87): one this process cannot read
    // fails as the call does, and every kind is kept (decision PRG80).
    const trace = currentTrace();
    const prompts = await turnPrompts({
      turnKey: trace?.turnKey,
      market: where.market,
      population: trace?.population,
    });
    const questions = looks.map((candidate) =>
      keepOutQuestion(prompts, candidate.category, "found")
    );
    const result = await productionComposition
      .stackFor(where.market)
      .llm.decide(
        {
          route: "triage",
          family: "judge",
          input: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: `outgoing:\n${looks.map((candidate) => candidate.excerpt).join("\n---\n")}`,
                },
              ],
            },
          ],
          questions,
          oneJudgment: questions,
          promptCacheKey: prompts.cacheKeyOf("keeps-out-v1", [
            keepOutArtifact.found,
          ]),
        },
        {
          market: where.market,
          signal: AbortSignal.timeout(keepOutSettings.confirmMs),
          correlationHash: where.correlationHash,
        }
      );
    return looks
      .filter(
        (candidate) =>
          settledAt(
            result.answers.find(
              ({ id }) => id === `${questionPrefix}${candidate.category}`
            ),
            { yesFrom: quickThresholds.yes, noBelow: quickThresholds.no }
          ) !== "no"
      )
      .map((candidate) => candidate.category);
  } catch (cause) {
    logFailure("keep-out reading", cause);
    return looks.map((candidate) => candidate.category);
  }
}

/**
 * What one send holds of the kinds they ruled out, and its "About you" line. Exact finds stand on
 * their own; the rest go to the typed question. A read of their terms that fails throws.
 */
async function readKeptOut(input: {
  readonly userId: string;
  readonly market: string;
  readonly send: CheckedSend;
}): Promise<KeepOutReading> {
  const { kept, own } = await termsOf(input.userId);
  const candidates = keepOutCandidates({
    outgoing: input.send,
    categories: kept,
    own,
  });
  const exact = new Set(
    candidates
      .filter((candidate) => candidate.proof === "exact")
      .map((candidate) => candidate.category)
  );
  const looked = await confirmed(candidates, {
    market: input.market,
    correlationHash: subjectHash("keep-out", input.userId),
  });
  const found = kept.filter(
    (category) => exact.has(category) || looked.includes(category)
  );
  return {
    kept,
    found,
    line: aboutYouLine({
      shared: detailsShared({
        outgoing: input.send,
        own,
        fromTheirAddress: input.send.fromTheirAddress,
        namesThem:
          input.send.namesThem === "when_known"
            ? Boolean(own.firstName)
            : input.send.namesThem,
      }),
      kept,
      found,
      copy: controlPlane.copy.thirdPartyAsk,
    }),
  };
}

/**
 * For a draft our own code wrote (a chaser's): true where it holds a kind they ruled out, so it is
 * not offered at all and the message asks whether they want one instead. A read that fails holds
 * it back too: a chaser can wait, a kept-out detail cannot be taken back.
 */
export async function keptOutOfDraft(input: {
  readonly userId: string;
  readonly market: string;
  readonly text: string;
  readonly subject?: string | undefined;
}) {
  try {
    const reading = await readKeptOut({
      userId: input.userId,
      market: input.market,
      send: {
        subject: input.subject,
        body: input.text,
        fromTheirAddress: true,
        namesThem: false,
      },
    });
    return reading.found.length > 0;
  } catch (cause) {
    logFailure("keep-out draft", cause);
    return true;
  }
}

/** The "About you" line for a card our own code builds, or nothing where it could not be read. */
export async function aboutYouFor(input: {
  readonly userId: string;
  readonly market: string;
  readonly send: CheckedSend;
}) {
  try {
    return await readKeptOut(input);
  } catch (cause) {
    logFailure("keep-out card", cause);
    return undefined;
  }
}

// What they said -----------------------------------------------------------------------------------

/**
 * Their terms, read from their own words as a turn starts (AE40): no model tool, so nothing is
 * added to every turn's room. Their message only (never a forward, a quote or what we read); the
 * words only pre-filter, and one typed question confirms each kind. A kind to keep out is kept on
 * a yes, an unsure or a failed answer (it only ever asks more); a kind is let go only on a clear
 * yes, so nothing planted or misread takes their rule away. Nothing is kept in incognito.
 */
export async function noteKeepOutSaid(input: {
  readonly auth: SessionAuth;
  readonly scope: AccessScope;
}) {
  const turn = turnAttributes(input.auth);
  if (turn === undefined || incognitoOn(input.auth)) return;
  const words = (await bodiesOfTurn(db, turn.turnKey))
    .map(ownWordsOfBody)
    .join("\n");
  const said = keepOutSaidIn(words);
  if (said.add.length === 0 && said.lift.length === 0) return;
  // The words are the turn's view of the registry: one this process cannot read fails as the call
  // does, so a kind asked to be kept out is kept, and none is let go (decision PRG80).
  const answers = await turnPrompts(turn)
    .then((prompts) => {
      const questions = [
        ...said.add.map((category) =>
          keepOutQuestion(prompts, category, "keep")
        ),
        ...said.lift.map((category) =>
          keepOutQuestion(prompts, category, "lift")
        ),
      ];
      return productionComposition.stackFor(turn.market).llm.decide(
        {
          route: "triage",
          family: "message",
          channel: turn.channel,
          input: [{ role: "user", content: [{ type: "text", text: words }] }],
          questions,
          oneJudgment: questions,
          promptCacheKey: prompts.cacheKeyOf("keep-out-said-v1", [
            keepOutArtifact.keep,
            keepOutArtifact.lift,
          ]),
        },
        {
          market: turn.market,
          signal: AbortSignal.timeout(keepOutSettings.confirmMs),
          correlationHash: turn.subjectHash,
        }
      );
    })
    .then((result) => result.answers)
    .catch((cause: unknown) => {
      logFailure("keep-out said", cause);
      return [];
    });
  const reading = (id: string) =>
    settledAt(
      answers.find((answer) => answer.id === id),
      { yesFrom: quickThresholds.yes, noBelow: quickThresholds.no }
    );
  const add = said.add.filter(
    (category) => reading(`asks_keep_out_${category}`) !== "no"
  );
  const lift = said.lift.filter(
    (category) => reading(`lifts_keep_out_${category}`) === "yes"
  );
  if (add.length === 0 && lift.length === 0) return;
  const rules = withKeepOut(await readKeepOut(input.scope), {
    add,
    lift,
    standing: saysStanding(words),
    now: Date.now(),
    errandDays: keepOutSettings.errandDays,
  });
  await writeKeepOut(input.scope, rules);
}

// Before the card -----------------------------------------------------------------------------------

/** How many cards' lines are held between the check and the question, as `whyHeld` holds its own. */
const heldLimit = 500;
/** The card's line for each call, from the check to its question. */
const cardLines = new Map<string, string>();
/** The kinds each call's card said plainly, from the check to its send. */
const saidPlainly = new Map<string, readonly KeepOutCategory[]>();
/** When a draft holding a kind was last turned back, by account and kind. */
const turnedBack = new Map<string, number>();

function held<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  const oldest = map.keys().next().value;
  if (map.size > heldLimit && oldest !== undefined) map.delete(oldest);
}

/** The kinds a call's card said plainly, for its send's last fence. None where it said none. */
export function keptOutShown(callId: string): readonly KeepOutCategory[] {
  return saidPlainly.get(callId) ?? [];
}

/**
 * A send's approval with their terms read first (AE42). Where the draft holds a kind they ruled
 * out, the first time it is turned back with what to do (written again without it, or they are
 * asked plainly), and a later draft that still holds it asks them, its card saying so. Every card
 * it reads gets the "About you" line. A check that fails leaves the approval as it was: the last
 * fence still holds the send on positive proof.
 */
interface AskingPolicy<TInput> {
  readonly request: ApprovalPolicy<TInput>;
  readonly probe?: ApprovalPolicy<TInput> | undefined;
  readonly prompt: (call: {
    readonly callId: string;
    readonly input: TInput;
  }) => string;
}

export function keptOutFirst<TInput, TPolicy extends AskingPolicy<TInput>>(
  policy: TPolicy & AskingPolicy<TInput>,
  sendOf: (input: NoInfer<TInput>) => CheckedSend
): NoInfer<TPolicy> {
  const read = async (
    auth: SessionAuth,
    toolInput: TInput | undefined
  ): Promise<KeepOutReading | undefined> => {
    const userId = userOf(auth);
    if (userId === undefined || toolInput === undefined) return undefined;
    const market = turnAttributes(auth)?.market;
    if (market === undefined) return undefined;
    return readKeptOut({ userId, market, send: sendOf(toolInput) }).catch(
      (cause: unknown) => {
        logFailure("keep-out check", cause);
        return undefined;
      }
    );
  };
  const request: ApprovalPolicy<TInput> = async (call) => {
    const reading = await read(call.session.auth, call.toolInput);
    if (reading === undefined) return policy.request(call);
    const { callId } = call;
    if (reading.found.length > 0) {
      const userId = userOf(call.session.auth) ?? "";
      const now = Date.now();
      const fresh = reading.found.filter((category) => {
        const at = turnedBack.get(`${userId}:${category}`);
        return at === undefined || now - at > keepOutSettings.redraftWindowMs;
      });
      if (fresh.length > 0) {
        for (const category of reading.found) {
          held(turnedBack, `${userId}:${category}`, now);
        }
        return {
          type: "denied" as const,
          reason: redraftReason(reading.found),
        };
      }
    }
    held(cardLines, callId, reading.line);
    if (reading.found.length > 0) held(saidPlainly, callId, reading.found);
    const verdict = await policy.request(call);
    // A kept-out kind goes only on a yes to a card that says so, whatever else would let it go.
    return reading.found.length > 0 && verdict === "not-applicable"
      ? "user-approval"
      : verdict;
  };
  const probe: ApprovalPolicy<TInput> | undefined =
    policy.probe === undefined
      ? undefined
      : async (call) => {
          const reading = await read(call.session.auth, call.toolInput);
          // A link never carries a yes to a kept-out kind: once connected, the card asks.
          if (reading !== undefined && reading.found.length > 0) {
            return "user-approval";
          }
          return policy.probe?.(call) ?? "not-applicable";
        };
  return {
    ...policy,
    request,
    probe,
    prompt: (call) => {
      const line = cardLines.get(call.callId);
      cardLines.delete(call.callId);
      const asked = policy.prompt(call);
      return line === undefined ? asked : `${asked}\n\n${line}`;
    },
  };
}

// As it goes ------------------------------------------------------------------------------------

/** A send the last fence stopped: it holds a kept-out kind the card did not say (AE45). */
export class KeptOutError extends Error {
  readonly found: readonly KeepOutCategory[];

  constructor(found: readonly KeepOutCategory[]) {
    super(fenceReason(found));
    this.name = "KeptOutError";
    this.found = found;
  }
}

/**
 * The last fence could not read what they asked to keep out, so the send was held (SAF33, F6): an
 * unread record may hold a send, never let one go. Not a `KeptOutError`, which says the send holds
 * a kind they ruled out: nothing here says it does.
 */
export class KeptOutUnreadError extends Error {
  constructor() {
    super(
      "Nothing was sent: what they asked to keep out of messages could not be read just now, so it was held. Say so plainly, and offer to try again."
    );
    this.name = "KeptOutUnreadError";
  }
}

/**
 * The last fence: a send that holds, on positive proof, a kind they ruled out that its card did not
 * say plainly does not go. Proof only, so it never waits on a model. A read of their terms that
 * fails holds the send (`KeptOutUnreadError`, SAF33): the card's check was made against what could
 * be read then, and whether anything has been ruled out since cannot be shown, so nothing goes.
 */
export async function refuseKeptOut(input: {
  readonly userId: string;
  readonly outgoing: OutgoingText;
  /** The kinds its card said plainly, which they said yes to. */
  readonly shown?: readonly KeepOutCategory[] | undefined;
}) {
  const terms = await termsOf(input.userId).catch((cause: unknown) => {
    logFailure("keep-out fence", cause);
    throw new KeptOutUnreadError();
  });
  if (terms.kept.length === 0) return;
  const shown = input.shown ?? [];
  const found = provenKeptOut({
    outgoing: input.outgoing,
    categories: terms.kept,
    own: terms.own,
  }).filter((category) => !shown.includes(category));
  if (found.length > 0) throw new KeptOutError(found);
}

/** What a send tool returns when the fence stopped it: on the ledger as `send.blocked`, `kept_out`. */
export function keptOutStop(error: KeptOutError | KeptOutUnreadError) {
  return {
    sent: false as const,
    reason: "kept_out" as const,
    note: error.message,
  };
}

/** A send's framing, or the stop the fence made, for a tool to return as it is. */
export async function unlessKeptOut<T>(
  make: () => Promise<T>
): Promise<T | ReturnType<typeof keptOutStop>> {
  try {
    return await make();
  } catch (error) {
    if (error instanceof KeptOutError || error instanceof KeptOutUnreadError) {
      return keptOutStop(error);
    }
    throw error;
  }
}

const keptOutStopSchema = z.looseObject({
  sent: z.literal(false),
  reason: z.literal("kept_out"),
});

/** Whether a framing is the fence's stop. */
export function isKeptOutStop(
  value: unknown
): value is ReturnType<typeof keptOutStop> {
  return keptOutStopSchema.safeParse(value).success;
}
