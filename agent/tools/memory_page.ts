import { defineDynamic } from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { fillName } from "@core/turn/entry";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";
import {
  keepMemorySnapshot,
  memorySnapshot,
  sendMemoryInChat,
} from "@agent/lib/memory/snapshot";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { answerInTurn, personFromTurn } from "@agent/lib/rights/desk";
import { turnStack } from "@agent/lib/turn-stack";
import { sendWebLink, whenLinkSaid } from "@agent/lib/web-link";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { db } from "@db";
import { mintWebGrant } from "@db/services/web-grants";
import { publicWebOrigin } from "@shared/environment/origin";
import { registeredTool } from "@agent/lib/registry/define";

/**
 * Where the web app's page cannot open on a phone (decision LK3): the same record as a page of
 * ours, linked behind a development tunnel, or else as pictures of itself and its file.
 */
async function memoryWithNoWebApp(context: ToolContext) {
  const { auth } = context.session;
  const turn = turnAttributes(auth);
  const principal = auth.current?.principalId ?? auth.initiator?.principalId;
  if (!turn || !principal) {
    return {
      said: false,
      note: "This only works in a conversation with the person themselves.",
    };
  }
  const person = personFromTurn(turn, principal);
  const { stack, ctl } = await turnStack(context);
  const { plane } = await productionComposition.source.effective();
  try {
    const snapshot = await memorySnapshot({
      plane,
      userId: person.userId,
      market: turn.market,
      now: Date.now(),
    });
    const kept = await keepMemorySnapshot({
      stack,
      ctl: ctl(context.abortSignal),
      turn,
      userId: person.userId,
      page: snapshot.page,
    });
    if (kept) {
      const text = fillName(
        plane,
        plane.copy.memoryPage.snapshotLink
      ).replaceAll("{{url}}", kept.url);
      const landed = await answerInTurn(turn, person, "memory-page", text);
      return landed
        ? {
            said: true,
            note: "Its link is with them, in their chat. Add nothing.",
          }
        : {
            said: false,
            note: "That did not reach them, and they will be told it went wrong. Add nothing about it.",
          };
    }
    const shown = await sendMemoryInChat({
      stack,
      ctl: ctl(context.abortSignal),
      plane,
      turn,
      // A reply from the record, as `answerInTurn`'s is, so the turn counts as answered.
      key: `${turn.turnKey}:reply:rights-memory-page`,
      snapshot,
    });
    switch (shown) {
      case "pictures_and_file":
        return {
          said: true,
          note: "What you remember and what you have done for them has gone to them as pictures of the page, with a copy as a file. Add nothing, and never repeat it.",
        };
      case "file":
        return {
          said: true,
          note: "What you remember and what you have done for them has gone to them as a file: pictures of the page could not be drawn just now. Add nothing, and never repeat it.",
        };
      default:
        return {
          said: false,
          note: "That could not be sent just now. Say so plainly.",
        };
    }
  } catch (cause) {
    logFailure("memory snapshot", cause);
    return {
      said: false,
      note: "That could not be put together just now. Say so plainly.",
    };
  }
}

/**
 * On Telegram the page opens inside the chat as a Mini App (decision PR5): the same one-time link,
 * opened through the agent's own page, which lets Telegram's signed opening stand in for the code
 * a forwarded link needs. Undefined where this chat cannot open one, and the link goes as before.
 */
async function memoryInApp(context: ToolContext) {
  const { auth } = context.session;
  const turn = turnAttributes(auth);
  const principal = auth.current?.principalId ?? auth.initiator?.principalId;
  const origin = publicWebOrigin();
  if (!turn || !principal || origin === undefined || turn.inGroup === true) {
    return undefined;
  }
  const { stack, ctl } = await turnStack(context);
  // Not knowing what the chat can draw never costs them their link: the plain one goes instead.
  const capabilities = await (async () =>
    stack.channel.capabilities(
      turn.conversation,
      ctl(context.abortSignal)
    ))().catch(() => undefined);
  // Only where the chat opens the page inside its own app (a Telegram Mini App in a private chat).
  if (capabilities?.buttons.app !== "native") return undefined;
  const person = personFromTurn(turn, principal);
  const { token } = await mintWebGrant(db, {
    userId: person.userId,
    target: "/memory",
    now: Date.now(),
  });
  const { plane } = await productionComposition.source.effective();
  const words = plane.copy.memoryPage;
  const prompt = fillName(plane, words.appPrompt);
  // A reply from the record, as `answerInTurn`'s is, so the turn counts as answered.
  const sent = await sendOwed({
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.market,
    subjectHash: turn.subjectHash,
    turnKey: turn.turnKey,
    key: `${turn.turnKey}:reply:rights-memory-page`,
    body: "[answered from the record: memory-page]",
    bubbles: [prompt],
    buttons: [
      [
        {
          kind: "app",
          label: fillName(plane, words.appButton),
          value: `${origin}/app-open/memory/${token}`,
        },
      ],
    ],
  });
  return sent === "landed" || sent === "deferred"
    ? {
        said: true,
        note: "Their memory page is with them as a button that opens it right here in the chat. You never see it. Add nothing.",
      }
    : {
        said: false,
        note: "That did not reach them, and they will be told it went wrong. Add nothing about it.",
      };
}

/**
 * The memory and activity page (decision MS1): a one-time link to a private page where they see
 * what is remembered, change or delete any of it, see what was done for them with the approval
 * each action had, and download a copy. The page reads the database, not the model, so nothing a
 * model says about itself reaches it. Where that page cannot open on a phone, the same record goes
 * the way that can (decision LK3).
 */
export const requestMemoryPage = registeredTool("tool/request-memory-page", {
  availableInSubagents: false,
  inputSchema: z.object({}),
  endsTurn: whenLinkSaid,
  execute: async (_input, context) =>
    publicWebOrigin() === undefined
      ? memoryWithNoWebApp(context)
      : ((await memoryInApp(context)) ??
        sendWebLink(
          context.session.auth,
          "memory-page",
          controlPlane.copy.webLink.sentMemory,
          "/memory"
        )),
});

export default defineDynamic((context) =>
  resolveModeTools(context, {
    interactive: { request_memory_page: requestMemoryPage },
  })
);
