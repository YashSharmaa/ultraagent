/**
 * Australia's own way to finish (founder decision N5, not decided; decision FS7): on a store's cart
 * or the step before payment, where nothing here pays, the cart goes to their chat item by item as
 * its checkout shows it, with its total and a button to the store's own front page, so they finish
 * on their phone. Every line is the page's own, read by code and minted by the page's view
 * (`viewOf`, SCV-PV3), and the
 * button is never the cart's or the checkout's address, which is a session of its own. Nothing is
 * bought. Offered only where `moneyLastMile` is on: at `internal` (EON3).
 */
import { registeredTool } from "../lib/tool-results";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { hostOfAddress, ownSiteOf } from "@core/browser/domains";
import { shownTotal } from "@core/browser/stage";
import { cartForPhoneWords } from "@core/commerce/last-mile";
import { channelIdSchema } from "@core/control-plane/types";
import { db } from "@db";
import { readConversationForProactive } from "@db/services/proactive";
import { readTask } from "@db/services/tasks";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { notScreenedNote } from "@agent/lib/messaging/screen";
import { viewOf } from "../lib/reading";
import { browserWork, runOf } from "../lib/session";
import { standingBrowser } from "../lib/standing";
import { moneyLastMileOpen } from "../lib/sites";

const inputSchema = z.object({
  session_id: z.string().trim().min(1).max(500),
});

export default registeredTool("tool/hand-cart-over", {
  inputSchema,
  execute: (input, context) =>
    browserWork(async () => {
      // Where the browser stands, checked before anything of the page is read (BW40).
      const { ctl, page } = await standingBrowser(context, input.session_id);
      if (!(await moneyLastMileOpen(ctl.market))) {
        return {
          handed: false,
          message:
            "Handing a cart to their phone is not on here. Stop at the step before payment and report its total.",
        };
      }
      const worker = taskWorkerIdentity(context.session.auth);
      const task = worker ? await readTask(db, worker.taskId) : undefined;
      if (!worker || !task) {
        return { handed: false, message: "This only works inside a job." };
      }

      const host = hostOfAddress(page.url) ?? "";
      const site = ownSiteOf(host);
      const jobSite = runOf(input.session_id).site;
      if (jobSite !== undefined && ownSiteOf(jobSite) !== site) {
        return {
          handed: false,
          message: `This page is not on ${jobSite}, the job's store. Nothing was handed over.`,
        };
      }
      // The cart's lines go to the person, the evidence and the worker as the page's view minted
      // them (SCV-PV3): read off the page as the browser wrote it, each made ready as the screen
      // read it, and a page it held is no cart to hand over. With the boundary's browser step
      // off, the page as read, as in v0.33.7 (SCV9).
      const view = await viewOf(context, page, input.session_id);
      const stage = view.verdict === "held" ? undefined : view.stage;
      const total = stage === undefined ? undefined : shownTotal(stage);
      // Lines no read took in (the guard down, or a line past the reach) go on openly marked, with
      // `notScreenedNote`, to the evidence and the worker (C3, SCV-PV5).
      const unscreened = stage?.screen === "unscreened";
      if (
        stage === undefined ||
        total === undefined ||
        (stage.stage !== "cart" && stage.stage !== "review")
      ) {
        return {
          handed: false,
          message:
            "This page is not a cart or a review page with its total. Go on to the step before payment, then call this again.",
        };
      }
      const conversation = await readConversationForProactive(
        db,
        task.conversationId
      );
      const channel = channelIdSchema.safeParse(conversation?.channel);
      if (!conversation || !channel.success) {
        return { handed: false, message: "Their chat could not be reached." };
      }
      const words = cartForPhoneWords(controlPlane.copy.commerce, {
        site,
        lines: stage.lines ?? [],
        total,
      });
      const sent = await sendOwed({
        conversationId: task.conversationId,
        conversation: {
          channel: channel.data,
          conversationId: conversation.providerConversationId,
          deliveryHint: conversation.deliveryHint ?? undefined,
        },
        market: task.market,
        subjectHash: task.subjectHash,
        key: `task:${task.id}:cart-to-phone:${total}`,
        body: "[cart to finish on their phone]",
        bubbles: [words],
        buttons: [
          [
            {
              kind: "url",
              label: controlPlane.copy.liveView.screen.openStore,
              value: `https://${host}/`,
            },
          ],
        ],
      });
      const evidenceId = await recordEvidence(context, {
        kind: "tool_result",
        source: "hand_cart_over",
        url: page.url,
        text: `${unscreened ? `${notScreenedNote}\n` : ""}Handed the cart on ${site} to their phone, as its ${stage.stage === "cart" ? "cart" : "review page"} showed it: ${(stage.lines ?? []).join("; ") || "no lines listed"}; total ${total}. Nothing is bought; they finish on the store's own site.`,
      });
      return {
        handed: sent === "landed",
        evidence_id: evidenceId,
        total,
        note: unscreened ? notScreenedNote : undefined,
        next: "Stop here. They finish on their phone on the store's own site; press nothing more that pays. Report that the cart is with them, with its total, and that nothing is bought.",
      };
    }),
});
