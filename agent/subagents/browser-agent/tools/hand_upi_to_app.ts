/**
 * The store's own UPI payment, handed to the person's UPI app (founder decision N5, not decided;
 * decision FN5). On an Indian store's payment page, after they said yes to the press that shows it,
 * the page's own UPI link is read by the market's rail, held to the page's total, and sent to their chat
 * with the payee and the amount and that it came from the store's page. Their app asks for their
 * PIN: nothing is paid here, and the job stops at that step. Offered only where `moneyLastMile` is
 * on: at `internal` (EON3), and nowhere a market opens.
 */
import { registeredTool } from "../lib/tool-results";
import { z } from "zod";
import { rupees } from "@core/commerce/last-mile";
import { darkPixelsOf, readQrCode } from "@core/commerce/qr/decode";
import { sameAmount, totalIn } from "@core/browser/commit";
import { hostOfAddress, ownSiteOf } from "@core/browser/domains";
import { channelIdSchema } from "@core/control-plane/types";
import { db } from "@db";
import { readConversationForProactive } from "@db/services/proactive";
import { readTask } from "@db/services/tasks";
import { handUpiPayment } from "@agent/lib/commerce/pay-links";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { browserWork, runOf } from "../lib/session";
import { standingBrowser } from "../lib/standing";
import { moneyLastMileOpen } from "../lib/sites";

const inputSchema = z.object({
  session_id: z.string().trim().min(1).max(500),
});

export default registeredTool("tool/hand-upi-to-app", {
  inputSchema,
  execute: (input, context) =>
    browserWork(async () => {
      // Where the browser stands, checked before anything of the page is read (BW40).
      const { port, ctl, stack, page } = await standingBrowser(
        context,
        input.session_id
      );
      if (!(await moneyLastMileOpen(ctl.market))) {
        return {
          handed: false,
          message:
            "Handing a payment to their phone is not on here. Stop at the step before payment and report its total.",
        };
      }
      const worker = taskWorkerIdentity(context.session.auth);
      const task = worker ? await readTask(db, worker.taskId) : undefined;
      if (!worker || !task) {
        return { handed: false, message: "This only works inside a job." };
      }
      const media = await port.readMedia(input.session_id, ctl);
      const site = ownSiteOf(hostOfAddress(page.url) ?? "");
      const jobSite = runOf(input.session_id).site;
      if (jobSite !== undefined && ownSiteOf(jobSite) !== site) {
        return {
          handed: false,
          message: `This page is not on ${jobSite}, the job's store. Nothing was handed over.`,
        };
      }
      const total = totalIn(page.text);
      // The page's own links first; where it shows its payment only as a QR code, what code
      // reads in the pictures of it (FS9). Either is the page's, untrusted, and read by the rail.
      const links = media.payLinks ?? [];
      const fromCode = links.length === 0;
      const codes = fromCode
        ? (media.payCodes ?? []).flatMap((picture) => {
            const text = readQrCode(
              darkPixelsOf({
                width: picture.width,
                height: picture.height,
                bits: new Uint8Array(Buffer.from(picture.bits, "base64")),
              })
            );
            return text === undefined ? [] : [text.slice(0, 1000)];
          })
        : [];
      const read = await Promise.all(
        [...links, ...codes].map((link) =>
          stack.payments.readHandOff(link, ctl)
        )
      );
      const payments = read.flatMap((each) => (each ? [each] : []));
      // Only a payment whose amount is the page's own total, so a planted link cannot ask for more.
      const payment = payments.find(
        (each) =>
          total !== "" && sameAmount(total, (each.amountMinor / 100).toFixed(2))
      );
      if (!payment) {
        return {
          handed: false,
          message:
            payments.length === 0
              ? "This page shows no UPI payment of its own that could be read, as a link or a QR code. Stop at the step before payment and report the total and that they finish on their phone."
              : `The page's UPI payment is not for its total (${total || "no total shown"}), so nothing was handed over. Report that.`,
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
      const handed = await handUpiPayment({
        conversationId: task.conversationId,
        conversation: {
          channel: channel.data,
          conversationId: conversation.providerConversationId,
          deliveryHint: conversation.deliveryHint ?? undefined,
        },
        market: task.market,
        userId: task.userId,
        subjectHash: task.subjectHash,
        key: `task:${task.id}:upi:${payment.payeeAddress}:${String(payment.amountMinor)}`,
        payment,
        source: { kind: "store_page", site },
      });
      const evidenceId = await recordEvidence(context, {
        kind: "tool_result",
        source: "hand_upi_to_app",
        url: page.url,
        text: `Handed ${site}'s own UPI payment${fromCode ? ", read off its QR code," : ""} to their UPI app: ${rupees(payment.amountMinor)} to ${payment.payeeName} (${payment.payeeAddress}), the page's total. Nothing is paid until they approve it there with their PIN.`,
      });
      return {
        handed: handed.sent,
        evidence_id: evidenceId,
        amount: rupees(payment.amountMinor),
        next: "Stop here. They approve it in their UPI app with their PIN; press nothing more that pays. Report that the payment is with them, from the store's own page, and nothing is confirmed until the store shows it.",
      };
    }),
});
