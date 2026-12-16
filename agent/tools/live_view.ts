/**
 * "Let me see the page you're on", "can I watch you do it live?" (decision SW7, I-14, I-15, B-04):
 * the running browser job of this conversation shows where its browser is now, as a picture taken
 * at once, phone-shaped and masked as every capture is, with [Watch live] and [Take over] under it
 * where the market lets them watch (the founders at `internal`, N7) and an address of ours opens on
 * a phone, and the page's own link. It never answers "can't": with no watch, the picture goes alone,
 * and while they hold the browser themselves, they are told it is theirs.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { hostOfAddress, siteOf } from "@core/browser/domains";
import { shownLink } from "@core/cards/caption";
import { cardLimits } from "@core/cards/limits";
import { BrowserHeldError } from "@core/ports/browser";
import { buttonIsValid } from "@core/ports/channel";
import type { Button } from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { browserSessionsOfTask } from "@db/services/browsers";
import { openTasksOfConversation, workersOfTask } from "@db/services/tasks";
import {
  pageOfBrowser,
  takeOverAllowed,
  watchLinkFor,
} from "@agent/lib/live/watch";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { turnStack } from "@agent/lib/turn-stack";
import { registeredTool } from "@agent/lib/registry/define";

/** The newest open browser of this conversation's running jobs, with the task that opened it. */
async function runningBrowser(conversationId: string) {
  const roots = await openTasksOfConversation(db, conversationId, {
    shown: true,
  });
  for (const root of roots) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Newest job first; the first found wins.
    const workers = await workersOfTask(db, root.id);
    for (const task of [root, ...workers].toReversed()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const [open] = await browserSessionsOfTask(task.id);
      if (open) return { task, sessionId: open.sessionId };
    }
  }
  return undefined;
}

export const shareLiveView = registeredTool("tool/share-live-view", {
  inputSchema: z.object({}),
  async execute(_input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) {
      return {
        shown: false,
        note: "This only works in a conversation with the person themselves.",
      };
    }
    const found = await runningBrowser(turn.conversationId);
    if (!found) {
      return {
        shown: false,
        note: "No browser job of theirs is running right now. Say so in one line; if they want a page, show_page shows any address.",
      };
    }
    const { stack, ctl } = await turnStack(context);
    const control = ctl(context.abortSignal);
    const { plane } = await productionComposition.source.effective();
    const words = plane.copy.liveView.screen;
    const page = await pageOfBrowser({
      browserSessionId: found.sessionId,
      market: found.task.market,
      taskId: found.task.id,
    });
    let bytes: Uint8Array | undefined;
    try {
      bytes = await stack.browser.capture(
        found.sessionId,
        { kind: "viewport", frame: "phone" },
        control
      );
    } catch (cause) {
      if (cause instanceof BrowserHeldError) {
        return {
          shown: false,
          held: true,
          note: "They have the browser themselves right now, on their own screen. Say so in one line.",
        };
      }
      logFailure("share live view", cause);
    }
    if (bytes === undefined) {
      return {
        shown: false,
        note: "The browser could not be pictured just now. Say it is still working, in one line.",
      };
    }
    const site = siteOf(hostOfAddress(page ?? "") ?? "") || "the site";
    const watch = await watchLinkFor({
      task: found.task,
      browserSessionId: found.sessionId,
      pageUrl: page,
    }).catch((cause: unknown) => {
      logFailure("watch link", cause);
      return undefined;
    });
    const buttons: Button[][] = [];
    if (watch) {
      const watching: Button[] = [
        { kind: "app", label: words.watch, value: watch.url, ownLink: true },
      ];
      if (
        page !== undefined &&
        takeOverAllowed(plane, found.task.market, page)
      ) {
        watching.push({
          kind: "app",
          label: words.takeOver,
          value: watch.takeUrl,
          ownLink: true,
        });
      }
      buttons.push(watching.filter(buttonIsValid));
    }
    const link = page === undefined ? undefined : shownLink(page);
    if (link !== undefined) {
      const open: Button = { kind: "url", label: words.openPage, value: link };
      if (buttonIsValid(open)) buttons.push([open]);
    }
    const shrunk = await stack.media
      .normalizeImage(
        {
          bytes,
          format: "png",
          limits: {
            maxPixels: cardLimits.photo.maxPixels,
            maxBytes: cardLimits.photo.maxBytes,
            maxSidePx: cardLimits.photo.maxSidePx,
            maxMs: cardLimits.photo.normalizeMs,
          },
        },
        control
      )
      .catch(() => ({ bytes, mediaType: "image/png" as const }));
    const caption = fillName(plane, words.shown.replaceAll("{{site}}", site));
    const landed = await sendOwed({
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subjectHash: turn.subjectHash,
      key: `${turn.turnKey}:screen-shown:${context.callId}`,
      turnKey: turn.turnKey,
      inboundId: turn.inboundId,
      body: `[screen] ${caption}`,
      bubbles: [],
      file: {
        name: shrunk.mediaType === "image/jpeg" ? "screen.jpg" : "screen.png",
        mediaType: shrunk.mediaType,
        bytes: shrunk.bytes,
        caption,
        buttons: buttons.filter((row) => row.length > 0),
      },
    });
    traceMetric("cards.sent", 1, {
      market: turn.market,
      kind: "screen_shown",
      outcome: landed === "landed" ? "sent" : "not_sent",
    });
    return {
      shown: landed === "landed",
      watch: watch !== undefined,
      note:
        landed !== "landed"
          ? "That did not reach them. Say the job is still working, in one line."
          : watch
            ? "The picture went, with Watch live and the page's link under it. Say one short line, and describe nothing in the picture."
            : "The picture went, with the page's link. Watching live is not on for them here, so say nothing about it. One short line.",
    };
  },
});

export default defineDynamic((context) =>
  turnAttributes(context.session.auth)
    ? resolveModeTools(context, {
        interactive: { share_live_view: shareLiveView },
      })
    : null
);
