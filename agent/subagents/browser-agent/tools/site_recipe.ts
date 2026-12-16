import { registeredTool } from "../lib/tool-results";
import { z } from "zod";
import {
  browsingAllowed,
  hostOfAddress,
  ownSiteOf,
} from "@core/browser/domains";
import { flowPattern, staleAfterFailures } from "@core/browser/recipes/recipe";
import { compileRecipe } from "@core/browser/recipes/record";
import type { CompileRefusal } from "@core/browser/recipes/record";
import { replayRecipe } from "@core/browser/recipes/replay";
import type { ReplayResult } from "@core/browser/recipes/replay";
import { offSite } from "@core/browser/steps";
import type { ElementTarget, PageAction } from "@core/ports/browser";
import { db } from "@db";
import { noteReplay, recipesForSite, saveRecipe } from "@db/services/recipes";
import { auditLater } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import {
  bindingNow,
  commitFieldsOf as sharedCommitFieldsOf,
  detailNotShared,
  learnedGoes,
  mayShare,
  paidByOn,
  pressCommitsByCode,
  pressedName,
  termsFor,
  withConfirm,
} from "../lib/commit";
import { showMilestone } from "../lib/milestones";
import { presentPage, viewOf } from "../lib/reading";
import {
  clearTrail,
  leaksFor,
  noteReplayed,
  noteTyped,
  trailOf,
} from "../lib/recipes/trail";
import { browserWork, runOf, updateRun } from "../lib/session";
import type { ownedBrowser } from "../lib/session";
import { pageOnSite, standingBrowser } from "../lib/standing";
import { siteVerdict } from "../lib/sites";
import { lookOnlyJob } from "../lib/look-only";
import {
  addressStepsIntoBooking,
  destinationStepsIntoBooking,
  pressStepsIntoBooking,
} from "@core/browser/look-only";
import { nameOnce } from "@core/browser/commit";

const inputSchema = z.object({
  session_id: z.string().min(1),
  /** list: the saved flows for the site the page is on. run: replay one. save: keep this run's. */
  action: z.enum(["list", "run", "save"]),
  /** The flow, in plain words joined by underscores, such as book_table. */
  flow: z.string().max(40).optional(),
  /** For run: what each slot holds this time, from the task. */
  values: z.record(z.string().max(40), z.string().max(300)).optional(),
});

type RecipeContext = Parameters<typeof ownedBrowser>[0] &
  Parameters<typeof presentPage>[0];

/** Why a recipe could not be kept, in words the model can act on. */
const refusalWords: Readonly<Record<CompileRefusal, string>> = {
  too_short: "There is not enough of a route in this run to keep.",
  not_confirmed:
    "Its last step was not confirmed, so this run is not one to keep.",
  no_receipt:
    "A booking or purchase is kept only once its final press was asked about, made and seen through.",
  secret_field:
    "This run went through a password, card or code field, so it is not kept.",
  personal_value:
    "Part of this route holds their own details, so it is not kept.",
  too_long: "This route is too long to keep.",
  not_an_address: "This run did not start at an address that can be kept.",
};

function onLedger(
  context: RecipeContext,
  type:
    | "browser.recipe_saved"
    | "browser.recipe_replayed"
    | "browser.recipe_stale",
  id: string,
  reasonCode?: string
) {
  const identity = taskWorkerIdentity(context.session.auth);
  if (!identity) return;
  auditLater({
    type,
    actor: { kind: "worker" },
    effectClass: "reversible",
    target: { kind: "browser_recipe", id },
    reasonCode,
    subject: identity.subjectHash,
    market: identity.market,
    channel: identity.channel,
    traceId: identity.traceId,
  });
}

