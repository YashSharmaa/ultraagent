import { registeredTool } from "../lib/tool-results";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import {
  browsingAllowed,
  hostOfAddress,
  ownSiteOf,
  sayableSite,
} from "@core/browser/domains";
import {
  createBrowserSession,
  deleteBrowserSession,
  listBrowserSessions,
} from "@db/services/browsers";
import { recordBrowserTraceDomains } from "@db/services/browser-traces";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { logFailure } from "@agent/lib/messaging/trace";
import {
  staySearchEvidence,
  staySearchSource,
} from "@core/orchestration/priced";
import { requireOwnedBrowserSession } from "../lib/owned-browser";
import { shownDetailKindsOf } from "@db/services/vault";
import { knowDetail } from "../lib/known-details";
import {
  browserWork,
  endRun,
  startRun,
  updateRun,
  workerBrowser,
} from "../lib/session";
import { sitesOfJourney } from "../lib/standing";
import type { FollowedHow } from "../lib/session";
import type { Journey } from "@core/ports/browser";
import { keptSignIn } from "../lib/signin";
import { inTheirMarketFor, siteVerdict, verdictWords } from "../lib/sites";
import {
  domainFromUrl,
  harvestBrowserTraceDomains,
} from "../lib/trace/domains";
import { toolWords } from "@agent/lib/registry/define";

const manageBrowsersWords = toolWords("tool/manage-browsers");

/**
 * A hotel search on their dates (decision FS1): code asks the market's stays port for its search's
 * own address with the place, the days and the guests in it, so the browser opens on that search's
 * results for those dates and never spends its calls on a calendar.
 */
const hotelSearchSchema = z
  .object({
    place: z
      .string()
      .trim()
      .min(2)
      .max(120)
      .describe(manageBrowsersWords.parameter("hotel_search.place")),
    check_in: formats
      .isoDate()
      .describe(manageBrowsersWords.parameter("hotel_search.check_in")),
    check_out: formats
      .isoDate()
      .describe(manageBrowsersWords.parameter("hotel_search.check_out")),
    adults: z.number().int().min(1).max(12).default(2),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .optional()
      .describe(manageBrowsersWords.parameter("hotel_search.currency")),
  })
  .describe(manageBrowsersWords.parameter("hotel_search"));

const inputSchema = z.object({
  action: z.enum(["create", "list", "get", "delete"]),
  session_id: z.string().optional(),
  /** Where it opens. http or https on the one site this job is about. */
  start_url: z.string().optional(),
  hotel_search: hotelSearchSchema.optional(),
  viewport_width: z.number().int().min(320).max(2560).optional(),
  viewport_height: z.number().int().min(320).max(2560).optional(),
  /**
   * How long it may sit idle before it closes, from a minute to an hour; 10 minutes when left out.
   * A question to them holds it by itself for as long as their answer counts (BA-HOLD-TIMEOUT).
   */
  timeout_seconds: z
    .number()
    .int()
    .min(60)
    .max(3600)
    .optional()
    .describe(manageBrowsersWords.parameter("timeout_seconds")),
});

/** The day a stay starts may not be before yesterday, wherever they are, nor more than a year on. */
function stayDaysRefusal(search: z.infer<typeof hotelSearchSchema>) {
  const checkIn = Date.parse(`${search.check_in}T00:00:00Z`);
  const checkOut = Date.parse(`${search.check_out}T00:00:00Z`);
  const nights = Math.round((checkOut - checkIn) / 86_400_000);
  if (!Number.isFinite(nights) || nights < 1) {
    return "check_out must be after check_in. Ask them the days if the assignment does not give them.";
  }
  if (nights > 30) {
    return "That stay is over 30 nights, which the hotel search does not take. Search the first part, and say so.";
  }
  const yesterday = Date.now() - 2 * 86_400_000;
  if (checkIn < yesterday || checkIn > Date.now() + 366 * 86_400_000) {
    return "check_in is in the past or over a year away. Take the days from the assignment, with this year or next.";
  }
  return undefined;
}

/**
 * The hotel search's own address for their place and dates, from the market's stays port: its
 * first offer that is a link (Google Hotels' structured search, FS1). Undefined where the market's
 * port gives no link, so the worker opens the search and types them instead.
 */
async function hotelSearchAddress(
  stack: Awaited<ReturnType<typeof workerBrowser>>["stack"],
  ctl: Awaited<ReturnType<typeof workerBrowser>>["ctl"],
  search: z.infer<typeof hotelSearchSchema>
) {
  const found = await stack.stays
    .search(
      {
        near: search.place,
        checkIn: search.check_in,
        checkOut: search.check_out,
        guests: search.adults,
        rooms: 1,
        currency: search.currency,
      },
      ctl
    )
    .catch(() => undefined);
  return found?.offers.find(
    (offer) => offer.completion === "link" && offer.link !== undefined
  )?.link;
}

