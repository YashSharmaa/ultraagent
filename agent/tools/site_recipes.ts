/**
 * The routes saved through sites for them (wave 3c M, decision REC5), in chat: what is kept, and
 * deleting it when they ask. On the request only when they have one in this market, read once a
 * turn, so it costs nobody else a tool (decision IC2), and needing no browser, because taking a
 * saved route away only ever takes away. Each deletion is on the ledger, by flow and never by step.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { hostOfAddress, siteOf } from "@core/browser/domains";
import { db } from "@db";
import { deleteRecipes, recipesOf } from "@db/services/recipes";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { endingApproval } from "@agent/lib/messaging/taint";
import { auditLater } from "@agent/lib/messaging/trace";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";
import { holdsOrUnknown } from "@agent/lib/tool-scope";
import { registeredTool } from "@agent/lib/registry/define";

/** Whose routes, in which market: the person driving this turn, and nobody else. */
function ownerOf(auth: Parameters<typeof turnAttributes>[0]) {
  const turn = turnAttributes(auth);
  const principal = auth.current;
  if (!turn || !principal) return undefined;
  return { turn, scope: scopeFromPrincipal(principal) };
}

/** A site as they might type it: a name, a host or an address. */
const siteNamed = (said: string) =>
  siteOf(hostOfAddress(said.trim()) ?? said.trim().toLowerCase());

const listRecipes = registeredTool("tool/site-recipes-list", {
  availableInSubagents: false,
  inputSchema: z.object({}),
  async execute(_input, context) {
    const owner = ownerOf(context.session.auth);
    if (!owner) return { saved: [] };
    const rows = await recipesOf(db, owner.scope, owner.turn.market);
    return {
      saved: rows.map((row) => ({
        site: row.site,
        flow: row.flow.replaceAll("_", " "),
        in_use: row.status === "active",
        times_used: row.successes,
      })),
      note: "These hold the site's buttons and fields, and none of their details.",
    };
  },
});

const deleteSiteRecipesInput = z.object({
  site: z.string().max(300).optional(),
  flow: z.string().max(60).optional(),
  all: z.boolean().optional(),
});

export const deleteSiteRecipes = registeredTool("tool/site-recipes-delete", {
  availableInSubagents: false,
  inputSchema: deleteSiteRecipesInput,
  // A page can name a site to delete as easily as they can: on a turn that read something, a delete
  // their own words do not say is asked first (SAF20, H3).
  approval: endingApproval<z.infer<typeof deleteSiteRecipesInput>>(
    "site-recipes-delete",
    // Neither a site nor all deletes nothing, so it is not asked about (the cold check, SAF20).
    ({ site, all }) =>
      site === undefined && all !== true
        ? undefined
        : {
            verb: "delete",
            what:
              site === undefined
                ? "the steps I kept for every site"
                : `the steps I kept for ${site}`,
          }
  ),
  async execute(input, context) {
    const owner = ownerOf(context.session.auth);
    if (!owner) return { deleted: 0 };
    if (input.site === undefined && input.all !== true) {
      return {
        deleted: 0,
        note: "Say which site, or all of them. Nothing was deleted.",
      };
    }
    const gone = await deleteRecipes(db, {
      scope: owner.scope,
      market: owner.turn.market,
      site: input.site === undefined ? undefined : siteNamed(input.site),
      flow:
        input.flow === undefined
          ? undefined
          : input.flow
              .trim()
              .toLowerCase()
              .replace(/[\s-]+/gu, "_"),
    });
    for (const row of gone) {
      auditLater({
        type: "browser.recipe_deleted",
        actor: { kind: "user" },
        effectClass: "reversible",
        target: { kind: "browser_recipe", id: row.id },
        subject: owner.turn.subjectHash,
        market: owner.turn.market,
        channel: owner.turn.channel,
        traceId: owner.turn.traceId,
      });
    }
    return {
      deleted: gone.length,
      sites: [...new Set(gone.map(({ site }) => site))],
    };
  },
});

export default defineDynamic(async (context) => {
  const owner = ownerOf(context.session.auth);
  const any = await context.memo(
    ["site-recipes", context.turn?.id ?? null],
    () =>
      holdsOrUnknown(async () =>
        owner
          ? (await recipesOf(db, owner.scope, owner.turn.market)).length > 0
          : false
      )
  );
  return any
    ? {
        "site-recipes-list": listRecipes,
        "site-recipes-delete": deleteSiteRecipes,
      }
    : null;
});
