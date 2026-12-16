/**
 * Decision 25: a mailbox that reads as a clinic's or a health plan's work inbox opens a case for
 * an operator, and the person hears once that this is not for that. It is asked once per
 * connection, on the first mail read, over senders and subjects only, as two questions on the
 * decision layer (`core/turn/questions.ts`) read by a table in code (`core/safety/work-inbox.ts`).
 * It never holds up the read, and it never stops anything: an operator acts on the case. An
 * Outlook the app-connection service holds is checked once on its own row there, with no domain
 * of the account's, since the service says none (OLK9).
 */
import type { ToolContext } from "eve/tools";
import { productionComposition } from "@compose/production";
import { asUntrustedData } from "@core/safety/untrusted";
import { readsAsWorkInbox, workInboxState } from "@core/safety/work-inbox";
import { workInboxArtifacts, workInboxQuestions } from "@core/turn/questions";
import {
  activeAppAccount,
  claimAppWorkInboxCheck,
  releaseAppWorkInboxCheck,
} from "@db/services/app-connections";
import {
  claimWorkInboxCheck,
  readConnectorAccount,
  releaseWorkInboxCheck,
} from "@db/services/connectors";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { noteProfessionalSignal } from "@agent/lib/messaging/health";
import { logFailure } from "@agent/lib/messaging/trace";
import { turnPrompts } from "@agent/lib/registry/turn";
import { connectionOwner, googleProvider } from "./client";

const askLimitMs = 3000;

export async function checkWorkInbox(
  ctx: Pick<ToolContext, "session">,
  mail: readonly {
    readonly from: string | undefined;
    readonly subject: string | null | undefined;
  }[],
  /** The mailbox read: Google's or Microsoft's, each checked once on its own account (A2B8). */
  provider: string = googleProvider
) {
  const turn = turnAttributes(ctx.session.auth);
  const userId = connectionOwner(ctx.session.auth);
  if (!turn || !userId || mail.length === 0) return;
  const account = await readConnectorAccount(userId, provider).catch(
    () => undefined
  );
  // No account of ours: an Outlook the connection service holds has its own row there (OLK9).
  const held =
    account === undefined && provider === "microsoft"
      ? await activeAppAccount(userId, "outlook").catch(() => undefined)
      : undefined;
  const claim = () =>
    held === undefined
      ? claimWorkInboxCheck(userId, provider)
      : claimAppWorkInboxCheck(userId, held.app);
  const release = () =>
    held === undefined
      ? releaseWorkInboxCheck(userId, provider)
      : releaseAppWorkInboxCheck(userId, held.app);
  if (!(await claim())) return;
  try {
    const state = workInboxState({
      organizationDomain: account?.organizationDomain,
      mail: mail.map(({ from, subject }) => ({
        from,
        subject: subject ?? undefined,
      })),
    });
    // The questions' words are the turn's view of the registry: one this process cannot read fails
    // as the call does, and is asked again on a later read (PRG80).
    const prompts = await turnPrompts(turn);
    const questions = workInboxQuestions(prompts);
    const result = await productionComposition.stackFor(turn.market).llm.decide(
      {
        route: "triage",
        family: "message",
        channel: turn.channel,
        input: [
          {
            role: "user",
            content: [
              { type: "text", text: asUntrustedData(JSON.stringify(state)) },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: prompts.cacheKeyOf("work-inbox-v1", workInboxArtifacts),
      },
      {
        market: turn.market,
        signal: AbortSignal.timeout(askLimitMs),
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
    const reading = readsAsWorkInbox(result.answers);
    if (reading === "unread") {
      await release();
      return;
    }
    if (reading !== "work_inbox") return;
    await noteProfessionalSignal({
      words: "",
      signal: "work_inbox",
      subject: turn.subjectHash,
      market: turn.market,
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      turnKey: turn.turnKey,
    });
  } catch (cause) {
    // A failed question is not a no: it is asked again on a later read.
    logFailure("work inbox", cause);
    await release().catch(() => undefined);
  }
}
