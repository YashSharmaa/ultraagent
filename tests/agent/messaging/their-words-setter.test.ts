/**
 * `theirWords` on a reach request skips every screen we hold our own lines to (the promotion
 * screen, the health swap, our voice), leaving only card details out (ruling R5, C3A3). So only
 * the line that relays a reply to mail the assistant sent may set it: `tellFiled` in
 * `agent/lib/agent-mail/inbound.ts`. Read from the source: a second setter fails here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function sourceFiles(directory: string): readonly string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      return entry === "tests" || entry === "__tests__"
        ? []
        : sourceFiles(path);
    }
    return /\.tsx?$/u.test(entry) && !/\.test\.tsx?$/u.test(entry)
      ? [path]
      : [];
  });
}

const product = [
  "agent",
  "core",
  "db",
  "app",
  "web",
  "shared",
  "compose",
  "scripts",
].flatMap((folder) => sourceFiles(folder));

/**
 * Files that name a `theirWords` of another kind: the moment check's string of what the person
 * said lately (`agent/lib/proactive`, `core/proactive/moments.ts`), and a kept options reading's
 * own words of the job, read only for the links they typed so a card opens their link (STY24:
 * `agent/lib/cards/report.ts` and its two readers, the coordinator's and the browser worker's
 * `viewOfKept` calls), which no reach request carries.
 */
const otherTheirWords = new Set([
  "agent/lib/cards/report.ts",
  "agent/lib/proactive/before-moments.ts",
  "agent/lib/proactive/follow-ups.ts",
  "agent/subagents/browser-agent/tools/report_options.ts",
  "agent/tools/cards.ts",
  "core/proactive/moments.ts",
]);

describe("who may relay words whole (R5)", () => {
  it("is tellFiled alone", () => {
    const setters = product.filter((path) =>
      /theirWords\s*:\s*(?!string|boolean)/u.test(readFileSync(path, "utf8"))
    );
    expect(
      setters.filter((path) => !otherTheirWords.has(path)).toSorted()
    ).toEqual(["agent/lib/agent-mail/inbound.ts"]);
    const inbound = readFileSync("agent/lib/agent-mail/inbound.ts", "utf8");
    // Set once, in tellFiled, and only for a reply.
    const sets = [...inbound.matchAll(/theirWords\s*:\s*(\w+)/gu)];
    expect(sets.map((set) => set[1])).toEqual(["reply"]);
    const before = inbound.slice(0, sets[0]?.index ?? 0);
    const owner = [...before.matchAll(/\n(?:async )?function (\w+)/gu)].at(-1);
    expect(owner?.[1]).toBe("tellFiled");
    expect(before.slice(owner?.index ?? 0)).toMatch(
      /const reply = item\.kind === "reply";/u
    );
  });

  it("is read only where a reach request is sent", () => {
    const readers = product.filter(
      (path) =>
        !otherTheirWords.has(path) &&
        /\.theirWords\b/u.test(readFileSync(path, "utf8"))
    );
    expect(readers).toEqual(["agent/lib/messaging/proactive.ts"]);
  });
});
