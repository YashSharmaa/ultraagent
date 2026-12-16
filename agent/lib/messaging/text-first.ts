/**
 * Someone who texts iMessage first, with no live code from the sign-up page (design 1.8.5,
 * decision ID11), wave 7 leftover 12. The door has placed them (their number, proven by Apple, and
 * its market's gate), but nothing they write is read, stored or answered until they say yes: the
 * first bubble says what this is, then "reply yes and tell me what to call you". "yes, Yash" is read
 * here in fixed words with no model: their consent is recorded (`text_yes`), the name kept as the
 * one they stated, and the thanks and the welcome's one question follow. Anything else gets one
 * reminder, then silence. A visit from the page carried its consent with its tap, and a chat linked
 * from one of theirs carried it with the yes there, so neither is asked again.
 */
import { createHash } from "node:crypto";
import { productionComposition } from "@compose/production";
import { onboardingText } from "@core/turn/entry";
import { decideTextFirst } from "@core/turn/text-first";
import type { TextFirstState } from "@core/turn/text-first";
import { db } from "@db";
import {
  claimDoorEvent,
  findOnboarding,
  moveOnboarding,
} from "@db/services/onboarding";
import type { OnboardingRow } from "@db/services/onboarding";
import { setCallName } from "@db/services/portal";
import { listConsent, recordConsent } from "@db/services/rights";
import { consentStanding } from "@core/rights/consent";
import { publicWebOrigin } from "@shared/environment/origin";
import { ageQuestionAtWelcome } from "./age";
import { sendDisclosure, sendOwed } from "./delivery";
import { introOpening } from "./intro";
import type { ChannelStep } from "./pairing";
import type { BoundVisit } from "./portal";
import { auditLater, currentTrace, logFailure } from "./trace";

/** The channel that asks this way: it proves the number, and has no button to tap. */
const textFirstChannel = "imessage";

