/**
 * What production keeps of each browser step and each browser call that did not go through
 * (BW22 to BW24): closed codes, whole numbers and a site's registrable domain, never a
 * page's or a person's words, a path or a query. The span attributes these fill are closed against
 * the same lists in `core/telemetry/counters.ts`, so nothing off them is ever stored.
 */
import type { FieldBlock } from "../ports/browser";
import { siteOf } from "./domains";

/** Where the step acted: the page itself, or inside one of its frames (a ref such as `f2:e5`). */
export const stepFrameKinds = ["page", "frame"] as const;

/**
 * Where the step left the browser: on the same document, on a new one of the same site, or on
 * another site (a site they gave, or a seller's own site a press handed the booking on to, in a new
 * tab or by a redirect, QB1). The adapter follows a new tab itself, so a tab and a redirect read the
 * same here.
 */
export const stepFollows = ["none", "navigated", "left_site"] as const;

/**
 * Why a browser worker's tool, or a page fetch, did not go through, as its `tool.execute` span
 * says it (BW23). Each is one rule or one failure of ours; `other` is anything else, which a
 * rising count of says a code is missing.
 *
 * - `one_site`: the job stays on its site (QB1); `look_only`: a look-only job never steps into a
 *   booking (FRS3); `commit_gate`: the commit gate held the press or the page changed since their
 *   yes (BW3, `lib/commit.ts`); `press_once`: a press that landed is never sent again (AV2);
 *   `share_gate`: a detail of theirs before `share_details`; `secret_field`: a password, card or
 *   code field; `bad_input`: not an address, a ref no longer on the page, a line break for a
 *   one-line field.
 * - `request_policy`: the browser's own request policy or egress guard refused an address (the
 *   adapter folds both into one refusal); `paced`: a site's budget kept the browser away;
 *   `site_refused`: the site itself dropped the browser's connection (BR2);
 *   `read_gate`: a page fetch whose link nobody vouched for; `tool_gate`: any other tool's own
 *   approval policy said no; `declined`: the person said no.
 * - `service_failed`: the browser service failed the call (`browser.pod_failed`);
 *   `service_unreachable`: it did not answer; `service_busy`: no browser free; `browser_gone`:
 *   the browser had closed; `person_holds`: the person holds it now; `unavailable`: the market has
 *   no browser for them; `time_limit`: the call was stopped for time.
 * - A field that took nothing, by why, as the field ladder found it on the page (BW27):
 *   `field_hidden`, `field_disabled`, `field_read_only`, `field_covered`, `field_detached`,
 *   `field_unstable`, `not_a_field`, and `field_not_set` where every way in acted and the field
 *   still did not hold it; `option_missing`: the list had no such choice; `focus_moved`: focus was
 *   elsewhere when a key would have gone; `page_timeout`: a wait on the page ran out on no field's
 *   account; `held_link`: a link off the site in a passage the screen held (BW30);
 *   `unread_link`: a link off the site with no proof a read of the screen passed its line (BW33);
 *   `released_link`: a link off the site on a line the decision layer's second reading let through,
 *   which is no proof for leaving the site (SRH25);
 *   `left_site`: a fill or a choice that took the page to another site by itself (BW36);
 *   `off_site`: at the start of a call the browser stood on a site this job may not be on, however
 *   it got there (a timer after a press, a page that replaced itself), so it was taken back and
 *   nothing was done or read (BW40); `detail_gate`: a step whose page tried to send one of their
 *   details to another site with it, stopped before it left (BW53);
 *   `step_failed`: the driver could not finish the step on the page, said in the port's own
 *   words, never the driver's (BW34).
 */
export const toolStopReasons = [
  "one_site",
  "look_only",
  "commit_gate",
  "press_once",
  "share_gate",
  "secret_field",
  "bad_input",
  "request_policy",
  "paced",
  "site_refused",
  "read_gate",
  "tool_gate",
  "declined",
  "service_failed",
  "service_unreachable",
  "service_busy",
  "browser_gone",
  "person_holds",
  "unavailable",
  "time_limit",
  "field_hidden",
  "field_disabled",
  "field_read_only",
  "field_covered",
  "field_detached",
  "field_unstable",
  "not_a_field",
  "field_not_set",
  "option_missing",
  "focus_moved",
  "page_timeout",
  "held_link",
  "unread_link",
  "released_link",
  "left_site",
  "off_site",
  "detail_gate",
  "step_failed",
  "other",
] as const;
export type ToolStopReason = (typeof toolStopReasons)[number];

/** A field's block as its stop's code (BW27): `not_a_field` as itself, the rest `field_<block>`. */
export function fieldStopReason(block: FieldBlock): ToolStopReason {
  return block === "not_a_field" ? "not_a_field" : `field_${block}`;
}

/** The prefix of an error's name that carries a stop's code across eve's call record. */
const stopNamePrefix = "stop.";

/**
 * The name a thrown error carries so its call's span can say why (BW23). eve keeps a thrown
 * error's name beside the call as it settles, in whichever process that is, and never shows it to
 * the model, which reads the message alone.
 */
export function stopErrorName(reason: ToolStopReason) {
  return `${stopNamePrefix}${reason}`;
}

/** Errors of others' that still say which of ours it was, by their class's own name. */
const reasonByErrorName: ReadonlyMap<string, ToolStopReason> = new Map([
  ["BrowserWithPersonError", "person_holds"],
  ["BrowsingUnavailableError", "unavailable"],
  ["AbortError", "time_limit"],
  ["TimeoutError", "time_limit"],
  ["PortError", "service_failed"],
]);

/**
 * Why a call that did not complete did not, from what its record keeps: how it settled, the thrown
 * error's name, and whether a policy or a person said no. Undefined for a call that completed.
 */
export function toolStopReasonOf(input: {
  readonly tool: string;
  readonly outcome: string | undefined;
  readonly errorName?: string | undefined;
  /** For a call said no to: a policy's, or a person's answer. */
  readonly refusedBy?: "policy" | "person" | undefined;
}): ToolStopReason | undefined {
  if (input.outcome === "completed") return undefined;
  if (input.outcome === "rejected") {
    if (input.refusedBy === "person") return "declined";
    if (input.tool === "browser_act") return "commit_gate";
    if (input.tool === "web_fetch") return "read_gate";
    return "tool_gate";
  }
  const name = input.errorName ?? "";
  if (name.startsWith(stopNamePrefix)) {
    const code = name.slice(stopNamePrefix.length);
    return toolStopReasons.find((reason) => reason === code) ?? "other";
  }
  return reasonByErrorName.get(name) ?? "other";
}

/** A registrable domain's shape: two or three labels of letters, digits and dashes, and no more. */
export const registrableDomainPattern =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,2}[a-z]{2,63}$/u;

/**
 * A host's site as its registrable domain, for a step's span, or nothing: never a subdomain past
 * the site, a path, a query or an address by number.
 */
export function stepSiteOf(host: string | undefined) {
  if (host === undefined || host === "") return undefined;
  const site = siteOf(host);
  return registrableDomainPattern.test(site) ? site : undefined;
}

/** Where a ref sits: inside a frame (`f2:e5`) or on the page itself (`e5`). */
export function frameKindOf(ref: string | undefined) {
  if (ref === undefined) return undefined;
  return /^\*?\[?f\d{1,3}:/u.test(ref) ? "frame" : "page";
}
