/**
 * Every reversible tool whose name says it ends something of theirs (a cancel, a stop, a forget, a
 * delete, a disconnect, a restore) takes the one stopping preset, `endingApproval` in
 * `agent/lib/messaging/taint.ts` (SAF20, SAF21), or is named here with what asks instead. So the
 * next such tool cannot forget the question a planted line would otherwise skip: on a turn that
 * read something, an end their own words do not say is asked. The list below may only shrink.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";

function filesUnder(folder: string): readonly string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) {
      return name === "node_modules" || name === "tests"
        ? []
        : filesUnder(path);
    }
    return /\.tsx?$/u.test(name) && !name.endsWith(".test.ts") ? [path] : [];
  });
}

/** A tool's name that says it ends, stops, forgets, deletes or brings back something. */
const ending =
  /(?:^|[-_])(?:cancel|stop|forget|delete|remove|control|restore|disconnect|leave|unsubscribe|revoke|clear|end|erase|unshare|undo|pause)(?:$|[-_])/u;

/**
 * What asks instead, for each tool not on the preset yet. Each is a debt to move onto it, or a
 * reason it never can (SAF21). Nothing new joins this list.
 */
const askedAnotherWay = {
  "agent-email-remove": "slotApproval on the sender it names",
  "filed-delete": "slotApproval on the id it names",
  "google-disconnect": "its own approval, asked every time",
  "disconnect-account": "its own approval, asked every time",
  "subscription-cancel": "slotApproval that always asks",
  "people-forget": "slotApproval on the person and the time it names",
  cancel_purchase: "slotApproval on the purchase it names",
  revoke_payment_mandate: "slotApproval on the mandate it names",
  group_cancel: "slotApproval on the group it names",
  forget_pay_details: "slotApproval of its own (another round's file)",
  forget_login: "slotApproval with its own forget words (SAF11)",
  "agent-app-disconnect": "its own approval, asked every time",
  "mcp-served__agent_cancel":
    "served to the person's own MCP client, never to a model here",
} as const satisfies Readonly<Record<string, string>>;

describe("the stopping preset (SAF20, SAF21)", () => {
  const sources = ["agent"]
    .flatMap(filesUnder)
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
  const endingTools = Object.entries(controlPlane.tools)
    .filter(
      ([name, entry]) => entry.effectClass === "reversible" && ending.test(name)
    )
    .map(([name]) => name);
  const onThePreset = (name: string) =>
    new RegExp(
      `endingApproval(?:<[^(]*>)?\\(\\s*"${name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}"`,
      "u"
    ).test(sources);

  it("finds the tools it is about", () => {
    expect(endingTools).toEqual(
      expect.arrayContaining([
        "cancel_task",
        "errand_control",
        "thesis-forget",
        "deal-flow-stop",
        "site-recipes-delete",
        "restore_version",
        "stop_sharing_page",
      ])
    );
  });

  it("holds every reversible tool that ends something of theirs, or names what asks instead", () => {
    const missing = endingTools.filter(
      (name) => !onThePreset(name) && !Object.hasOwn(askedAnotherWay, name)
    );
    expect(missing).toEqual([]);
  });

  it("lists no tool that is on the preset or gone, so the list only shrinks", () => {
    const stale = Object.keys(askedAnotherWay).filter(
      (name) => onThePreset(name) || !endingTools.includes(name)
    );
    expect(stale).toEqual([]);
  });
});
