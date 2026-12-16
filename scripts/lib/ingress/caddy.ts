/**
 * How the two Caddyfiles and `next.config.ts` route a path, read from their text, so a test can
 * hold any address the code builds to all three (the guards round, GDC1). Pure, with no Node
 * builtin: the caller reads the files.
 */

/** Where production's Caddy sends a path: the agent, the web app, the browser, or a 404. */
type CaddyTarget = "agent" | "web" | "browser" | "refused";

interface CaddyRule {
  readonly paths: readonly string[];
  readonly to: CaddyTarget;
}

/** A Caddy path matcher, which takes a trailing `*` as any rest. */
export function caddyMatches(pattern: string, path: string) {
  return pattern.endsWith("*")
    ? path.startsWith(pattern.slice(0, -1))
    : path === pattern;
}

/** Each rule of production's main site, in the order Caddy takes it within its `route` block. */
export function productionRules(caddyfile: string): readonly CaddyRule[] {
  return [
    ...caddyfile.matchAll(
      /^\s*(?:respond (?<refused>\S+) 404|@agent path (?<agent>.+)|@live path (?<live>.+)|reverse_proxy (?<proxied>web:3000)(?: \{)?)\s*$/gmu
    ),
  ].flatMap(({ groups }): CaddyRule[] => {
    if (groups?.refused) return [{ paths: [groups.refused], to: "refused" }];
    if (groups?.agent) return [{ paths: groups.agent.split(" "), to: "agent" }];
    if (groups?.live) return [{ paths: groups.live.split(" "), to: "browser" }];
    if (groups?.proxied) return [{ paths: ["/*"], to: "web" }];
    return [];
  });
}

/** Where production's main site sends a path, or undefined when no rule takes it. */
export function productionTarget(rules: readonly CaddyRule[], path: string) {
  return rules.find(({ paths }) =>
    paths.some((pattern) => caddyMatches(pattern, path))
  )?.to;
}

/** The paths production's made-things host (`{$PUBLIC_FILES_HOST}`) passes to the agent. */
export function filesHostPaths(caddyfile: string) {
  const block = caddyfile.slice(caddyfile.indexOf("{$PUBLIC_FILES_HOST"));
  return (
    /^\s*@files path (?<paths>.+)$/mu.exec(block)?.groups?.paths?.split(" ") ??
    []
  );
}

/** The paths the droplet edge passes on to the development ingress; it refuses the rest. */
export function edgePassed(edgeCaddyfile: string) {
  return (
    /^\s*@pass path (?<paths>.+)$/mu
      .exec(edgeCaddyfile)
      ?.groups?.paths?.split(" ") ?? []
  );
}

/**
 * The paths `next.config.ts` rewrites to the agent, for an ingress that sends everything to the web
 * app: `/files/:path*` as `/files/*`, `/app` as itself.
 */
export function nextRewriteSources(nextConfig: string) {
  return [...nextConfig.matchAll(/source: "(?<source>[^"]+)"/gu)].flatMap(
    ({ groups }) =>
      groups?.source === undefined
        ? []
        : [groups.source.replace(/\/:path[*+]$/u, "/*")]
  );
}
