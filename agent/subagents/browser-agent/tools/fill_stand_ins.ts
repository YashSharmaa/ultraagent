/**
 * Made-up stand-ins in a details form, so a booking reaches the page that shows its total with
 * nothing of theirs given to the site, and one question then covers their details and the final
 * press at that total (decision WQ3, BW18's remainder). The values are fixed in
 * `core/browser/stand-ins.ts`: no model writes them, and nothing of theirs is in them, so this asks
 * nothing. It types only into fields that take text and hold no secret, and never once the person
 * has said yes to that site, when their own details belong there.
 *
 * Off unless the market turns `features.bookingStandIns` on (audit of wave 3c VA4), until the
 * founders confirm WQ3. Each field it fills is recorded (VA3), so `share_details` puts their own
 * details into every one of them, and a recipe keeps the fill at its place in the route with
 * their detail as its slot and never the stand-in.
 */
import { registeredTool } from "../lib/tool-results";
import { z } from "zod";
import { hostOfAddress, ownSiteOf } from "@core/browser/domains";
import { standInFor, takesStandIn } from "@core/browser/stand-ins";
import { personalKindOf } from "@core/browser/steps";
import { noteActed } from "../lib/recipes/trail";
import { browserWork, runOf, updateRun } from "../lib/session";
import { standingBrowser } from "../lib/standing";
import { noteStandIns } from "../lib/stand-ins";
import { lookOnlyJob } from "../lib/look-only";
import { lookOnlyRefusal } from "@core/browser/look-only";

const detailSchema = z.enum(["name", "email", "phone", "address", "birthday"]);

const inputSchema = z.object({
  session_id: z.string().min(1),
  /** Each field of the form that wants one of their details, by its ref in the latest reading. */
  fields: z
    .array(z.object({ ref: z.string().min(1).max(16), detail: detailSchema }))
    .min(1)
    .max(6),
});

export default registeredTool("tool/fill-stand-ins", {
  inputSchema,
  execute: (input, context) =>
    browserWork(async () => {
      // Where the browser stands, checked before anything is typed (BW40).
      const {
        port,
        ctl,
        stack,
        page: snapshot,
      } = await standingBrowser(context, input.session_id);
      // Stand-ins carry a booking past its details form, and only a booking (FRS3): a look-only
      // ask (find, recommend, compare) never fills one.
      if (await lookOnlyJob(context)) throw new Error(lookOnlyRefusal);
      const allowed = await stack.authorize(
        {
          tool: "fill_stand_ins",
          port: "browser",
          effectClass: "reversible",
          features: ["bookingStandIns"],
        },
        ctl
      );
      if (allowed.outcome !== "allow") {
        throw new Error(
          "Stand-ins are not used where this person is. Ask with share_details. Nothing was typed."
        );
      }
      const site = ownSiteOf(hostOfAddress(snapshot.url) ?? "");
      const run = runOf(input.session_id);
      if ((run.shared[site] ?? []).length > 0 || run.bookAt?.site === site) {
        throw new Error(
          `They said yes to giving ${site} their details, so their own go in, with browser_act. Nothing was typed.`
        );
      }
      // Tried here, so share_details asks on this site from now on, whether or not these go in.
      updateRun(input.session_id, (now) => ({
        ...now,
        standIns: [...new Set([...(now.standIns ?? []), site])],
      }));
      // Every field is checked before any is typed, so a list is all stand-ins or nothing.
      const targets = await Promise.all(
        input.fields.map(async ({ ref, detail }) => {
          const found = await port.target(input.session_id, { ref }, ctl);
          if (
            !found ||
            !found.enabled ||
            !takesStandIn(found, detail, personalKindOf(found.fieldKind, ""))
          ) {
            throw new Error(
              `${ref} is not a field for their ${detail} that takes text. Nothing was typed.`
            );
          }
          return { ref, detail, found };
        })
      );
      noteStandIns(input.session_id, site, snapshot, targets);
      for (const { ref, detail, found } of targets) {
        const action = { type: "fill", ref, text: standInFor(detail) } as const;
        // oxlint-disable-next-line eslint/no-await-in-loop -- One field at a time, in the form's order.
        const outcome = await port.act(input.session_id, action, ctl);
        // At its place in the route, with their detail as the slot. The stand-in is not kept as
        // something typed: it is not theirs, and their own value replaces it (VA3).
        noteActed(input.session_id, {
          action: { type: "fill", ref, text: "" },
          before: snapshot,
          after: snapshot,
          target: found,
          verification: "confirmed",
          navigated: outcome.navigated,
          commit: false,
          receipt: false,
          personal: detail,
        });
      }
      return {
        filled: targets.length,
        site,
        next: "Stand-ins are in, and nothing of theirs. Continue with browser_act to the page with the total. If the job is only to reach the last step, stop there and say placeholder details were used to see the total, with no link to that page. If it books, call share_details there with every detail the form needs and that page's total as book_total.",
      };
    }),
});