/**
 * The job's site from where its start address's own journey rests (BW46, BW51): the start address
 * is an act allowed to leave, so wherever its journey went by the end of its own wait (each
 * redirect, a page that sent itself on) is that act's. Where it rests on another site than the one
 * their words named, that site, once the domain table allows every site of the journey and the
 * market allows the landing as it allowed the start; the named site otherwise. `from` records how
 * it was reached.
 */
async function startLanding(
  browser: {
    readonly stack: Awaited<ReturnType<typeof workerBrowser>>["stack"];
    readonly ctl: Awaited<ReturnType<typeof workerBrowser>>["ctl"];
    readonly journey: Journey | undefined;
    readonly url: string | undefined;
  },
  host: string | undefined
): Promise<{
  readonly site: string | undefined;
  readonly from?: FollowedHow | undefined;
  /** Set where the landing may not be kept: the words to say, where there are any. */
  readonly stopped?: { readonly words: string | undefined } | undefined;
}> {
  const named = host ? ownSiteOf(host) : undefined;
  const hops = (browser.journey?.hops ?? []).filter(({ late }) => !late);
  const end = hops.at(-1)?.url;
  const endHost = end === undefined ? undefined : hostOfAddress(end);
  const restsHost =
    browser.url === undefined ? undefined : hostOfAddress(browser.url);
  if (
    named === undefined ||
    endHost === undefined ||
    endHost === "" ||
    restsHost === undefined ||
    ownSiteOf(restsHost) !== ownSiteOf(endHost) ||
    ownSiteOf(endHost) === named
  ) {
    return { site: named };
  }
  const through = [
    ...new Set(
      hops.flatMap(({ url }) => {
        const at = hostOfAddress(url);
        return at === undefined || at === "" ? [] : [at];
      })
    ),
  ];
  for (const at of through) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each site of the chain, in its order.
    const verdict = await siteVerdict(at);
    if (!browsingAllowed(verdict.policy)) {
      return { site: named, stopped: { words: verdictWords(verdict, at) } };
    }
  }
  const decision = await browser.stack.authorize(
    { port: "browser", browserAddress: end },
    browser.ctl
  );
  if (decision.outcome !== "allow") {
    return {
      site: named,
      stopped: {
        words: `The browser can't stay where ${sayableSite(host ?? "")} sent it here. Hand back the link and say so in one line.`,
      },
    };
  }
  return {
    site: ownSiteOf(endHost),
    from: {
      site: named,
      act: "start",
      through: sitesOfJourney(hops),
    },
  };
}

function viewportOf(input: z.infer<typeof inputSchema>) {
  const { viewport_width: width, viewport_height: height } = input;
  if (width === undefined && height === undefined) return undefined;
  if (width === undefined || height === undefined) {
    throw new Error(
      "Give both viewport_width and viewport_height, or neither."
    );
  }
  return { width, height };
}

