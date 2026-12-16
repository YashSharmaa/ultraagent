import { z } from "zod";
import type {
  ChannelId,
  DecideFamily,
  JsonObject,
  JsonValue,
  LlmRoute,
  LlmRouteSpec,
  PortId,
} from "../control-plane/types";
import type { ToolCallFault } from "../telemetry/turn-tools";
import type { BubbleCap, ReplyAllowance } from "../turn/style-guard";
import { PortError } from "./common";
import type { Ctl } from "./common";
import type { RegisteredText } from "./registered-text";

/** How closely a vision model looks at a picture: a cheap glance, or every detail (MVQ4). */
export type ImageDetail = "low" | "high";

const detailMark = /\.detail-(low|high)\.[a-z0-9]+$/u;

/**
 * A picture's detail carried in its file name, "still.detail-high.jpg", where the framework's part
 * has no field of its own for it (a tool's picture, MVQ4). An adapter that knows detail reads it
 * back with `detailOfName`; any other sees a file name.
 */
export function nameWithDetail(
  stem: string,
  extension: string,
  detail: ImageDetail
) {
  return `${stem}.detail-${detail}.${extension}`;
}

export function detailOfName(
  name: string | undefined
): ImageDetail | undefined {
  const found = name === undefined ? undefined : detailMark.exec(name)?.[1];
  return found === "low" || found === "high" ? found : undefined;
}

export type LlmContentPart =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "image";
      readonly mediaType: string;
      readonly bytes: Uint8Array;
      /** How closely a vision model looks (decision MVQ4). Left out, the vendor decides. */
      readonly detail?: ImageDetail | undefined;
    }
  | {
      readonly type: "file";
      readonly mediaType: string;
      readonly name: string;
      readonly bytes: Uint8Array;
    };

/**
 * One part of a system message: words out of the prompt registry and nothing else (batch 2, decision
 * PRG40). A plain string does not compile here, so every system text a model reads has an artifact;
 * a person's words stay strings, in user, assistant and tool messages.
 */
export interface LlmSystemPart {
  readonly type: "text";
  readonly text: RegisteredText;
}

export type LlmMessage =
  | {
      readonly role: "system";
      readonly content: readonly LlmSystemPart[];
    }
  | {
      readonly role: "user" | "assistant";
      readonly content: readonly LlmContentPart[];
    }
  | {
      readonly role: "tool";
      readonly toolCallId: string;
      readonly content: readonly LlmContentPart[];
    };

export interface LlmTool {
  readonly name: string;
  /**
   * What the tool is for, as the model reads it: words out of the prompt registry and nothing else
   * (the registry release's fix, decision PRG214; design 5.1), so a tool described in code does not
   * compile on `complete()`, and the gate refuses one that came round the type. The adapter puts
   * `registeredWords` of it on the wire.
   */
  readonly description: RegisteredText;
  /** JSON Schema. Keep user data out of it: schemas are system data at every vendor. */
  readonly parameters: JsonObject;
  /** Fire and forget: the model does not wait on the result before writing text. */
  readonly async?: boolean;
}

export interface LlmToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: JsonValue;
}

export interface LlmUsage {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
}

/** One option of a choice, its words of type `Words`: registered text, or its words on the wire. */
export interface OptionOf<Words> {
  readonly value: string;
  readonly description?: Words | undefined;
}

export type DecideOption = OptionOf<RegisteredText>;

/** A quick question's shape, its words of type `Words`. */
export type QuestionOf<Words> =
  | {
      readonly id: string;
      readonly kind: "choice";
      readonly prompt: Words;
      readonly options: readonly OptionOf<Words>[];
    }
  | {
      readonly id: string;
      readonly kind: "predicate";
      readonly prompt: Words;
      /** What counts as a yes, for a vendor that reads this apart from the question. */
      readonly whenTrue?: Words | undefined;
      /** What counts as a no, as a situation and not as "not that". */
      readonly whenFalse?: Words | undefined;
    }
  | {
      readonly id: string;
      readonly kind: "score";
      readonly prompt: Words;
      /** Each level as a situation that makes sense read alone, lowest first. */
      readonly levels: readonly Words[];
    };

/**
 * One question for fast classification: pick an option, answer yes or no, or place on a scale.
 * Every word a model reads in it is `RegisteredText`, filled from the prompt registry's view, so a
 * question written in code as a string does not compile (registry design 5.1, decision PRG81). An
 * adapter puts `.text` on the wire, or reads the whole question through `questionWords`.
 */
