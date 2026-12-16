/**
 * The judge's peer-transcript check on a send's question (agents round 2, step s3;
 * decision AGR-s3-4). Before the person is asked to say yes to words for another
 * agent or bot, the decision layer is asked the registry's `question/peer-transcript` about those
 * words and the person's own words on this turn, and nothing else of theirs: does it give the
 * other side more than the errand needs, or agree to something for them? A clear yes puts one line
 * of ours on the question, saying so plainly; the person still decides, and nothing is sent
 * without their yes. Unsure, late or failed adds nothing. Every reading is kept on the turn's trace
 * (`peer_transcript`), so what our agent says to peers is measured, not only how errands end.
 * Asked as the person (`personsTurnStack`, AGB-gate-5).
 */
import type { ApprovalPolicy } from "eve/tools/approval";
import { agentPeersCopy } from "@config/copy";
import { agentProtocols } from "@config/settings";
import {
  peerTranscriptCacheKey,
  peerTranscriptInput,
  peerTranscriptQuestion,
  readPeerTranscript,
} from "@core/judge/peer-transcript";
import type { PeerTranscriptReading } from "@core/judge/peer-transcript";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { db } from "@db";
import { bodiesOfTurn } from "@db/services/messaging";
import { turnAttributes } from "../messaging/attributes";
import { passedBackgroundRead } from "../messaging/screen";
import { logFailure, recordTag } from "../messaging/trace";
import { turnPrompts } from "../registry/turn";
import { personsTurnStack } from "../turn-stack";

const { peerTranscript } = agentProtocols;

/** Each call's reading, from the check to its question, as `keptOutFirst` holds its card lines. */
const readings = new Map<string, PeerTranscriptReading>();
const heldLimit = 500;

function hold(callId: string, reading: PeerTranscriptReading) {
  readings.delete(callId);
  readings.set(callId, reading);
  const oldest = readings.keys().next().value;
  if (readings.size > heldLimit && oldest !== undefined) {
    readings.delete(oldest);
  }
}

type Call<TInput> = Parameters<ApprovalPolicy<TInput>>[0];

/** The check itself: the message and the person's words on this turn, as them. */
export async function readPeerWords(
  call: Pick<Call<unknown>, "session" | "callId">,
  saidToPeer: string | undefined
): Promise<PeerTranscriptReading> {
  const turn = turnAttributes(call.session.auth);
  if (turn === undefined || saidToPeer === undefined) return "unchecked";
  if (saidToPeer.trim() === "") return "unchecked";
  // One deadline for the whole check, the screen's reads included: a question waits on it at most
  // `checkMs`, and past it nothing is added (unchecked).
  const deadline = AbortSignal.timeout(peerTranscript.checkMs);
  const late = new Promise<"unchecked">((resolve) => {
    deadline.addEventListener("abort", () => {
      resolve("unchecked");
    });
  });
  const check = async (): Promise<PeerTranscriptReading> => {
    const asThem = await personsTurnStack({
      session: call.session,
      callId: call.callId,
    });
    if (asThem === undefined) return "unchecked";
    const personAsked = (await bodiesOfTurn(db, turn.turnKey).catch(() => []))
      .map(ownWordsOfBody)
      .join("\n");
    // Both through the screen before any model reads them (SCV1), as a read that notes nothing on
    // the session (a question is being built, not a turn read): the draft may quote what another
    // program wrote. A text the screen held or could not read is not judged (unchecked); the send's
    // own fences still hold it.
    const read = (text: string) =>
      passedBackgroundRead(
        asThem.stack.contentScreen,
        text,
        "tool_result",
        asThem.ctl(deadline)
      );
    const [asked, said] = await Promise.all([
      read(personAsked.slice(0, peerTranscript.personWordsChars)),
      read(saidToPeer.slice(0, peerTranscript.saidChars)),
    ]);
    if (asked === undefined || said === undefined) return "unchecked";
    const prompts = await turnPrompts(turn);
    const questions = [peerTranscriptQuestion(prompts)];
    const result = await asThem.stack.llm.decide(
      {
        route: "triage",
        family: "message",
        channel: turn.channel,
        input: peerTranscriptInput({ personAsked: asked, saidToPeer: said }),
        questions,
        oneJudgment: questions,
        promptCacheKey: peerTranscriptCacheKey(prompts),
      },
      asThem.ctl(deadline)
    );
    return readPeerTranscript(result.answers, prompts);
  };
  try {
    return await Promise.race([check(), late]);
  } catch (cause) {
    logFailure("peer transcript", cause);
    return "unchecked";
  }
}

interface AskingPolicy<TInput> {
  readonly request: ApprovalPolicy<TInput>;
  readonly prompt: (call: {
    readonly callId: string;
    readonly input: TInput;
  }) => string;
}

/**
 * A send's approval with the peer-transcript check first. The verdict is the policy's own, and a
 * call the policy would let through without a question is asked once the check flags it, so a
 * flagged message never goes on no question at all.
 */
export function peerTranscriptFirst<
  TInput,
  TPolicy extends AskingPolicy<TInput>,
>(
  policy: TPolicy & AskingPolicy<TInput>,
  /** The words the peer would read; nothing where the call names none (a call cut short). */
  wordsOf: (input: NoInfer<TInput>) => string | undefined
): NoInfer<TPolicy> {
  const request: ApprovalPolicy<TInput> = async (call) => {
    const verdict = await policy.request(call);
    if (verdict !== "not-applicable" && verdict !== "user-approval") {
      return verdict;
    }
    if (call.toolInput === undefined) return verdict;
    const reading = await readPeerWords(call, wordsOf(call.toolInput));
    const turn = turnAttributes(call.session.auth);
    if (turn !== undefined) recordTag(turn.turnKey, "peer_transcript", reading);
    hold(call.callId, reading);
    return reading === "flagged" && verdict === "not-applicable"
      ? "user-approval"
      : verdict;
  };
  return {
    ...policy,
    request,
    prompt: (call) => {
      const reading = readings.get(call.callId);
      readings.delete(call.callId);
      const asked = policy.prompt(call);
      return reading === "flagged"
        ? `${agentPeersCopy.transcriptFlagged}\n\n${asked}`
        : asked;
    },
  };
}
