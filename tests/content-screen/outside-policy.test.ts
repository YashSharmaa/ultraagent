/**
 * The outside-text lint's lists only shrink (SCV4): each entry still does what it is listed for,
 * so one that went through the boundary comes off its list, and no list is longer than it was when
 * the boundary's first step landed, so a new file goes through the boundary instead of onto a list.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canaryPipelines,
  notYetThrough,
  oursOnly,
  pageWordReaders,
  toolRelays,
} from "@tools/oxlint/architecture/outside-policy.ts";

const asks = /\bllm\s*\.\s*(?:complete|decide)\s*\(/u;
const untrusted = /\b(?:asUntrustedData|untrustedFields)\b/u;
/**
 * A tool defined on the framework: eve's `defineTool`, or the registry's `registeredTool`, which
 * hands it on with the seed's words and screens nothing (`toolRelays`, PRG54), or its
 * `rawDefineTool`, eve's own with a listed leftover's words, which screens nothing either (PRG232).
 */
const definesOnFramework =
  /\bdefineTool\b[\s\S]*?from "eve\/tools"|\b(?:registeredTool|rawDefineTool)\b[^;]*?from "(?:@agent\/lib|\.{1,2}(?:\/\.\.)*)\/registry\/define(?:\.ts)?"/u;
const readsPageWords =
  /\b(?:snapshot|after|before|reading|page|later|outlined)\??\.(?:text|title|lines|dialogs|dismissed)\b/u;

/** The most each list held when step 0 and step 1 landed (v0.33.7 plus the boundary). */
const most = {
  unscreenedPipelines: 56,
  rawUntrusted: 79,
  rawDefineTool: 104,
  rawPageWords: 5,
} as const;

const checks = {
  unscreenedPipelines: asks,
  rawUntrusted: untrusted,
  rawDefineTool: definesOnFramework,
  rawPageWords: readsPageWords,
} as const;

describe("the outside-text lint's lists (SCV4)", () => {
  const names = [
    "unscreenedPipelines",
    "rawUntrusted",
    "rawDefineTool",
    "rawPageWords",
  ] as const;
  it.each(names)(
    "%s: every entry still does what it is listed for, and the list is no longer than it was",
    (name) => {
      const list = notYetThrough[name];
      const pattern = checks[name];
      expect(list.length).toBeLessThanOrEqual(most[name]);
      expect(new Set(list).size).toBe(list.length);
      const stale = list.filter(
        (file) => !existsSync(file) || !pattern.test(readFileSync(file, "utf8"))
      );
      expect(stale, "off the list once it is through the boundary").toEqual([]);
    }
  );

  it("names modules the canary suite probes, which ask a model", () => {
    for (const file of canaryPipelines) {
      expect(asks.test(readFileSync(file, "utf8"))).toBe(true);
    }
    // A module that says it carries only our words still asks a model, or it comes off (SCV-PV20).
    for (const file of oursOnly) {
      expect({ file, asks: asks.test(readFileSync(file, "utf8")) }).toEqual({
        file,
        asks: true,
      });
    }
    expect(pageWordReaders).toEqual([
      "agent/subagents/browser-agent/lib/reading.ts",
    ]);
  });

  it("names each relay of eve's defineTool, which still does what it is listed for", () => {
    // A new relay is a new way round door 1: it needs a review, not a line here.
    expect(toolRelays).toEqual([
      {
        module: "agent/lib/registry/define",
        names: ["registeredTool", "rawDefineTool"],
        usedFrom: [],
        onFramework: true,
      },
      {
        module: "agent/subagents/browser-agent/lib/tool-results",
        names: ["defineTool", "registeredTool"],
        usedFrom: ["agent/subagents/browser-agent/tools/"],
        onFramework: false,
      },
    ]);
    const registry = readFileSync("agent/lib/registry/define.ts", "utf8");
    expect(registry).toMatch(/\bdefineTool\b[^;]*?from "eve\/tools"/u);
    expect(registry).toMatch(/export function registeredTool\b/u);
    expect(registry).toMatch(/export function rawDefineTool\b/u);
    // The scrub hands on the registry's relay, and is itself still listed as not through door 1.
    const scrub = "agent/subagents/browser-agent/lib/tool-results.ts";
    expect(readFileSync(scrub, "utf8")).toMatch(definesOnFramework);
    expect(notYetThrough.rawDefineTool).toContain(scrub);
  });
});
