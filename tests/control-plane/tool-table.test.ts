import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";

function declared(name: string) {
  return Object.keys(controlPlane.tools).some((entry) =>
    entry.endsWith("*") ? name.startsWith(entry.slice(0, -1)) : entry === name
  );
}

/** Tool names as the framework hands them to the model, read from where they are defined. */
function authoredToolNames() {
  const names = new Set<string>();
  for (const directory of [
    "agent/tools",
    "agent/subagents/browser-agent/tools",
  ]) {
    for (const file of readdirSync(directory)) {
      const source = readFileSync(`${directory}/${file}`, "utf8");
      if (source.includes("disableTool()")) continue;
      for (const [, name] of source.matchAll(
        /^\s*"([a-z-]+)": [a-zA-Z]+,/gmu
      )) {
        if (name) names.add(name);
      }
      // A tool defined on eve, or through the prompt registry with its words from a seed (PRG50).
      if (
        source.includes("export default defineTool") ||
        source.includes("export default registeredTool")
      ) {
        names.add(file.replace(/\.ts$/u, ""));
      }
    }
  }
  return [...names];
}

describe("the tool table", () => {
  // A click can buy something, and these are in the table as reversible, so what stops one that
  // commits is the gate on the real element, not the effect class. Decision BW3 settled G24: a
  // real browser is built, so every tool that can press has that gate or refuses a commit, and
  // nothing runs a script a model wrote.
  it("has a commit gate on every tool that can press, now a real browser is built", () => {
    const realBrowsers = adapterRegistry
      .filter(
        (adapter) =>
          adapter.handling.port === "browser" &&
          adapter.status === "built" &&
          !adapter.devOnly
      )
      .map((adapter) => adapter.handling.adapterId);
    expect(realBrowsers).toContain("local-chromium");
    const tools = "agent/subagents/browser-agent/tools";
    // A call's one action, or each action of its list, goes through actGate (wave 3b A).
    expect(readFileSync(`${tools}/browser_act.ts`, "utf8")).toContain(
      "request: listGate,"
    );
    const gate = readFileSync(`${tools}/../lib/commit.ts`, "utf8");
    expect(gate).toContain(
      "return actGate({ ...context, toolInput: single });"
    );
    expect(gate).toContain("const verdict = await actGate({");
    // The same question as browser_act's gate, model and all, on what is under the point.
    expect(readFileSync(`${tools}/computer_action.ts`, "utf8")).toContain(
      "(await pressCommits(context, stack, under, under.name))"
    );
    expect(declared("playwright_execute")).toBe(false);
    expect(readdirSync(tools)).not.toContain("semantic_browser.ts");
  });

  // A tool missing from the table is never offered, which fails safe and fails silently.
  it("covers every tool the agent authors", () => {
    const missing = authoredToolNames().filter((name) => !declared(name));
    expect(missing).toEqual([]);
  });

  // A model wrote every argument, so nothing knows where a value came from. What a session that
  // has read something holds to account is what this says matters. Add `slots` to the row: what
  // each field is, or `{}` when no field can do harm by itself. See `core/safety/provenance.ts`.
  it("says which arguments matter, for every tool that is not a read", () => {
    const silent = Object.entries(controlPlane.tools)
      .filter(
        ([, entry]) => entry.effectClass !== "read" && entry.slots === undefined
      )
      .map(([name]) => name);
    expect(silent).toEqual([]);
  });

  // The one boundary for outside text (SCV1, design 3.3): a row says what its result can carry, so
  // door 1 knows what to screen and the canary suite what to probe. A row without it does not load.
  it("says what every tool's result reads, and what outside words are screened as", () => {
    const rows = Object.entries(controlPlane.tools);
    expect(rows.length).toBeGreaterThan(300);
    for (const [name, entry] of rows) {
      expect(
        ["outside", "own", "machine"].includes(entry.reads),
        `${name} says what it reads`
      ).toBe(true);
      expect(
        entry.reads === "outside" ? entry.screenAs : undefined,
        `${name}'s screenAs`
      ).toBe(entry.screenAs);
    }
    for (const [name, source] of [
      ["web_search", "web_page"],
      ["web_fetch", "web_page"],
      ["browser_snapshot", "web_page"],
      ["browser_act", "web_page"],
      ["gmail-read-thread", "email"],
      ["bring_page_file", "document"],
      ["find_places", "tool_result"],
    ] as const) {
      expect(controlPlane.tools[name]).toMatchObject({
        reads: "outside",
        screenAs: source,
      });
    }
    for (const name of ["read_file", "bash", "fan_out"]) {
      expect(controlPlane.tools[name]?.reads).toBe("machine");
    }
    // make_document was here until SCV-PV19's walk found its export's payees in its result (it reads
    // outside now, held in outside-canary.test.ts); make_image is a made file whose result is ours.
    // gmail-send was here until SCV-PV21 (its result can carry an errand's provisional reading,
    // written from search results); circle-list lists the person's own circles.
    for (const name of ["make_image", "circle-list", "finish_task"]) {
      expect(controlPlane.tools[name]?.reads).toBe("own");
    }
  });

  it("names the browser worker's own tools", () => {
    for (const name of [
      "manage_browsers",
      "browser_snapshot",
      "browser_act",
      "share_details",
      "computer_action",
      "fill_from_link",
      "list_vault",
      "fill_from_vault",
    ]) {
      expect(declared(name)).toBe(true);
    }
  });

  it("ties every integration to a port, so a kill reaches it", () => {
    for (const [name, port] of [
      ["web_search", "search"],
      ["web_fetch", "page-read"],
      ["run_browser", "browser"],
      ["gmail-search", "mail"],
      ["calendar-list-events", "calendar"],
      ["contacts-search", "contacts"],
      ["fill_from_link", "payments"],
    ] as const) {
      expect(controlPlane.tools[name]?.port).toBe(port);
    }
  });

  it("treats everything that sends or buys as irreversible", () => {
    for (const name of [
      "gmail-send",
      "calendar-create-event",
      "fill_from_link",
    ]) {
      expect(controlPlane.tools[name]?.effectClass).toBe("irreversible");
    }
  });
});