/** What a replay stopped at, in words, with what to send for a press that commits them. */
function replayWords(id: string, result: ReplayResult, steps: number) {
  switch (result.outcome) {
    case "done":
      return {
        replayed: `All ${String(steps)} saved steps ran and were checked. Read the page below and carry on from it.`,
      };
    case "at_commit": {
      const { action, target } = result;
      const fields = commitFieldsOf(id, action, target);
      return {
        replayed: `${String(result.ran)} saved steps ran and were checked.`,
        commit: fields,
        next: `The next saved step presses "${fields.button}", which commits them, so it was not pressed. Send browser_act with action ${action.type === "press" ? `press, key ${action.key},` : "click,"} ref ${result.ref} and commit copied exactly, alone, so they are asked.`,
      };
    }
    case "failed":
      return {
        replayed: `${String(result.ran)} saved steps ran. Step ${String(result.step + 1)} was not as saved (${result.cause}), so it stopped there.`,
        next: "Carry on from this page yourself, step by step, with browser_act. Nothing was pressed twice.",
      };
    case "refused":
      switch (result.why) {
        case "slot_missing":
          return {
            replayed: `${String(result.ran)} saved steps ran.`,
            next: `It needs a value for ${result.slot ?? "a slot"}. Run it again from here with every value, or carry on yourself.`,
          };
        case "share_first":
          return {
            replayed: `${String(result.ran)} saved steps ran.`,
            next: `Their ${result.kind ?? "details"} go in only after share_details for this site. Ask with share_details, then carry on with browser_act.`,
          };
        default:
          return {
            replayed: `${String(result.ran)} saved steps ran.`,
            next: "The next saved step is not one this can take. Carry on yourself with browser_act.",
          };
      }
  }
  return { replayed: "Nothing ran." };
}

/** The commit fields for a press, exactly as `browser_act`'s gate will check them. */
function commitFieldsOf(id: string, action: PageAction, target: ElementTarget) {
  const ref = "ref" in action ? action.ref : undefined;
  const name =
    pressedName(
      {
        session_id: id,
        action: action.type,
        ref,
        key: action.type === "press" ? action.key : undefined,
      },
      target
    ) ?? target.name;
  const bound = withConfirm(
    target,
    ref === undefined ? undefined : runOf(id).confirms[ref]
  );
  // The gate's own fields, fees, terms, who pays and what is booked included, so browser_act
  // takes them on the first send (cold audit 239).
  return sharedCommitFieldsOf(
    bindingNow(bound, name),
    bound,
    name,
    paidByOn(id, bound),
    termsFor(id, bound),
    learnedGoes(id, bound, name)
  );
}

