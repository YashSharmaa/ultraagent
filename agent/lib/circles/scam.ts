/**
 * "Is this a scam?" (wave 9, 9A; bet F4, decision CR8). The message they forwarded or pasted is read
 * by Jev, one sign per question, and code decides what to say from a closed list that has no "safe"
 * in it (`core/circles/scam.ts`). The answer goes out in fixed words in their language, from here,
 * so no model rephrases it into a reassurance; in simple mode it is spoken too. Where they let
 * someone be told (`scam_alerts`), that person hears which signs were found, never the message.
 */
import type { ToolContext } from "eve/tools";
import { PortError } from "@core/ports/common";
import {
  alertsCircle,
  linkSignsIn,
  readScam,
  scamCacheKey,
  scamCheckLine,
  scamQuestions,
} from "@core/circles/scam";
import type { ScamReading, ScamSign } from "@core/circles/scam";
import type { CareLanguage, CircleCopy } from "@core/circles/copy";
import { forwardedMarker, asUntrustedData } from "@core/safety/untrusted";
import { db } from "@db";
import {
  linksOf,
  liveScopesOfSubject,
  recentInbound,
} from "@db/services/circles";
import type { TurnAttributes } from "../messaging/attributes";
import { turnPrompts } from "../registry/turn";
import { turnStack } from "../turn-stack";
import { auditLater, logFailure } from "../messaging/trace";
import { simpleModeOf, speakToo } from "./parent";
import {
  chatOf,
  circleWords,
  inTheirLanguage,
  languageOf,
  reachMember,
  sayIn,
} from "./reach";

type Ctx = Pick<ToolContext, "session" | "abortSignal" | "callId">;

/** The longest message read: enough for any text a scam sends, and no more. */
const mostChars = 4000;
const askMs = 8000;

function signsShown(
  copy: CircleCopy,
  language: CareLanguage,
  signs: readonly ScamSign[]
) {
  const set =
    language === "hi"
      ? copy.hiSigns
      : language === "hinglish"
        ? copy.hinglishSigns
        : copy.signs;
  return signs
    .slice(0, 3)
    .map((sign) => set[sign])
    .join("; ");
}

/**
 * What to check: the words given, where they are in what they sent; else the newest forward. The
 * words of a picture, read by the turn, are taken as given.
 */
export async function messageToCheck(
  conversationId: string,
  given: string | undefined
) {
  const recent = await recentInbound(db, conversationId, 6).catch(() => []);
  const forwarded = recent
    .toReversed()
    .find((row) => row.body.startsWith(forwardedMarker));
  if (given !== undefined && given.trim() !== "")
    return given.slice(0, mostChars);
  return forwarded?.body
    .slice(forwardedMarker.length)
    .trim()
    .slice(0, mostChars);
}

export async function checkForScam(input: {
  readonly ctx: Ctx;
  readonly turn: TurnAttributes;
  readonly userId: string;
  readonly message: string;
  readonly now: number;
}): Promise<{ readonly reading: ScamReading; readonly alerted: number }> {
  const { ctx, turn, userId, message, now } = input;
  const { stack, ctl } = await turnStack(ctx);
  let answers:
    | ReadonlyMap<
        string,
        {
          readonly id: string;
          readonly value: string | boolean;
          readonly probability?: number | undefined;
          readonly refused?: true | undefined;
        }
      >
    | undefined;
  try {
    // The words are the turn's view of the registry: one this process cannot read fails as the
    // call does, which reads as could not check (decision PRG80).
    const questions = scamQuestions(await turnPrompts(turn), message);
    const result = await stack.llm.decide(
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
                    about:
                      "A message the person received from someone else and asked about. Each question holds it.",
                  })
                ),
              },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: scamCacheKey,
      },
      ctl(AbortSignal.any([ctx.abortSignal, AbortSignal.timeout(askMs)]))
    );
    answers = new Map(result.answers.map((answer) => [answer.id, answer]));
  } catch (cause) {
    // A check that could not run is said as one, never as a pass (CR8).
    if (!(cause instanceof PortError && cause.code === "spend.ceiling")) {
      logFailure("scam check", cause);
    }
    answers = undefined;
  }
  const reading = readScam({ answers, seen: linkSignsIn(message) });
  const { copy, fill } = await circleWords();
  const language = await languageOf(userId, turn.conversationId);
  const read = inTheirLanguage(copy, language);
  const line = fill(scamCheckLine(read, reading.verdict), {
    signs: signsShown(copy, language, reading.signs),
  });
  const here = await chatOf(turn.conversationId);
  if (here) {
    const key = `scam:${turn.turnKey}`;
    // The check's answer is the turn's, so a model that adds nothing, as told, is no empty turn.
    await sayIn(here, key, line, { turnKey: turn.turnKey });
    if ((await simpleModeOf(userId)).on) await speakToo(here, key, line);
  }
  let alerted = 0;
  if (alertsCircle(reading.verdict)) {
    const viewers = await liveScopesOfSubject(db, {
      scope: "scam_alerts",
      subjectUserId: userId,
    });
    for (const scope of viewers) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One or two people at most.
      const links = await linksOf(db, scope.viewerUserId);
      const subject =
        links.find((link) => link.otherUserId === userId)?.called ?? "Someone";
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const viewerLanguage = await languageOf(scope.viewerUserId);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const reached = await reachMember({
        userId: scope.viewerUserId,
        key: `scam-alert:${turn.turnKey}:${scope.viewerUserId.slice(0, 8)}`,
        text: fill(copy.scamAlert, {
          subject,
          signs: signsShown(
            copy,
            viewerLanguage === "hi" ? "hi" : "en",
            reading.signs
          ),
        }),
        about: userId,
        urgent: true,
        now,
      });
      if (reached !== "none") alerted += 1;
    }
    auditLater({
      type: "circle.line_sent",
      actor: { kind: "system" },
      subject: turn.subjectHash,
      market: turn.market,
      reasonCode: `scam_alert.${reading.verdict}`,
      itemCount: alerted,
    });
  }
  return { reading, alerted };
}
