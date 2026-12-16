/**
 * The switches a real-stack lane may turn on in its own server's plane, and the first-bubble tally
 * it prints (beta one gate stage, decision BOG4). Beta one shipped three switches dark, off in
 * `config/features.ts`; the founders' overlay turns `chatSentinelHandOver` and `screenQueue` on at
 * `internal` (EON1, G7G1), and `chatFirstBubbleEarly` stays in `notForTheOverlay`. A lane
 * measures them on by `--switches name=true,...`, which reaches only that lane's own server through
 * its `CONTROL_PLANE_OVERRIDES`, never a file default. Pure: the lane hands it its argv and the
 * rows `psql -At` printed from its own throwaway database.
 */
import type { launchFeatures } from "../../config/features.ts";
import type { coverageFeatures } from "../../config/market-coverage.ts";

/**
 * The switches a lane may name: beta one's three, and the screen's second reading (SRH25), whose off
 * state a browser lane measures against v0.33.28's holds; each off in the file.
 */
export const laneSwitchNames = [
  "chatFirstBubbleEarly",
  "chatSentinelHandOver",
  "screenQueue",
  "screenSecondReading",
] as const satisfies readonly (
  | keyof typeof launchFeatures
  | keyof typeof coverageFeatures
)[];

type LaneSwitch = (typeof laneSwitchNames)[number];

/** The markets a lane's people are in. */
const laneMarkets = ["us", "in", "au"] as const;

/** `--switches a=true,b=false` from a lane's argv; none named is none on. */
export function laneSwitchesFrom(argv: readonly string[]) {
  const at = argv.indexOf("--switches");
  if (at === -1) return {};
  const text = argv[at + 1];
  if (text === undefined || text.startsWith("--") || text.trim() === "") {
    throw new RangeError("--switches names no switch.");
  }
  const switches: Partial<Record<LaneSwitch, boolean>> = {};
  for (const pair of text.split(",").filter(Boolean)) {
    const [name = "", value = ""] = pair.split("=");
    const known = laneSwitchNames.find((switchName) => switchName === name);
    if (known === undefined) {
      throw new RangeError(`--switches knows no switch "${name}".`);
    }
    if (value !== "true" && value !== "false") {
      throw new RangeError(`--switches ${name} takes true or false.`);
    }
    switches[known] = value === "true";
  }
  return switches;
}

/** The lane server's own override entries for those switches, in every market it uses. */
export function laneSwitchOverlay(
  switches: Partial<Record<LaneSwitch, boolean>>
) {
  const overlay: Record<string, boolean> = {};
  for (const name of laneSwitchNames) {
    const value = switches[name];
    if (value === undefined) continue;
    for (const market of laneMarkets) {
      overlay[`markets.${market}.features.${name}`] = value;
    }
  }
  return overlay;
}

/**
 * Each turn's first-bubble codes and whether its shadow mark was written, by count: closed codes
 * the product writes as tags (BOB12, BOV11, BOV12), never words.
 */
export const firstBubbleTally =
  "SELECT coalesce(tags->>'first_bubble_release', 'none'), coalesce(tags->>'first_bubble_cut', 'none'), coalesce(tags->>'first_bubble', 'none'), count(*), count(*) FILTER (WHERE stages ? 'first_bubble_settled') FROM conversation_turns GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;";

/** One line from `firstBubbleTally`'s rows (`release|cut|bubble|turns|settled`). */
export function firstBubbleTallyLine(rows: string) {
  let released = 0;
  let held = 0;
  let settledNotAsked = 0;
  let repeat = 0;
  let turns = 0;
  const cuts = new Map<string, number>();
  for (const row of rows.split("\n").filter((line) => line.trim() !== "")) {
    const [release = "", cut = "", bubble = "", count = "0", settled = "0"] =
      row.split("|");
    const n = Number(count);
    if (!Number.isSafeInteger(n)) continue;
    turns += n;
    if (release === "released") released += n;
    else if (release === "held") held += n;
    else settledNotAsked += Number(settled) || 0;
    if (cut !== "none") cuts.set(cut, (cuts.get(cut) ?? 0) + n);
    if (bubble === "repeat") repeat += n;
  }
  const cutText =
    cuts.size === 0
      ? "none"
      : [...cuts].map(([reason, n]) => `${reason} ${String(n)}`).join(", ");
  return `first bubble: ${String(released)} released early, ${String(held)} held, ${String(settledNotAsked)} more settled (not asked), cut: ${cutText}, repeat dropped ${String(repeat)}, of ${String(turns)} turns`;
}
