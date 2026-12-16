/**
 * Lanes the project's own rules name for a kind of change, whatever the trace finds (AFG35). They
 * are AGENTS.md's, word for word in what they cover: any change to the content screen, the guard,
 * the browser's request policy or the browser worker runs `test:e2e-browser` in full (BRF5); a
 * round that touches made media or the code machine's image runs `test:e2e-made` in full (SNX5,
 * HKC5). The smoke lanes, gate and telegram, run for every change anyway.
 */
interface Standing {
  readonly lane: string;
  readonly why: string;
  /** Files whose every change picks the lane. */
  readonly paths: RegExp;
  /** Declarations elsewhere whose change picks it: `file#key prefix`. */
  readonly declarations: readonly (readonly [string, string])[];
}

const standing: readonly Standing[] = [
  {
    lane: "browser",
    why: "AGENTS.md: a change to the content screen, the guard, the browser's request policy or the browser worker runs test:e2e-browser in full (BRF5)",
    paths:
      /^(?:core\/content-screen\/|adapters\/content-screen\/|adapters\/browser\/|core\/browser\/|agent\/subagents\/browser-agent\/|scripts\/lib\/own-guard\.ts$)/u,
    declarations: [
      ["config/settings.ts", "contentScreenConfig"],
      ["config/settings.ts", "browserRequestPolicy"],
      ["core/ports/browser.ts", "pageRequestAllowed"],
    ],
  },
  {
    lane: "made",
    why: "AGENTS.md: a change to made media or the code machine's image runs test:e2e-made in full (SNX5, HKC5)",
    paths:
      /^(?:core\/media\/made-|agent\/tools\/(?:send_reaction_gif|make_video)\.ts$|deploy\/sandbox-image\/|agent\/subagents\/code-agent\/skills\/|agent\/lib\/compute\/template\.ts$)/u,
    declarations: [["agent/lib/documents/files.ts", "sendMadeFile"]],
  },
];

/** The standing lanes a changed file, or the changed declarations in it, pick, with why. */
export function standingLanes(path: string, keys: readonly string[]) {
  return standing.flatMap((rule) => {
    const named = rule.declarations.some(
      ([file, prefix]) =>
        file === path &&
        keys.some((key) => key === prefix || key.startsWith(`${prefix}.`))
    );
    return rule.paths.test(path) || named
      ? [{ lane: rule.lane, why: rule.why }]
      : [];
  });
}