export type DecideQuestion = QuestionOf<RegisteredText>;

/** A question as words on the wire: what each registered text says, and nothing of its version. */
export type QuestionWords = QuestionOf<string>;

/**
 * The words of a question as an adapter sends them: each registered text's `.text`, in the same
 * fields and order, with a field left out where the question leaves it out. Pure.
 */
export function questionWords(question: DecideQuestion): QuestionWords {
  if (question.kind === "choice") {
    return {
      id: question.id,
      kind: "choice",
      prompt: question.prompt.text,
      options: question.options.map((option) => ({
        value: option.value,
        description: option.description?.text,
      })),
    };
  }
  if (question.kind === "score") {
    return {
      id: question.id,
      kind: "score",
      prompt: question.prompt.text,
      levels: question.levels.map((level) => level.text),
    };
  }
  return {
    id: question.id,
    kind: "predicate",
    prompt: question.prompt.text,
    whenTrue: question.whenTrue?.text,
    whenFalse: question.whenFalse?.text,
  };
}

export interface DecideRequest {
  readonly route: LlmRoute;
  /** The evidence: recent conversation, oldest first. */
  readonly input: readonly LlmMessage[];
  readonly questions: readonly DecideQuestion[];
  /**
   * The same judgments, one to a question, for a vendor measured on them and not on `questions`.
   * A vendor that takes this says so on the result, and its answers are read by those rules.
   */
  readonly oneJudgment?: readonly DecideQuestion[] | undefined;
  /** Which family these are, and so who answers them in this market. See the config. */
  readonly family?: DecideFamily | undefined;
  /**
   * Nothing here came from a person, which only a caller that built it can know. Left out, it
   * holds their words, and policy keeps those off a vendor with no limit on what it keeps.
   */
  readonly holdsNoPersonWords?: true | undefined;
  /** Stable per question set, never per person. Groups the cached prefix. */
  readonly promptCacheKey?: string | undefined;
  /** The channel this is for, so its toggle and rules apply. */
  readonly channel?: ChannelId | undefined;
  /**
   * This only reads a message for whether someone may be in danger. A person's spend ceiling does
   * not stop it, because a referral should not depend on what they have used up. It costs about a
   * hundredth of a cent, and only something that could matter gets it there.
   */
  readonly forSafety?: true | undefined;
  /**
   * This is part of work that had its money put aside before it started, and it costs a fraction
   * of a cent. A ceiling reached since then does not stop it, because the other thing to do is to
   * hand a person something nobody checked.
   */
  readonly alreadyPaidFor?: true | undefined;
}

export interface DecideAnswer {
  readonly id: string;
  readonly value: string | boolean;
  /** Present when the vendor reports confidence, for thresholds such as a reaction. */
  readonly probability?: number | undefined;
  /** How likely each option was, for a vendor that says, so a close second can be seen. */
  readonly options?: Readonly<Record<string, number>> | undefined;
  /** On a scale, where between the levels this falls. */
  readonly score?: number | undefined;
  /** The vendor would not answer this one, which is something to know about what it read. */
  readonly refused?: true | undefined;
}

export interface DecideResult {
  readonly answers: readonly DecideAnswer[];
  readonly usage: LlmUsage;
  /** The model that answered, where a vendor says, which can differ from the one asked for. */
  readonly model?: string | undefined;
  /** It took `oneJudgment`, so these answers mean what those questions mean. */
  readonly asked?: "one_judgment" | undefined;
  /**
   * The adapter on the chain that answered, as the gate's port sets it: a reading whose yes counts
   * only from an arm measured for it says which arm that was (decision OA20). Left out by an
   * adapter itself, and so read as no arm in particular.
   */
  readonly answeredBy?: string | undefined;
}

