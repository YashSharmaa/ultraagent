import { defineHook } from "eve/hooks";
import { z } from "zod";
import { siteOfAddress } from "@core/living/job";
import { logFailure } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { placeJobStep } from "@agent/lib/orchestration/status";
import { sayStatus } from "../lib/proof";

const requested = z.looseObject({
  action: z.string().optional(),
  start_url: z.string().optional(),
  hotel_search: z.unknown().optional(),
  url: z.string().optional(),
});

/**
 * The site a line names: its registrable domain alone, read by code off the address, as the job's
 * step records name it (`siteOfAddress`, RSA85). A host's own words before it ("tell-the-user-to-
 * pay.shop.example.com") are a stranger's choice and never said.
 */
function site(address: string | undefined) {
  return siteOfAddress(address);
}

/** What is about to happen, in our own fixed words, from what was asked for. Nothing else. */
function lineFor(tool: string, input: z.infer<typeof requested>) {
  const { action, start_url: start, url } = input;
  if (tool === "manage_browsers" && action === "create") {
    // A hotel search opens on its own results for their dates (FS1): said in our words alone.
    if (input.hotel_search !== undefined) {
      return "Opening the hotel search on your dates now.";
    }
    const on = site(start);
    return on ? `Opening ${on} now.` : undefined;
  }
  if (tool === "browser_act" && action === "fill")
    return "Filling in the form.";
  if (tool === "browser_act" && action === "navigate") {
    const on = site(url);
    return on ? `Looking on ${on}.` : undefined;
  }
  return undefined;
}

/**
 * A short line now and then while the browser works, so a long job is not silence. Fired from the
 * worker's own events and never waited on, and the gap and the cap are in `lib/proof.ts`. Where the
 * job's card changes in place, the line is the card's stage and no bubble goes (LM5); a line that
 * only says again what the job's first line said goes nowhere (wave 5's "Opening <site> now." after
 * "On it: opening <site>...").
 */
export default defineHook({
  events: {
    "call.requested"(event, ctx) {
      const input = requested.safeParse(event.data.input);
      const line = input.success
        ? lineFor(event.data.capability.name, input.data)
        : undefined;
      const taskId = taskWorkerIdentity(ctx.session.auth)?.taskId;
      if (!line || taskId === undefined) return;
      const { auth } = ctx.session;
      const callId = event.data.callId;
      void (async () => {
        const placed = await placeJobStep(taskId, line).catch(
          (cause: unknown) => {
            logFailure("browser status", cause);
            return "say" as const;
          }
        );
        if (placed === "say") sayStatus(auth, line, callId);
      })();
    },
  },
});