export default registeredTool("tool/manage-browsers", {
  inputSchema,
  execute: (input, context) =>
    browserWork(
      async () => {
        const { scope, port, ctl, stack } = await workerBrowser(context);
        switch (input.action) {
          case "create": {
            const search = input.hotel_search;
            const refused =
              search === undefined ? undefined : stayDaysRefusal(search);
            if (refused !== undefined)
              return { opened: false, stopped: refused };
            const searched =
              search === undefined
                ? undefined
                : await hotelSearchAddress(stack, ctl, search);
            if (search !== undefined && searched === undefined) {
              return {
                opened: false,
                stopped:
                  "There is no hotel search address for these dates here. Create the browser with the hotel search's start_url, and type the place and the dates into it before reading any results.",
              };
            }
            // On the flight search's own site, the market's country, language and currency (RR8).
            const asked = searched ?? input.start_url;
            const startUrl =
              asked === undefined
                ? undefined
                : await inTheirMarketFor(asked, ctl.market);
            const host =
              startUrl === undefined ? undefined : hostOfAddress(startUrl);
            if (startUrl !== undefined && host === undefined) {
              throw new Error("That start_url is not an address.");
            }
            if (host) {
              const verdict = await siteVerdict(host);
              if (!browsingAllowed(verdict.policy)) {
                return {
                  opened: false,
                  stopped: verdictWords(verdict, host),
                  link: startUrl,
                };
              }
              // A real site only where the market browses real sites now (decision RV1).
              const decision = await stack.authorize(
                { port: "browser", browserAddress: startUrl },
                ctl
              );
              if (decision.outcome !== "allow") {
                // Only a real-site refusal is said as one; any other refusal says its own reason.
                const realSites = decision.reasons.some(({ code }) =>
                  code.startsWith("toggle.real_sites_")
                );
                return {
                  opened: false,
                  stopped: realSites
                    ? `Here the browser works on test sites only, and ${ownSiteOf(host)} is a real site. Hand back the link so they can do it themselves there, and say so in one line.`
                    : `The browser can't open ${ownSiteOf(host)} here (${decision.reasons[0]?.detail ?? "not allowed"}). Hand back the link and say so in one line.`,
                  link: startUrl,
                };
              }
            }
            const viewport = viewportOf(input);
            // A sign-in they asked us to keep on this site goes back in first (decision BW14).
            const restore = await keptSignIn(scope, ctl.market, startUrl);
            const request = {
              workspaceId: scope.workspaceId,
              persistProfile: false,
              takeoverExpected: false,
              startUrl,
              viewport,
              // The port's own idle time, which an adapter caps at what it allows.
              idleTimeoutSec: input.timeout_seconds,
            };
            const session = await port.create(
              restore ? { ...request, restore } : request,
              ctl
            );
            // The job's site is where the start address's own journey rests (BW46, BW51): the
            // egress guard held every hop, and the domain table and the market's real-site rule
            // hold for each site the journey went through, here.
            const landed = await startLanding(
              { stack, ctl, journey: session.journey, url: session.url },
              host
            );
            if (landed.stopped !== undefined) {
              await port.destroy(session.id, ctl).catch(() => undefined);
              return {
                opened: false,
                stopped: landed.stopped.words,
                link: startUrl,
              };
            }
            try {
              await createBrowserSession(scope, {
                createdAt: session.createdAt,
                sessionId: session.id,
                workerSessionId: context.session.id,
                // So it closes when the task ends, whether or not the model deletes it.
                taskId: taskWorkerIdentity(context.session.auth)?.taskId,
              });
            } catch (cause) {
              await port.destroy(session.id, ctl).catch(() => undefined);
              throw cause;
            }
            startRun(session.id, landed.site, landed.from);
            // The start address is an act allowed to leave: in transit until the worker first
            // looks (BW51).
            if (session.journey !== undefined) {
              const { act } = session.journey;
              updateRun(session.id, (run) => ({
                ...run,
                transit: { act, how: "start" },
              }));
            }
            // Their own details, held in the browser as hashes, so a page that shows one as text
            // (a signed-in header's name) is painted over on every picture (GAP-73, FN10).
            // And known by their kind, so the share gate knows one by its value whatever a page's
            // field calls it (BW55): kept as keyed hashes in this process alone.
            // Read inside the chain, so a vault that cannot say leaves the browser as it was.
            await Promise.resolve()
              .then(() => shownDetailKindsOf(scope))
              .then((details) => {
                for (const { value, kind } of details) {
                  knowDetail(session.id, value, kind);
                }
                const values = [...new Set(details.map(({ value }) => value))];
                return values.length > 0
                  ? port.sealShown?.(session.id, values, ctl)
                  : undefined;
              })
              .catch(() => undefined);
            // The dates the stay was searched for, as our code opened them: what the answer's
            // price lines are said for (STY3), never a model's reading of the page.
            if (search !== undefined) {
              await recordEvidence(context, {
                kind: "tool_result",
                source: staySearchSource,
                text: staySearchEvidence({
                  place: search.place,
                  checkIn: search.check_in,
                  checkOut: search.check_out,
                  adults: search.adults,
                }),
              }).catch((cause: unknown) => {
                logFailure("browser stay search", cause);
              });
            }
            const domain = startUrl ? domainFromUrl(startUrl) : undefined;
            if (domain) {
              await recordBrowserTraceDomains(scope, context.session.id, [
                domain,
              ]).catch(() => undefined);
            }
            return {
              opened: true,
              session_id: session.id,
              next:
                search === undefined
                  ? "Call browser_snapshot to read the page."
                  : `Call browser_snapshot: it opens on the hotel search's results for ${search.check_in} to ${search.check_out}, with those dates already set, so read the hotels and call report_options. Never set the dates again on its calendar.`,
            };
          }
          case "list": {
            const records = await listBrowserSessions(scope);
            const open = await Promise.all(
              records.map(async ({ sessionId }) => {
                const found = await port.get(sessionId, ctl);
                if (!found) await deleteBrowserSession(scope, sessionId);
                return found ? { session_id: found.id } : null;
              })
            );
            return { browsers: open.filter((entry) => entry !== null) };
          }
          case "get": {
            if (!input.session_id) throw new Error("Give a session_id.");
            await requireOwnedBrowserSession(scope, input.session_id);
            const found = await port.get(input.session_id, ctl);
            return found
              ? { session_id: found.id, open: true }
              : { session_id: input.session_id, open: false };
          }
          case "delete": {
            if (!input.session_id) throw new Error("Give a session_id.");
            const record = await requireOwnedBrowserSession(
              scope,
              input.session_id
            );
            // Not while they drive it: their page is not closed under them (requirement R2, RC2).
            // It still closes when the job ends or their hold runs out.
            if (record.heldBy === "person") {
              return "They have this browser now. Do nothing with it until hand_to_person returns.";
            }
            await harvestBrowserTraceDomains(
              scope,
              record.workerSessionId ?? context.session.id,
              {
                createdAt: record.createdAt,
                sessionId: record.sessionId,
                port,
                ctl,
              }
            );
            await port.destroy(input.session_id, ctl);
            await deleteBrowserSession(scope, input.session_id);
            endRun(input.session_id, ctl.market);
            return "Browser closed.";
          }
        }
        throw new Error("Unsupported browser management action.");
      },
      context,
      { opening: true }
    ),
});