export interface CompleteRequest {
  readonly route: LlmRoute;
  readonly messages: readonly LlmMessage[];
  readonly tools?: readonly LlmTool[];
  readonly maxOutputTokens?: number | undefined;
  /**
   * The effort this one call thinks at, in place of its route's, on every model the call reaches:
   * the route's next ones, the adapter behind it and a re-run with tools. A cap counts the thinking
   * (AB4), so a caller whose cap was sized for a call that does not think names `none`, and a
   * route that comes to think never spends that room (SXS4-6). It replaces only an effort the route
   * states, as a depth turn's verbosity raises only a route that sends one (W37); a model that
   * refuses it is reported as a `TierDegradation`, as the route's own is. Left out, the route's.
   */
  readonly reasoning?: LlmRouteSpec["reasoning"];
  /** Declared features this call uses. The gate checks each against the market. */
  readonly features?: readonly string[];
  /**
   * A group's turn, whose words other people in the room wrote: it never reaches the adapters an
   * internal-only stack names for a route of its own (BV1), on a one-off call as on a binding (MFA5).
   * Left out, the call is read as a group's: only `false` lets it reach them (MFV3).
   */
  readonly inGroup?: boolean | undefined;
  /**
   * Set by the gate alone: another adapter stands behind this one on the route, so a long wait the
   * vendor asks for is not sat out (ORV1) and a route that says so gives up sooner (MFV2).
   */
  readonly behindIt?: boolean | undefined;
}

export interface CompleteResult {
  readonly text: string;
  readonly toolCalls: readonly LlmToolCall[];
  readonly finishReason: "stop" | "tool_calls" | "length" | "refused" | "error";
  readonly usage: LlmUsage;
}

/**
 * The words of a one-off call that ended on its own, or undefined. A call cut at its cap, refused,
 * or ended any other way holds only part of what it was asked to write, and the cap counts the
 * thinking (AB4), so one that thought past its room ends cut, perhaps with no words at all: a
 * caller that sends or keeps the words never takes a part of them (SXS4-7).
 */
export function finishedText(result: CompleteResult): string | undefined {
  return result.finishReason === "stop" ? result.text : undefined;
}

/**
 * What a model answers on a route with tools off when the request needs action.
 * The runtime model re-runs that request with tools on, so a caller never sees it.
 */
export const workSentinel = "[[work]]";

/**
 * Why a call with tools off was handed over to a run with them, in closed terms (SP-T): it wrote
 * the work sentinel, it said it kept something, or it said it cannot make, send or do something.
 * The same three as a sentinel try's ledger row (`CallUsage.sentinel`).
 */
export const sentinelKinds = ["work", "kept", "cannot"] as const;
export type SentinelKind = (typeof sentinelKinds)[number];

const sentinelSource = String.raw`\[\[\s*work\s*\]\]`;
const decoration = String.raw`[\s"'\x60.,!*_]*`;
/** One pair of brackets counts only when it is the whole reply, as in "[work]". */
const aloneInBrackets = new RegExp(
  String.raw`^${decoration}\[\s*work\s*\]${decoration}$`,
  "iu"
);
/** How far the end of some text could still be a sentinel being written. */
const partialSentinel =
  /^\[(?:\[?\s*(?:w(?:o(?:r(?:k\s*(?:\]\]?)?)?)?)?)?)?$/iu;

/** Models write this with spaces, in capitals, in quotes. Each still means "tools". */
export function containsWorkSentinel(text: string) {
  return (
    new RegExp(sentinelSource, "iu").test(text) || aloneInBrackets.test(text)
  );
}

/** The text with every form of the sentinel taken out, for the last guard before a person. */
export function stripWorkSentinel(text: string) {
  if (aloneInBrackets.test(text)) return "";
  return text.replaceAll(new RegExp(sentinelSource, "giu"), "");
}

/**
 * How many characters at the end of this text could still grow into a sentinel. A
 * streaming filter holds these back until it knows.
 */
export function sentinelTailLength(text: string) {
  const start = text.lastIndexOf("[");
  if (start === -1) return 0;
  const from = text[start - 1] === "[" ? start - 1 : start;
  return partialSentinel.test(text.slice(from)) ? text.length - from : 0;
}

/**
 * Added to a reply the vendor cut off for length, so the last guard knows there is
 * more and says so. It is never sent.
 */
export const truncationMarker = "[[cut]]";

/** Could this text, so far, turn out to be nothing but the sentinel? */
export function couldBeOnlySentinel(text: string) {
  const residue = stripWorkSentinel(text).replaceAll(
    new RegExp(decoration, "gu"),
    ""
  );
  return residue === "" || partialSentinel.test(residue);
}

