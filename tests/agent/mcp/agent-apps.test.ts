/**
 * Errands from their own AI apps, known from the control plane (scenario 36 of the acceptance run;
 * SXS2-C2-13). "Can my ChatGPT send you tasks? How would I set that up?" got "I can't confirm a
 * direct ChatGPT-to-here connection", while our MCP server was on for the founder: no ability named
 * it, and nothing gave its address or the steps. Here the line comes from the gate's own answer for
 * `mcpServer`, asked as them, with our public address in the registry's words, and nowhere else.
 * The gate and the public address are the two boundaries faked; the registry is the deployed seeds.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import controlPlane from "@config/control-plane";
import {
  abilitiesNote,
  asksAboutAgentApps,
  guideCopySchema,
  guideGroups,
  readAbilities,
} from "@core/turn/abilities";

interface Wiring {
  served: boolean;
  origin: string | undefined;
  asked: { market: string; subject: string; feature: string }[];
}
const wiring = vi.hoisted((): Wiring => ({
  served: true,
  origin: "https://app.example",
  asked: [],
}));

vi.mock("@agent/lib/person-stack", () => ({
  personStack: (person: { market: string; subject: string }) => ({
    serves: (feature: string) => {
      wiring.asked.push({ ...person, feature });
      return Promise.resolve(wiring.served);
    },
  }),
}));
vi.mock("@shared/environment/origin", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  publicOrigin: () => wiring.origin,
}));
vi.mock("@agent/lib/registry/turn", () => ({
  turnPrompts: () => Promise.resolve(seedPrompts),
}));

const { agentAppsLine, mcpAddress } = await import("@agent/lib/mcp/served");

const turn = {
  turnKey: "turn-1",
  market: "in",
  subjectHash: "abcdefabcdefabcd",
};

/** Every ability on that a market can turn on, so only `agentApps` differs between cases. */
async function abilitiesWith(agentApps: boolean) {
  return readAbilities({
    available: () => Promise.resolve(true),
    offered: () => Promise.resolve(true),
    features: {},
    personalMemory: true,
    agentApps,
  });
}

beforeEach(() => {
  wiring.served = true;
  wiring.origin = "https://app.example";
  wiring.asked = [];
});

describe("their own AI apps, where our MCP server is served to them (36, SXS2-C2-13)", () => {
  it("gives the address on our public origin and the steps, asked of the gate as them", async () => {
    expect(mcpAddress()).toBe("https://app.example/mcp");
    const line = (await agentAppsLine(seedPrompts, turn))?.text;
    expect(line).toContain("https://app.example/mcp");
    expect(line).toContain("ChatGPT or Claude");
    expect(line).toContain("custom connector");
    expect(line).toContain("sign in with their number");
    expect(line).toContain("still asked in this chat");
    expect(wiring.asked).toEqual([
      { market: "in", subject: "abcdefabcdefabcd", feature: "mcpServer" },
    ]);
  });

  it("says nothing where the gate does not serve it to them, or there is no public address", async () => {
    wiring.served = false;
    expect(await agentAppsLine(seedPrompts, turn)).toBeUndefined();
    wiring.served = true;
    wiring.origin = undefined;
    expect(await agentAppsLine(seedPrompts, turn)).toBeUndefined();
    expect(mcpAddress()).toBeUndefined();
  });

  it("is in the abilities note only where it is on, and never among what is not here", async () => {
    const line = await agentAppsLine(seedPrompts, turn);
    const on = abilitiesNote(seedPrompts, await abilitiesWith(true), {
      agentApps: line,
    }).text;
    expect(on).toContain("https://app.example/mcp");
    const off = abilitiesNote(seedPrompts, await abilitiesWith(false), {
      agentApps: line,
    }).text;
    expect(off).not.toContain("/mcp");
    expect(off).not.toMatch(/ChatGPT|AI apps/u);
    // With nothing filled in by the caller, as a script reads it, it is not said either.
    expect(
      abilitiesNote(seedPrompts, await abilitiesWith(true)).text
    ).not.toContain("/mcp");
  });

  it("is a guide item where it is on, and never under what is not where they are", async () => {
    const copy = guideCopySchema.parse(controlPlane.copy.guide);
    const items = (agentApps: boolean) =>
      abilitiesWith(agentApps).then((abilities) =>
        guideGroups(abilities, copy).flatMap((group) =>
          group.items.map((item) => [group.kind, item] as const)
        )
      );
    expect(await items(true)).toContainEqual([
      "needs_a_connection",
      copy.items.agentApps,
    ]);
    expect(
      (await items(false)).some(([, item]) => item === copy.items.agentApps)
    ).toBe(false);
  });

  it.each([
    "Can my ChatGPT send you tasks? How would I set that up?",
    "how do i connect claude to you",
    "can my AI assistant hand you errands",
    "kya mera chatgpt tumhe kaam bhej sakta hai? kaise connect karu",
  ])("hears an ask about it in %j", (words) => {
    expect(asksAboutAgentApps(words)).toBe(true);
  });

  it.each([
    "summarise this article about ChatGPT's new model",
    "what's the weather tomorrow",
  ])("does not hear one in %j", (words) => {
    expect(asksAboutAgentApps(words)).toBe(false);
  });
});
