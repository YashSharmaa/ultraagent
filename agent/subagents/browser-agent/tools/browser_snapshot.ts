import { registeredTool } from "../lib/tool-results";
import { z } from "zod";
import { countCall } from "@core/browser/loop";
import { showMilestone } from "../lib/milestones";
import { presentPage, viewOf } from "../lib/reading";
import { browserWork, updateRun } from "../lib/session";
import { standingBrowser } from "../lib/standing";

const inputSchema = z.object({ session_id: z.string().min(1) });

export default registeredTool("tool/browser-snapshot", {
  inputSchema,
  execute: (input, context) =>
    browserWork(async () => {
      // Where the browser stands, checked before a word of the page is read (BW40).
      const {
        port,
        ctl,
        stack,
        page: snapshot,
        followed,
      } = await standingBrowser(context, input.session_id);
      updateRun(input.session_id, (run) => ({
        ...run,
        loop: countCall(run.loop),
      }));
      const reading = await presentPage(
        context,
        input.session_id,
        snapshot,
        true,
        {
          capture: () =>
            port.capture(input.session_id, { kind: "viewport" }, ctl),
        }
      );
      // A block, an error, a check or an empty page is never a milestone captioned as results (RR1).
      if (reading.milestone) {
        // The view `presentPage` made of this very reading (SCV-PV7): nothing is read again.
        const view = await viewOf(context, snapshot, input.session_id);
        await showMilestone(context, input.session_id, view, {
          port,
          stack,
          ctl,
        });
      }
      // Where the act before this read was followed to, and how, said before the page (BW51).
      return followed === undefined
        ? reading
        : {
            ...reading,
            note:
              reading.note === undefined
                ? followed
                : `${followed} ${reading.note}`,
          };
    }),
});