/**
 * A setting a route asks for that this vendor or model cannot honour. It goes out as
 * `sent` instead, and it is reported each time, because a setting that quietly vanishes
 * is how a reply got slower and longer here with nothing to show why. A prompt cache key is
 * said as `set`, never as the key (decision ORA6).
 */
export interface TierDegradation {
  readonly setting:
    | "reasoning"
    | "verbosity"
    | "serviceTier"
    | "toolChoice"
    | "promptCacheKey"
    // The route's own model could not answer, and its fallback did (decision BM3).
    | "model";
  readonly asked: string;
  readonly sent: string;
}

/**
 * What a turn may learn about its own model calls: timing and closed-set tags,
 * never content. Adapters report these as they happen and ignore observer errors.
 */
export type ModelObservation =
  | {
      readonly type: "request" | "first_text";
      readonly at: number;
      readonly modelId: string;
    }
  | {
      readonly type: "finished";
      readonly at: number;
      readonly modelId: string;
      /** How much of the context window this call used, when the vendor says. */
      readonly inputTokens?: number | undefined;
      /**
       * About how many of those were not the conversation: the system text and the tool list the
       * call carried, at about four bytes a token, as the framework counts (decision XD5).
       */
      readonly fixedTokens?: number | undefined;
      /**
       * About how many tokens of tool list the framework handed over that the route left off the
       * wire (IC1): the framework still counts them against its own limit.
       */
      readonly unsentToolTokens?: number | undefined;
      /**
       * The tools this call let the model call, by our own names and never what any was given
       * (TOOL-TURN-COUNTS, decision CS5). None on a tools-off route.
       */
      readonly toolsOffered?: readonly string[] | undefined;
    }
  | {
      /**
       * C1 step 1's shadow mark (decision BOB2): a held reply's text first holds a settled first
       * bubble that is not the work sentinel and claims nothing kept, impossible or done. A time,
       * never words, once an attempt, and never on a summary or a re-run. Reported only where the
       * request asked for it (`firstBubble`).
       */
      readonly type: "first_bubble_settled";
      readonly at: number;
      readonly modelId: string;
      /**
       * Where the request asked for it (`firstBubble.release`, C1 step 2): how many characters of
       * the reply went to the framework at once, the bubble's length, or 0 where the route's own
       * output guard held them back (a number, a sentinel's start), so nothing went early. A count
       * and never words. Left out where nothing was asked to go early.
       */
      readonly released?: number | undefined;
    }
  | {
      /**
       * C1 step 2: a held reply's first bubble went to the framework early, and the reply ended at
       * it: what followed could neither follow the bubble nor carry on from it with tools (decisions
       * BOB12, BOV3). Nothing is said twice: the reply is never run again.
       */
      readonly type: "first_bubble_cut";
      readonly at: number;
      readonly modelId: string;
      readonly reason: FirstBubbleCut;
    }
  | {
      /**
       * A tool call the model wrote that the framework answers itself with an error, and that no
       * hook ever sees as a call: a name this call did not offer, or input that does not fit
       * (`toolCallFaultOf`). Read off the route model's own stream (TOOL-TURN-COUNTS, CS5).
       */
      readonly type: "tool_call_fault";
      readonly at: number;
      readonly modelId: string;
      readonly fault: ToolCallFault;
    }
  | {
      /** A tool call the gate refused because this call does not hold it (`llm.tool_not_granted`). */
      readonly type: "tool_not_granted";
      readonly at: number;
      readonly modelId: string;
    }
  | {
      readonly type: "retry" | "failover" | "hedge";
      readonly at: number;
      readonly modelId: string;
      readonly reason: string;
    }
  | {
      /**
       * The vendor says what it was sent is wrong, which no retry will fix. A session that
       * resends its files on every call would hit this on each one from here on.
       */
      readonly type: "vendor_refused";
      readonly at: number;
      readonly modelId: string;
    }
  | {
      /** The vendor says this account has no credit, or a key it no longer takes. */
      readonly type: "account_failed";
      readonly at: number;
      readonly modelId: string;
      /** Which kind, where the route read it (BAL2). */
      readonly kind?: AccountFailureKind | undefined;
    }
  | {
      readonly type: "rerun_with_tools";
      readonly at: number;
      readonly modelId: string;
      /**
       * What handed the call over (SP-T, decision SPB3), by a closed code: the work sentinel, or a
       * tools-off reply that says it kept something or that it cannot do something where the re-run
       * has tools. Left out where a hand-over did not say, which the turn's row reads as unknown.
       */
      readonly sentinel?: SentinelKind | undefined;
    }
  | {
      /** The market's policy refused this call before it reached the vendor. */
      readonly type: "refused_by_policy";
      readonly at: number;
      readonly modelId: string;
      readonly feature: string;
    }
  | ({
      /** This call went out with less than its route asked for. */
      readonly type: "tier_degraded";
      readonly at: number;
      readonly modelId: string;
    } & TierDegradation);

