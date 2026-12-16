import { registeredTool } from "../lib/tool-results";
import { z } from "zod";
import { hostOfAddress, siteOf } from "@core/browser/domains";
import { maskStandIns } from "@core/browser/stand-ins";
import {
  chosenMilestoneCaption,
  chosenMilestones,
} from "@core/browser/milestone";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { turnPrompts } from "@agent/lib/registry/turn";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { traceMetric } from "@agent/lib/messaging/trace";
import { pictureGoesNow } from "../lib/live-view";
import { shownAsMilestone } from "../lib/milestones";
import { sendPicture } from "../lib/proof";
import {
  evidenceOf,
  keepStage,
  refusalShownInJob,
  viewOf,
} from "../lib/reading";
import { browserWork, runOf } from "../lib/session";
import { standingBrowser } from "../lib/standing";

const inputSchema = z.object({
  session_id: z.string().min(1),
  /** Which point of the job this picture shows. */
  milestone: z.enum(chosenMilestones),
});

export default registeredTool("tool/capture-browser-image", {
  inputSchema,
  execute: (input, context) =>
    browserWork(async () => {
      // Where the browser stands, checked before a word or a picture of the page is taken (BW40).
      const {
        port,
        ctl,
        page: snapshot,
      } = await standingBrowser(context, input.session_id);
      // The page's one view (SCV-PV1): with the boundary's browser step on, its words through the
      // screen first, so what is kept is only what it handed on (SCV5); off, read as v0.33.7 read
      // it, the screen only once a picture went (SCV9). The stage and the page's kind are read off
      // the page as the browser wrote it, the same in both, so the two never disagree.
      const view = await viewOf(context, snapshot, input.session_id);
      // Where it got to is read again from what this picture shows, so the hand-back's stage and
      // total are the last picture's: the live cot's cart said ₹12,996 from a reading taken before
      // the drawer showed its ₹9,298 (XB8).
      await keepStage(context, input.session_id, view.stage, view.url);
      // The same reading already went by itself as a milestone (decision VS1): not twice.
      if (shownAsMilestone(input.session_id, view.fingerprint)) {
        return {
          sent: "A picture of this page already went to them when the browser reached it.",
        };
      }
      const pageSite = siteOf(hostOfAddress(view.url) ?? "");
      const site = pageSite || "the site";
      // A site's error or block page goes once a job (W21): what it showed is kept already, and
      // goes with the result only where the job finds nothing (SXS2-P3b-3).
      const verdict = view.kind.verdict;
      if (
        pageSite !== "" &&
        (verdict === "error" || verdict === "blocked") &&
        (runOf(input.session_id).refusalShown?.includes(pageSite) === true ||
          (await refusalShownInJob(context.session.auth, pageSite)))
      ) {
        const identity = taskWorkerIdentity(context.session.auth);
        const prompts = await turnPrompts({
          taskId: identity?.taskId,
          market: identity?.market ?? "",
        });
        return {
          sent: prompts.text("note/browser.refusal-kept", { site: pageSite })
            .text,
        };
      }
      // A picture of where the browser is goes while the job works only in a booking flow, as
      // code holds it (PCM5): a hotel ask asked which to book and got one hotel's
      // date picker, "Nothing is confirmed yet.", between "On it" and its answer. Elsewhere the
      // page's reading is kept and nothing goes: the answer is one message.
      if (
        !(await pictureGoesNow(context, input.session_id, view.stage?.stage))
      ) {
        traceMetric("cards.sent", 1, {
          kind: "milestone",
          outcome: "held_working",
        });
        const shownHeld = await viewOf(context, snapshot, input.session_id, {
          read: true,
        });
        const identity = taskWorkerIdentity(context.session.auth);
        const prompts = await turnPrompts({
          taskId: identity?.taskId,
          market: identity?.market ?? "",
        });
        return {
          sent: prompts.text("note/browser.picture-held").text,
          evidence_id: await recordEvidence(context, {
            kind: "page",
            source: "capture_browser_image",
            url: view.url,
            text: maskStandIns(evidenceOf(shownHeld, "picture")),
            // Words the screen's second reading let through steer (SRH25, L3).
            steers: shownHeld.released === true ? 1 : undefined,
          }),
        };
      }
      const bytes = await port.capture(
        input.session_id,
        { kind: "viewport" },
        ctl
      );
      // A review page is said only where code read one off this page (PO3).
      const caption = chosenMilestoneCaption({
        milestone: input.milestone,
        site,
        pressed: runOf(input.session_id).pressed.length > 0,
        stage: view.stage?.stage,
      });
      sendPicture(
        context.session.auth,
        { bytes, caption },
        `${input.session_id}:${input.milestone}:${view.fingerprint}`
      );
      // Its words through the screen before they are kept, so a page it held is kept as held and
      // backs no claim (TF22).
      const shown = await viewOf(context, snapshot, input.session_id, {
        read: true,
      });
      const evidenceId = await recordEvidence(context, {
        kind: "page",
        source: "capture_browser_image",
        url: view.url,
        // What the picture shows goes with it, so a claim about the page it proves can be checked
        // against it: the caption alone backed nothing, and the judge held such claims back (VB2).
        text: maskStandIns(
          `A picture of this page went to them, captioned: ${caption}\n${evidenceOf(shown, "picture")}`
        ),
        // Words the screen's second reading let through steer (SRH25, L3).
        steers: shown.released === true ? 1 : undefined,
      });
      return {
        sent: "A picture is on its way to them, unless enough have gone already.",
        caption,
        evidence_id: evidenceId,
      };
    }),
});