export default registeredTool("tool/site-recipe", {
  inputSchema,
  execute: (input, context) =>
    browserWork(async () => {
      // Where the browser stands, checked before anything is pressed or read (BW40).
      const { port, ctl, stack, scope, routing, page } = await standingBrowser(
        context,
        input.session_id
      );
      const id = input.session_id;
      const decision = await stack.authorize(
        // With its effect class, as the tool table states it: a tool that states none is
        // gated as the worst case and no rule allows it, so this always said no (VA4).
        {
          tool: "site_recipe",
          port: "browser",
          effectClass: "reversible",
          features: ["browserRecipes"],
        },
        ctl
      );
      if (decision.outcome !== "allow") {
        return {
          done: false,
          stop: "Saved routes are not used where this person is. Carry on with browser_act.",
        };
      }
      const market = routing.market;
      const site = ownSiteOf(hostOfAddress(page.url) ?? "");
      const flow = input.flow?.trim().toLowerCase();
      if (
        input.action !== "list" &&
        (flow === undefined || !flowPattern.test(flow))
      ) {
        throw new Error(
          "Name the flow in plain words joined by underscores, such as book_table."
        );
      }

      if (input.action === "list") {
        const saved = await recipesForSite(db, scope, market, site);
        return {
          site,
          flows: saved.flatMap((row) =>
            row.recipe
              ? [
                  {
                    flow: row.flow,
                    usable: row.status === "active",
                    steps: row.recipe.steps.length,
                    slots: row.recipe.slots,
                    went_through: row.successes,
                  },
                ]
              : []
          ),
          next:
            saved.length === 0
              ? "Nothing is saved for this site. Work it out with browser_act."
              : "Run one that fits the job with every slot's value from the task. One not usable has stopped matching the site: work it out with browser_act and save it again.",
        };
      }

      if (input.action === "save") {
        const trail = trailOf(id);
        const startHost = hostOfAddress(trail?.start ?? "") ?? "";
        if (!trail || ownSiteOf(startHost) !== site) {
          return {
            saved: false,
            why: "Nothing this run did on this site can be kept.",
          };
        }
        const made = compileRecipe(trail.steps, {
          site,
          flow: flow ?? "",
          start: trail.start,
          booking: runOf(id).loop.booking,
          leaks: leaksFor(id),
        });
        if ("refused" in made) {
          return { saved: false, why: refusalWords[made.refused] };
        }
        const row = await saveRecipe(db, {
          scope,
          market,
          recipe: made.recipe,
          now: Date.now(),
        });
        onLedger(
          context,
          "browser.recipe_saved",
          row.id,
          row.replaced ? "replaced" : "new"
        );
        clearTrail(id);
        return {
          saved: made.recipe.flow,
          site,
          steps: made.recipe.steps.length,
          slots: made.recipe.slots.map(({ name }) => name),
        };
      }

      const saved = (await recipesForSite(db, scope, market, site)).find(
        (row) => row.flow === flow
      );
      if (!saved?.recipe) {
        return {
          done: false,
          next: `Nothing is saved as ${flow ?? ""} for ${site}. Work it out with browser_act.`,
        };
      }
      if (saved.status !== "active") {
        return {
          done: false,
          next: `${flow ?? ""} on ${site} stopped matching the site after ${String(staleAfterFailures)} failed runs. Work it out with browser_act, then save it again.`,
        };
      }
      const { recipe } = saved;
      const values = input.values ?? {};
      // Their details go in only after a yes for this site, so ask before any step runs.
      const needs = recipe.slots.flatMap((slot) =>
        slot.personal !== undefined &&
        values[slot.name] !== undefined &&
        runOf(id).shared[site]?.includes(slot.personal) !== true
          ? [slot.personal]
          : []
      );
      if (needs.length > 0) {
        return {
          done: false,
          next: `Ask with share_details for ${site} first, for ${[...new Set(needs)].join(", ")}, then run it again.`,
        };
      }
      noteTyped(id, page.url, Object.values(values));
      // A look-only job stops before any step into a booking flow, as browser_act refuses one;
      // the replay hands that step back to it (cold audit 240).
      const lookOnly = await lookOnlyJob(context);
      const result = await replayRecipe({
        port,
        sessionId: id,
        ctl,
        recipe,
        values,
        guard: {
          commits: (action, target) => {
            const ref = "ref" in action ? action.ref : undefined;
            if (ref !== undefined && runOf(id).confirms[ref] !== undefined) {
              return true;
            }
            if (
              lookOnly &&
              (pressStepsIntoBooking(nameOnce(target.name)) ||
                destinationStepsIntoBooking(target.goesTo))
            ) {
              return true;
            }
            const name = pressedName(
              {
                session_id: id,
                action: action.type,
                ref,
                key: action.type === "press" ? action.key : undefined,
                text: action.type === "fill" ? action.text : undefined,
              },
              target
            );
            return name !== undefined && pressCommitsByCode(target, name);
          },
          mayShare: (target, kind) => mayShare(id, target, kind),
          detailNotShared: (target, text) => detailNotShared(id, target, text),
          mayGo: async (address) => {
            if (lookOnly && addressStepsIntoBooking(address)) return false;
            const host = hostOfAddress(address);
            if (!host || ownSiteOf(host) !== recipe.site) return false;
            if (offSite(runOf(id), host)) return false;
            return browsingAllowed((await siteVerdict(host)).policy);
          },
          ran: (step) => {
            noteReplayed(id, page.url, step);
          },
        },
      });

      updateRun(id, (run) => ({
        ...run,
        steps: run.steps + result.ran,
        site: run.site ?? recipe.site,
        last: { url: result.page.url, fingerprint: result.page.fingerprint },
        lastStepAt: Date.now(),
        loop:
          result.outcome === "at_commit"
            ? { ...run.loop, booking: true }
            : run.loop,
      }));
      if (result.outcome !== "refused") {
        const ok = result.outcome !== "failed";
        const counted = await noteReplay(db, {
          scope,
          id: saved.id,
          ok,
          now: Date.now(),
        });
        onLedger(context, "browser.recipe_replayed", saved.id, result.outcome);
        if (!ok && counted?.status === "stale") {
          onLedger(context, "browser.recipe_stale", saved.id, "failed_twice");
        }
      }
      // The page the replay ends on is read only where the browser stands where this job may be
      // (BW40), however the replay's steps left it.
      const { page: ended } = await pageOnSite(
        context,
        { port, ctl },
        id,
        result.page
      );
      const reading = await presentPage(context, id, ended, false, {
        capture: () => port.capture(id, { kind: "viewport" }, ctl),
      });
      // A page that is not what the site meant to serve is never a milestone (RR1).
      if (reading.milestone) {
        // The view `presentPage` made of this very reading (SCV-PV7): nothing is read again.
        const view = await viewOf(context, ended, id);
        await showMilestone(context, id, view, { port, stack, ctl });
      }
      return {
        ...replayWords(id, result, recipe.steps.length),
        evidence_id: reading.evidence_id,
        url: reading.url,
        note: reading.note,
        stop: reading.stop,
        page: reading.page,
      };
    }, context),
});