/**
 * A tool the vendor runs itself. `servedBy` is the adapter whose declaration covers
 * what it does with the data. One with no adapter behind it is not offered.
 */
export interface HostedToolUse {
  readonly name: string;
  readonly servedBy?: string;
  readonly port?: PortId;
}

/** What one model call is about to use, in neutral terms. Sizes and names, no content. */
export interface ModelCallInspection {
  readonly features: readonly string[];
  readonly hostedTools: readonly HostedToolUse[];
  readonly tools: readonly string[];
  /**
   * The texts the call carries in the places the code's words stand, for the prompt registry's
   * gate (design 5.3, decision PRG22): how many system parts (the agent's instructions, and what
   * else the framework puts there), and which function tools carry a description. A count and
   * names, never a word. A framework call carries each as a string, never as registered text.
   */
  readonly codeTexts: {
    readonly system: number;
    readonly describedTools: readonly string[];
    /**
     * The keyed digest of each paragraph of each user-role text on a call whose session no person
     * writes into (a task's worker, a scheduled run, a subagent's: `RuntimeModelRequest.noPerson`),
     * each one a message our code sent it, the registry's words or a model's or a tool's handed on
     * (registry batch 7, decision PRG225), under the gate's key (`ledgerDigest`, PRG266), so the gate
     * counts only those its ledger lacks: a text the door never handed the session (registry batch
     * 7b, decision PRG246; by paragraph since its cold check, PRG257). A digest is no word.
     */
    readonly session: readonly string[];
    /**
     * The same, on a person's own session, for every user-role text the call carries: the door's
     * notes, their words as they came in, every earlier turn and whatever `history` seeded among
     * them, which the door handed it, their words among them (PRG257): a text a forged type carried
     * into any turn of theirs, an earlier one included, is counted too (the fix round's cold check,
     * c15; PRG265). None on a session no person writes into.
     */
    readonly person: readonly string[];
  };
}

export interface ModelCallAdmission {
  /** Refused outright. A person's newest message using one of these stops the call. */
  readonly deniedFeatures: readonly string[];
  /** Taken out of the request. The model never learns these exist. */
  readonly droppedTools: readonly string[];
  /**
   * The only tools this call may call, the rest still described on the wire where the vendor can
   * say so (`stepTools`, decision LQC4). Left out, any it holds.
   */
  readonly callableTools?: readonly string[] | undefined;
  /** This whole call is refused, for a reason that has nothing to do with what it holds. */
  readonly refusal?: "spend_ceiling" | undefined;
}

/**
 * Asked before each model call, because the tools and files on a call are not known
 * when a model is bound to a route. Set by the gate, and only the gate decides.
 */
export type ModelCallGate = (
  call: ModelCallInspection
) => Promise<ModelCallAdmission>;

/** A tool a model has just asked for, with no word of what it asked. */
export interface ToolCallInspection {
  readonly toolName: string;
  readonly toolCallId: string;
}

/**
 * Asked before a tool call a model made is handed to the framework. Throwing stops the call
 * from ever being run, which is the one place every tool passes through.
 */
export type ToolCallGate = (call: ToolCallInspection) => Promise<void>;

