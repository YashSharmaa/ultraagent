/**
 * The rules `pnpm bench:real-sites` runs under, kept apart so each can be tested without a
 * browser: which sites it may open, what robots.txt says, how often, and the closed list of
 * reasons a run can fail. It reads public search and results pages only, and stops before
 * anything that shares a detail or commits (plan 4.D item 5, decision BK17).
 */
import { z } from "zod";
import { domainPolicyFor } from "../../core/browser/domains.ts";
import type { DomainPolicy } from "../../core/browser/domains.ts";

/** Who we say we are, on every request it makes. */
export const benchUserAgent =
  "AgentDryRunBench/1.0 (an AI agent's test reader; public search pages only; stops before any form)";

/** At most one run per site in this long. */
export const perSiteGapMs = 60_000;

/** Every way a run can end short of its stop. A cause off this list is a bug in the bench. */
export const failureCauses = [
  "not_on_founder_list",
  "not_allowed_in_domains",
  "robots_disallowed",
  "blocked_by_site",
  "captcha_or_wall",
  "login_wall",
  "load_failed",
  "stop_not_reached",
  "timeout",
] as const;
export type FailureCause = (typeof failureCauses)[number];

/** One site the founder approved: where its public search starts, and what shows it reached. */
const realSiteSchema = z.strictObject({
  start: z.url().refine((url) => url.startsWith("https://"), {
    message: "A real site is read over https only.",
  }),
  /** Words that show the results page was reached, such as a heading the site always shows. */
  stopWhen: z.string().trim().min(2).max(120),
});
export type RealSite = z.infer<typeof realSiteSchema>;

export const founderListSchema = z.strictObject({
  approvedBy: z.string().trim().min(1),
  approvedOn: z.iso.date(),
  sites: z.array(realSiteSchema).min(1).max(40),
});

/**
 * Whether a site may be opened at all: on the founder's list, and `allow` in `browser.domains`
 * by an entry of its own, not only because nothing names it.
 */
export function mayOpen(
  start: string,
  founderHosts: ReadonlySet<string>,
  domains: Readonly<Record<string, DomainPolicy>>,
  stops: readonly { readonly domain: string; readonly policy: DomainPolicy }[]
): FailureCause | undefined {
  const host = new URL(start).hostname.toLowerCase();
  if (!founderHosts.has(host)) return "not_on_founder_list";
  const verdict = domainPolicyFor(host, domains, stops);
  const named = Object.entries(domains).some(
    ([key, policy]) =>
      policy === "allow" && (host === key || host.endsWith(`.${key}`))
  );
  return verdict.policy === "allow" && named
    ? undefined
    : "not_allowed_in_domains";
}

/**
 * Whether robots.txt lets this user agent read this path. The group naming our agent wins over
 * `*`, the longest matching rule wins, and Allow wins a tie, as RFC 9309 says. No file, or an
 * unreadable one, allows, as the RFC says for a 4xx.
 */
export function robotsAllows(
  robots: string | undefined,
  userAgent: string,
  path: string
) {
  if (robots === undefined) return true;
  const ours = userAgent.split("/")[0]?.toLowerCase() ?? "";
  const groups: { agents: string[]; rules: [boolean, string][] }[] = [];
  let current: (typeof groups)[number] | undefined;
  let lastWasAgent = false;
  for (const raw of robots.split(/\r?\n/u)) {
    const line = raw.replace(/#.*$/u, "").trim();
    const match = /^([A-Za-z-]+)\s*:\s*(.*)$/u.exec(line);
    if (!match) continue;
    const field = (match[1] ?? "").toLowerCase();
    const value = (match[2] ?? "").trim();
    if (field === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (field === "allow" || field === "disallow") {
      if (value !== "") current.rules.push([field === "allow", value]);
    }
  }
  const named = groups.filter((group) =>
    group.agents.some((agent) => agent !== "*" && ours.includes(agent))
  );
  const chosen =
    named.length > 0
      ? named
      : groups.filter((group) => group.agents.includes("*"));
  const rules = chosen.flatMap((group) => group.rules);
  let best: [boolean, string] | undefined;
  for (const rule of rules) {
    const pattern = rule[1].replace(/\*+$/u, "");
    if (!path.startsWith(pattern.replace(/\$$/u, ""))) continue;
    if (
      !best ||
      pattern.length > best[1].length ||
      (pattern.length === best[1].length && rule[0])
    ) {
      best = [rule[0], pattern];
    }
  }
  return best ? best[0] : true;
}

/** When a site may next be opened, given when it last was. */
export function nextOpening(lastAt: number | undefined, now: number) {
  return lastAt === undefined ? now : Math.max(now, lastAt + perSiteGapMs);
}

/** A status a site answers with that means it does not want us: put it down, never retry. */
export function refusalStatus(status: number) {
  return [401, 403, 429, 451].includes(status);
}

export function median(values: readonly number[]) {
  if (values.length === 0) return 0;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
    : (sorted[middle] ?? 0);
}