function digestOf(text: string) {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function trustPage() {
  const origin = publicWebOrigin();
  return origin === undefined ? undefined : `${origin}/trust`;
}

function stateOf(row: OnboardingRow | undefined): TextFirstState | undefined {
  return row
    ? {
        stage: row.stage,
        prompts: row.prompts,
        promptedAt: row.promptedAt?.getTime(),
        consented: row.consentedAt !== null,
      }
    : undefined;
}

/** Their yes, on the record as it is for a tap: the row, the consent ledger and the audit ledger. */
async function recordYes(input: {
  readonly subject: string;
  readonly market: string;
  readonly row: OnboardingRow | undefined;
  readonly wording: string;
  readonly source: "text_yes" | "approval" | "portal_tap";
  readonly recordElsewhere: boolean;
}) {
  const moved = await moveOnboarding(db, {
    channel: textFirstChannel,
    handleHash: input.subject,
    from: input.row,
    to: {
      stage: "admitted",
      prompts: 0,
      prompted: false,
      consent: "give",
      consentWording: input.wording,
    },
  });
  if (!moved || !input.recordElsewhere) return moved;
  await recordConsent(db, {
    subjectHash: input.subject,
    channel: textFirstChannel,
    market: input.market,
    scope: "ai_processing",
    action: "given",
    source: input.source,
    template: input.wording,
  }).catch((cause: unknown) => {
    logFailure("consent ledger", cause);
  });
  auditLater({
    type: "consent.recorded",
    actor: { kind: "user" },
    subject: input.subject,
    channel: textFirstChannel,
    market: input.market,
    reasonCode: "ai_processing",
    detail: { consentTemplate: input.wording },
  });
  return moved;
}

/**
 * A chat linked from one of theirs (ID3): the yes there named this chat and what it shares, so it
 * stands for this chat's consent too, recorded as an approval with that question's wording.
 */
export async function consentCarriedByLink(input: {
  readonly channel: string;
  readonly subject: string;
  readonly market: string;
  readonly question: string;
}) {
  if (input.channel !== textFirstChannel) return;
  const row = await findOnboarding(db, textFirstChannel, input.subject);
  if (row?.consentedAt !== null && row?.stage === "admitted") return;
  await recordYes({
    subject: input.subject,
    market: input.market,
    row,
    wording: digestOf(input.question),
    source: "approval",
    recordElsewhere: true,
  });
}

/**
 * Whether a chat's own yes stands, for a mail they wrote to their agent address (EMC9): a mail is
 * never the yes this step asks for, so on a chat that asks this way and has not had one, nothing
 * they mail is taken, and they are asked in that chat as before. True wherever this step asks
 * nothing.
 */
export async function textFirstConsentStands(input: {
  readonly channel: string;
  readonly subject: string;
  readonly consentFirst: boolean;
}) {
  if (input.channel !== textFirstChannel || input.consentFirst) return true;
  const standing = await listConsent(db, input.subject);
  return consentStanding(standing).ai_processing.state === "given";
}

/**
 * The door's step for someone on iMessage who has not said yes yet, after the gate placed them and
 * before anything they wrote is stored. Undefined once they are in, so the message goes on as any.
 */
export async function passTextFirstConsent(
  step: ChannelStep & {
    readonly bound?: BoundVisit | undefined;
  }
): Promise<(() => Promise<void>) | undefined> {
  const { message, door } = step;
  if (message.conversation.channel !== textFirstChannel) return undefined;
  if (door.entry.consentFirst) return undefined;
  const [row, standing] = await Promise.all([
    findOnboarding(db, textFirstChannel, step.subject),
    listConsent(db, step.subject),
  ]);
  // Whatever said yes last for them, on the consent ledger: the page's tap, their typed yes, a
  // start after a stop, or a linked chat's yes. That stands, and nothing more is asked.
  if (consentStanding(standing).ai_processing.state === "given") {
    return undefined;
  }
  // The page's tap was their consent, and it is on the ledger already (FI5).
  if (step.bound?.consentCarried === true) {
    if (row?.stage !== "admitted") {
      await recordYes({
        subject: step.subject,
        market: step.market,
        row,
        wording: "portal",
        source: "portal_tap",
        recordElsewhere: false,
      }).catch((cause: unknown) => {
        logFailure("text-first", cause);
      });
    }
    return undefined;
  }
  const now = Date.now();
  // The first bubble came back undelivered after it was accepted: they have not been told what
  // this is, so nothing goes ahead of telling them, and they are asked again (DN2's rule).
  const notTold =
    row?.stage === "consent_asked" && step.identity.disclosedAt === null;
  const decided = notTold
    ? ({ action: "ask" } as const)
    : decideTextFirst({
        state: stateOf(row),
        text: message.attachments.length > 0 ? "" : message.text,
        now,
      });
  if (decided.action === "pass") return undefined;
  if (!(await claimDoorEvent(db, textFirstChannel, message.eventId))) {
    return () => Promise.resolve();
  }
  const { plane } = await productionComposition.source.effective();
  const ask = (key: string, text: string) =>
    sendOwed({
      conversationId: step.conversationId,
      conversation: message.conversation,
      market: step.market,
      subjectHash: step.subject,
      key,
      body: text,
      bubbles: [text],
    });
  switch (decided.action) {
    case "ask":
      return async () => {
        const moved = await moveOnboarding(db, {
          channel: textFirstChannel,
          handleHash: step.subject,
          from: row,
          to: {
            stage: "consent_asked",
            prompts: Math.max(row?.prompts ?? 0, 1),
            prompted: true,
          },
        });
        if (!moved) return;
        const told = await sendDisclosure({
          conversationId: step.conversationId,
          conversation: message.conversation,
          senderId: message.senderId,
          ctl: {
            market: step.market,
            signal: AbortSignal.timeout(20_000),
            correlationHash: step.subject,
            trace: currentTrace(),
          },
        });
        // Already told what this is (a chat from before), it goes straight to asking. Told again
        // after a first bubble that failed, the question follows only once that bubble went: one
        // still on its way belongs to the message ahead of this one.
        if (told === "refused" || (notTold && told !== "told")) return;
        await ask(
          `text-first:${message.eventId}:ask`,
          onboardingText(plane, "textFirstConsent", { trust: trustPage() })
        );
      };
    case "remind":
      return async () => {
        const moved = await moveOnboarding(db, {
          channel: textFirstChannel,
          handleHash: step.subject,
          from: row,
          to: {
            stage: "consent_asked",
            prompts: (row?.prompts ?? 1) + 1,
            prompted: true,
          },
        });
        if (moved) {
          await ask(
            `text-first:${message.eventId}:remind`,
            onboardingText(plane, "textFirstReminder")
          );
        }
      };
    case "silent":
      return async () => {
        if (decided.close === true && row) {
          await moveOnboarding(db, {
            channel: textFirstChannel,
            handleHash: step.subject,
            from: row,
            to: { stage: "closed", prompts: row.prompts, prompted: false },
          });
        }
      };
    default:
      return () => admitByYes(step, row, decided.name);
  }
}

/** "yes, Yash": in, with the name they stated, then the thanks and the welcome's one question. */
async function admitByYes(
  step: ChannelStep,
  row: OnboardingRow | undefined,
  name: string | undefined
) {
  const { plane } = await productionComposition.source.effective();
  const { message } = step;
  const moved = await recordYes({
    subject: step.subject,
    market: step.market,
    row,
    wording: digestOf(
      onboardingText(plane, "textFirstConsent", { trust: trustPage() })
    ),
    source: "text_yes",
    recordElsewhere: true,
  });
  if (!moved) return;
  if (name !== undefined) {
    await setCallName(db, {
      channel: textFirstChannel,
      externalId: message.senderId,
      name,
      source: "stated",
    }).catch((cause: unknown) => {
      logFailure("call name", cause);
    });
  }
  // Told what this is before anything else, if the first bubble never reached them.
  if (step.identity.disclosedAt === null) {
    const told = await sendDisclosure({
      conversationId: step.conversationId,
      conversation: message.conversation,
      senderId: message.senderId,
      ctl: {
        market: step.market,
        signal: AbortSignal.timeout(20_000),
        correlationHash: step.subject,
        trace: currentTrace(),
      },
    });
    if (told === "refused") return;
  }
  const thanks = onboardingText(
    plane,
    name === undefined ? "textFirstThanks" : "textFirstThanksNamed",
    { trust: trustPage() }
  ).replaceAll("{{person}}", name ?? "");
  const say = (key: string, text: string) =>
    sendOwed({
      conversationId: step.conversationId,
      conversation: message.conversation,
      market: step.market,
      subjectHash: step.subject,
      key,
      body: text,
      bubbles: [text],
    });
  await say(`text-first:${message.eventId}:thanks`, thanks);
  const age = await ageQuestionAtWelcome({
    channel: textFirstChannel,
    senderId: message.senderId,
    market: step.market,
    subject: step.subject,
  }).catch(() => undefined);
  const opening =
    age === undefined
      ? await introOpening(plane, step.market, step.subject)
      : undefined;
  const question =
    age ?? (opening ? { key: opening.key, text: opening.prompt } : undefined);
  // On the record under its own key, so what comes next reads it as the welcome's question.
  if (question) await say(question.key, question.text);
}