export interface RuntimeModelRequest {
  readonly route: LlmRoute;
  /** Stable per prompt version, never per session: a new session should still hit the cache. */
  readonly promptCacheKey?: string | undefined;
  readonly observe?: ((observation: ModelObservation) => void) | undefined;
  /**
   * Told the moment an attempt on this binding has its first output, before any of it is let go:
   * a reply held to its end and a summary's included, which say nothing to `observe` until they are
   * whole. A market's chain gives each adapter a window for its first output and never for the
   * whole of an answer, so it stops that adapter's clock here (decision BV2).
   */
  readonly outputStarted?: (() => void) | undefined;
  /** The channel this turn is on, so its toggle and rules apply to the model too. */
  readonly channel?: ChannelId | undefined;
  /**
   * A group chat's turn, where the whole room reads the reply and what others wrote rides in it
   * (GR3, GR4). The founders' internal-only stack keeps its own route adapters for their chats
   * alone, so a group's calls run on the stack's own adapters (decision BV1).
   */
  readonly inGroup?: boolean | undefined;
  readonly admitCall?: ModelCallGate | undefined;
  readonly admitToolCall?: ToolCallGate | undefined;
  /**
   * This call's session is one no person writes into: a task's worker, a scheduled run, a
   * subagent's. Every user-role text on it is a message our code sent the session, so the route
   * reports each one's digest (`codeTexts.session`, registry batch 7, PRG225) and the gate counts
   * each the ledger at the model's door lacks (registry batch 7b, PRG246). On a person's session
   * the route reports every user-role text it carries (`codeTexts.person`, PRG257, PRG265).
   */
  readonly noPerson?: boolean | undefined;
  /**
   * The ledger's keyed digest of one paragraph (HMAC-SHA-256 under the ledger's own key, made
   * from `SESSION_WORDS_KEY`, decision PRG266), which the gate hands the route so it reports each user
   * text by the digest the door wrote, never by its words. Left out, every text stands as one the
   * ledger lacks (fail closed).
   */
  readonly ledgerDigest?: ((paragraph: string) => string) | undefined;
  /**
   * The conversation whose record of what the door handed this call's session the gate reads
   * (the cold check on batch 7b, PRG261): the one the door wrote each text under (a worker's task's,
   * a routine's own chat or none for an evaluation's, a person's own), so a text the door handed
   * another conversation's session is not this one's. Left out where the session's conversation is
   * not known, and then the gate knows no text as the door's (fail closed).
   */
  readonly ledgerConversation?:
    | { readonly conversationId: string | null }
    | undefined;
  /**
   * Another adapter stands behind this one in the market's chain, so a vendor that asks for a long
   * wait is not waited on: the route moves on, and the one behind answers (decisions ORV1, ORV10).
   */
  readonly behindIt?: boolean | undefined;
  /**
   * Where this goes when the model says the request needs tools. Left out, the coordinator.
   * Near a spend ceiling a re-run should not land back on the expensive route.
   */
  readonly toolsRoute?: LlmRoute | undefined;
  /**
   * What this call may hold, whatever else is on offer. A worker's grant, which the chain enforces
   * on the wire on every call, so a child cannot hold what its parent does not.
   */
  readonly onlyTools?: readonly string[] | undefined;
  /**
   * What this one call may call, near a limit: a worker's hand-back, a routine's report, a code
   * agent's write-up. Unlike `onlyTools` it takes nothing off the wire where the vendor can say
   * which tools may be called (`RouteVendor.allowsOnly`), so the tool list, which goes before the
   * conversation, stays byte for byte what every earlier step sent and the prompt's cached prefix
   * holds (decision LQC4: the live job of 2026-12-02 paid 108,204 micros for an uncached last step
   * of 40,150 tokens, 3.7 times the step before it). A call to any other tool is refused all the
   * same. Left out, every tool `onlyTools` keeps may be called.
   */
  readonly stepTools?: readonly string[] | undefined;
  /** What this call may not hold. A coordinator's turn stays free, so no tool can hold it open. */
  readonly withoutTools?: readonly string[] | undefined;
  /**
   * The framework's own words at the head of a summary, so a summary's replay of an earlier turn
   * goes without its documents (decision XD5). The agent pins them; left out, nothing is looked for.
   */
  readonly summaryHead?: string | undefined;
  /**
   * The framework's own first words on the call that writes a summary, so that call runs by a
   * summary's rules and not a reply's (decision CS2). The agent pins them; left out, no call is one.
   */
  readonly summaryCallHead?: string | undefined;
  /**
   * A person's reply, held whole on a route with tools off, is read for its first bubble as it is
   * written, by the same shape the sender packs it to (`firstBubbleOf`): `allowance` and `cap` are
   * the agent's, since `core/` cannot read `config/` (decision BOB3). Left out, nothing is read.
   */
  readonly firstBubble?: HeldFirstBubble | undefined;
  /**
   * A person's reply held whole on a route with tools off hands over to tools the moment its text
   * holds the work sentinel, instead of reading on to its end; the rest is read out of the way only
   * so its usage reaches the ledger as before (decision BOB10). The agent sets it from the market's
   * `chatSentinelHandOver` switch. Left out, a held reply is read to its end, as it always was.
   */
  readonly handOverAtSentinel?: boolean | undefined;
  /**
   * More words than the route's own on a turn where they plainly asked for depth (W37): raises a
   * route that sets a verbosity, and leaves one that sets none alone. A model that refuses it is
   * reported as a `TierDegradation`, as the route's own is. Left out, the route's verbosity goes.
   */
  readonly verbosity?: "medium" | undefined;
}

/** How a held reply's first bubble is read (C1). See `RuntimeModelRequest.firstBubble`. */
export interface HeldFirstBubble {
  readonly allowance: Exclude<ReplyAllowance, "whole">;
  readonly cap?: BubbleCap | undefined;
  /**
   * C1 step 2 (`chatFirstBubbleEarly`, decision BOB12): the settled first bubble goes to the
   * framework at once and the rest stays held to its end. A rest that would have re-run the reply
   * with tools, or been held for a claim, or that broke, is dropped, and a run with tools carries on
   * from the bubble in the same stream, told what already went, so nothing is said twice and the
   * bubble is never a promise nobody keeps (decision BOV3).
   */
  readonly release?: boolean | undefined;
  /**
   * What this turn's replies already put in front of the person, from the record of what was sent,
   * oldest first (decision BOV10). The agent reads it only where `release` could be asked
   * (`chatFirstBubbleEarly` on). Where a bubble went and the call is run again (a process stopped
   * between the bubble and the rest, so the framework runs the step again; or a stop or steer after
   * it), the call's history does not hold those words, since the framework keeps no unfinished
   * reply: the route then hands them to the model as its own last words, with a note to carry on
   * from them and never say them again. Words the call's history already holds after the person's
   * last message (a later step of the same turn) add nothing. A call on a turn that already said
   * something never lets a bubble go early itself. Left out or empty, nothing is added.
   */
  readonly alreadySaid?: readonly string[] | undefined;
}

/**
 * Why a reply that let its first bubble go early ended there (C1 step 2, decision BOV3): what
 * followed called a tool on a route with none (`tool`), or it broke or ran out of time and the run
 * that was to carry on from the bubble could not (`failed`). A rest that asked for tools, said it
 * kept or cannot do something, or claimed something done is carried on from with tools, not cut.
 */
export type FirstBubbleCut = "tool" | "failed";

/**
 * A model handle with nothing a caller could use. Only the agent layer unwraps it,
 * at the one place it hands a model to the framework. Vendor types stay in the adapter.
 */
export interface RuntimeModel {
  readonly provider: string;
  readonly modelId: string;
}

/** Everything the framework needs to run a turn on one route. */
export interface RuntimeModelBinding {
  readonly model: RuntimeModel;
  /** Always explicit: framework capability tables are hard-coded by model name. */
  readonly modelContextWindowTokens: number;
  readonly reasoning: string;
  readonly modelOptions: JsonObject;
  /** What this route's main model cannot honour, stated before any call is made. */
  readonly degraded?: readonly TierDegradation[] | undefined;
  /** The route's whole wall-clock limit, for a caller holding several adapters to one. */
  readonly budgetMs?: number | undefined;
  /**
   * How long one of its attempts waits for a first output, for a caller that holds an adapter in
   * front of another: it gets at least this long, as it would alone (decision ORV9).
   */
  readonly firstOutputMs?: number | undefined;
}

/**
 * A framework's call on a model. The layer that holds one passes it through as it came,
 * and its abort signal is the only part of it that means anything there.
 */
export interface ModelCall {
  readonly abortSignal?: AbortSignal | undefined;
}

/** A model handle with the two calls that drive it, for the composition root to hold. */
export interface DrivableModel extends RuntimeModel {
  doGenerate(call: ModelCall): PromiseLike<object>;
  doStream(call: ModelCall): PromiseLike<object>;
}

const drivableModelSchema = z.looseObject({
  doGenerate: z.instanceof(Function),
  doStream: z.instanceof(Function),
});

export function isDrivableModel(model: RuntimeModel): model is DrivableModel {
  return drivableModelSchema.safeParse(model).success;
}

/**
 * A vendor's 400 can be its content policy, and telling that from a malformed request takes
 * reading its words. Either way this conversation is not sent on to someone else.
 */
const reasonsThatEndTheChain: ReadonlySet<string> = new Set([
  "refused",
  "bad_request",
  // The next vendor costs money as well.
  "spend_ceiling",
  // No row, no action, whichever vendor a tool call comes from.
  "audit.unavailable",
]);

/**
 * Nothing on this route could answer inside its budget. It carries no signal the framework
 * retries on, so a model that has given up stays given up. `retryable` is for the gate: the
 * next adapter in a market's chain may still answer, unless the model itself declined, and
 * a person should not get the same request shopped around until someone says yes.
 */
/**
 * What an account has run out of, credit or a working key, and not what a call did. Nothing on
 * that account can answer until someone fixes it, so it is not retried and not called a rate
 * limit, another vendor may still answer, and an operator is told: `onAccountFailure` in the gate.
 */
const accountFailures: ReadonlySet<string> = new Set(["billing", "auth"]);

export const accountFailureCode = "llm.billing";

/**
 * Which account failure a vendor named (decision BAL2): its credit ran out, or it refused our key.
 * `refused` is a 401 on our own key that says neither, or a 403 where the adapter reads it as the
 * key's (RAP1, RAP11): the key, or the account behind it, so an operator is told and not told which.
 */
export type AccountFailureKind = "out_of_credit" | "key_refused" | "refused";

/**
 * The kind an account failure's own reason names, `billing` or `auth`, or undefined for any other
 * reason: a rate limit, an outage or a refusal is no account failure, and names none (BAL2).
 */
export function accountFailureKindOf(
  reason: string | undefined
): AccountFailureKind | undefined {
  if (reason === "billing") return "out_of_credit";
  if (reason === "auth") return "key_refused";
  return undefined;
}

export class LlmUnavailableError extends PortError {
  readonly reason: string;
  /**
   * Only this model could not be served, such as one no endpoint serves privately: the route's next
   * model is tried, and never this one again (decision BM3). Otherwise the whole route failed.
   */
  readonly modelOnly: boolean;

  constructor(
    reason: string,
    options: { readonly modelOnly?: boolean | undefined } = {}
  ) {
    super(
      accountFailures.has(reason) ? accountFailureCode : "llm.unavailable",
      `No model on this route answered (${reason}).`,
      { retryable: !reasonsThatEndTheChain.has(reason) }
    );
    this.name = "LlmUnavailableError";
    this.reason = reason;
    this.modelOnly = options.modelOnly === true;
  }
}

/** The kind a failed call's cause names, where it is an account failure the adapter read. */
export function accountFailureOfCause(
  cause: unknown
): AccountFailureKind | undefined {
  return cause instanceof LlmUnavailableError
    ? accountFailureKindOf(cause.reason)
    : undefined;
}

export interface LlmPort {
  /** Fast classification, kept short enough to race against a 400 ms budget. */
  decide(request: DecideRequest, ctl: Ctl): Promise<DecideResult>;
  complete(request: CompleteRequest, ctl: Ctl): Promise<CompleteResult>;
  /** A live model for the framework to drive, for this route in this market. */
  runtimeModel(
    request: RuntimeModelRequest,
    ctl: Ctl
  ): Promise<RuntimeModelBinding>;
}

const logicalRoutePattern =
  /^route\/([A-Za-z]+)\/([a-z][a-z0-9-]*)(?:\/([a-f0-9]{16,64})\/([a-z0-9]+))?$/u;

/**
 * A serializable stand-in for a model, for framework configs that cannot hold an
 * instance. It names a route and a market, and never a vendor model.
 */
export function logicalRouteId(
  route: LlmRoute,
  market: string,
  /** Whose work this is and what started it, so a worker's spend lands on the right person. */
  scope: {
    readonly subject?: string | undefined;
    readonly traceId?: string | undefined;
  } = {}
) {
  const base = `route/${route}/${market}`;
  return scope.subject
    ? `${base}/${scope.subject}/${scope.traceId ?? "none"}`
    : base;
}

export function parseLogicalRouteId(id: string) {
  const match = logicalRoutePattern.exec(id);
  const [, route, market, subject, traceId] = match ?? [];
  return route && market
    ? {
        route,
        market,
        subject,
        traceId: traceId === "none" ? undefined : traceId,
      }
    : undefined;
}
