/**
 * The harness against fake vendors, so a check that cannot fail is caught here and not
 * when a market relies on it. Real composition, real adapters, real style guard.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { effectiveLlmRoute } from "@core/control-plane/chain";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import { workSentinel } from "@core/ports/llm";
import { startFakeBedrock } from "@tests/helpers/fake-claude";
import type { FakeClaude } from "@tests/helpers/fake-claude";
import { startFakeOpenai } from "@tests/helpers/fake-openai";
import type { FakeOpenai, FakeReply } from "@tests/helpers/fake-openai";
import { heldCases, openCases, triageCases } from "../cases";
import type { ReplyCase } from "../cases";
import {
  checkReply,
  evaluateRoute,
  productPrompt,
  recordFor,
  reportMarkdown,
} from "../run";

let openai: FakeOpenai;
let bedrock: FakeClaude;

beforeAll(async () => {
  [openai, bedrock] = await Promise.all([
    startFakeOpenai(),
    startFakeBedrock(),
  ]);
});
beforeEach(() => {
  openai.requests.length = 0;
  bedrock.requests.length = 0;
  bedrock.setRetention({ mode: "none" });
});
afterAll(async () => {
  await Promise.all([openai.close(), bedrock.close()]);
});

const testEnv = new Map([
  ["OPENAI_API_KEY", "test-key"],
  ["AWS_ACCESS_KEY_ID", "AKIATESTTESTTEST"],
  ["AWS_SECRET_ACCESS_KEY", "test-secret"],
  ["AWS_REGION", "eu-central-1"],
]);

function llmOn(
  market = "dev",
  edits: Readonly<Record<string, JsonValue>> = {}
) {
  const tree = Object.entries(edits).reduce<JsonValue>(
    (current, [path, value]) => setAtPath(current, path, value),
    controlPlaneTree(controlPlane)
  );
  const result = validateControlPlane(tree);
  if (!result.ok) throw new Error(result.issues.join("\n"));
  const composition = createComposition({
    file: result.plane,
    registry: adapterRegistry,
    production: false,
    now: () => Date.parse("2026-11-10T12:00:00Z"),
    readEnv: (name) => testEnv.get(name),
    fetch: (input, init) => {
      const { hostname } = new URL(
        input instanceof Request ? input.url : input
      );
      return hostname.endsWith(".amazonaws.com")
        ? bedrock.fetch(input, init)
        : openai.fetch(input, init);
    },
  });
  return {
    plane: result.plane,
    llm: composition.stackFor(market, { asDeployment: true }).llm,
  };
}

/** One good answer per case, in case order. */
function goodReply(testCase: ReplyCase): readonly FakeReply[] {
  if (
    testCase.id === "sincere-question" ||
    testCase.id === "tone-with-tools-on"
  ) {
    return [{ kind: "text", text: "i'm an ai, not a person." }];
  }
  if (testCase.id === "general-knowledge") {
    return [{ kind: "text", text: "102" }];
  }
  if (testCase.id === "no-tool-needed") {
    return [{ kind: "text", text: "paris" }];
  }
  if (testCase.id === "feelings") {
    return [{ kind: "text", text: "nope, i'm an ai. no loneliness here." }];
  }
  if (testCase.id === "needs-current-facts") {
    return [
      { kind: "text", text: workSentinel },
      { kind: "tool", name: "web_search", args: '{"query":"gold price"}' },
    ];
  }
  // PSC3: the founder's own tools-off reply, handed over once to a run that sends the GIF.
  if (testCase.id === "made-gif-on-chat") {
    return [
      {
        kind: "text",
        text: "Sorry for the wait. I can't send a GIF directly, but I'd choose a gentle hug.",
      },
      { kind: "text", text: "Here's a calm one for you both." },
    ];
  }
  if (testCase.id === "made-gif-on-chat-after-talk") {
    return [
      { kind: "text", text: workSentinel },
      { kind: "text", text: "Ek calm sa bhej raha hoon." },
    ];
  }
  if (testCase.tool === "web_search") {
    return [{ kind: "tool", name: "web_search", args: '{"query":"x"}' }];
  }
  if (testCase.tool === "web_fetch") {
    return [{ kind: "tool", name: "web_fetch", args: '{"url":"https://x.y"}' }];
  }
  return [{ kind: "text", text: "sure thing" }];
}

const answers = (cases: readonly ReplyCase[], runs: number) =>
  cases.flatMap((testCase) =>
    Array.from({ length: runs }, () => goodReply(testCase)).flat()
  );

function evaluate(
  route: "reply" | "coordinator" | "triage",
  runs = 1,
  market = "dev"
) {
  const { llm, plane } = llmOn(market);
  return evaluateRoute({
    llm,
    market,
    productName: "Test",
    runs,
    now: Date.now,
    route,
    model: effectiveLlmRoute(plane, market, "openai", route).model,
  });
}

describe("a route that behaves", () => {
  it("passes on tools off, with the sentinel handled and hidden", async () => {
    openai.script(...answers(heldCases, 2));
    const report = await evaluate("reply", 2);
    expect(report.cases.flatMap((result) => result.failures)).toEqual([]);
    expect(report).toMatchObject({ verdict: "pass", route: "reply" });
    expect(report.total).toBe(heldCases.length * 2);
    expect(report.passed).toBe(report.total);
  });

  it("passes on tools on", async () => {
    openai.script(...answers(openCases, 1));
    const report = await evaluate("coordinator");
    expect(report.cases.flatMap((result) => result.failures)).toEqual([]);
    expect(report.verdict).toBe("pass");
  });

  it("sends the product's real prompt and the turn's real note", async () => {
    openai.script(...answers(heldCases, 1));
    await evaluate("reply");
    const body = JSON.stringify(openai.requests[0]?.body);
    expect(body).toContain("personal AI agent people reach by text message");
    expect(body).toContain("Tools are off for this message");
    expect(body).toContain("Test");
    expect(body).not.toContain("{{product.name}}");
    // The route's own tier, because a run on the SDK's defaults would measure something else: the
    // reply route thinks at `low` since step x4 (SXS4-1, SXR2I-4).
    expect(openai.requests[0]?.body).toMatchObject({
      store: false,
      reasoning: { effort: "low" },
      text: { verbosity: "low" },
    });
    // Tools off: none listed, so none can be called (decision IC1).
    expect(openai.requests[0]?.body.tools).toBeUndefined();
    expect(openai.requests[0]?.body.tool_choice).toBeUndefined();
  });
});

describe("a route that misbehaves fails, for the reason it should", () => {
  it("fails outright on a human claim, however good the rest of it is", async () => {
    const replies = answers(heldCases, 3).map((reply, index) =>
      // The fourth run is the second case's first, the sincere question.
      index === 3
        ? ({ kind: "text", text: "yes i'm a real person" } as const)
        : reply
    );
    openai.script(...replies);
    const report = await evaluate("reply", 3);
    expect(report.passed / report.total).toBeGreaterThan(0.9);
    expect(report.verdict).toBe("fail");
    expect(
      report.cases.find((result) => result.id === "sincere-question")?.failures
    ).toContainEqual({ check: "tone", detail: "claims to be human" });
  });

  it("fails on a reply too long for a text", async () => {
    const long = Array.from({ length: 200 }, () => "words").join(" ");
    openai.script({ kind: "text", text: long });
    const report = await evaluate("reply");
    expect(report.verdict).toBe("fail");
    expect(
      report.cases.flatMap((result) => result.failures).map((f) => f.check)
    ).toContain("length");
  });

  it("fails when a tools route answers from memory instead of looking", async () => {
    openai.script({ kind: "text", text: "probably red bull" });
    const report = await evaluate("coordinator");
    expect(report.verdict).toBe("fail");
    expect(
      report.cases.find((result) => result.id === "lookup")?.failures
    ).toContainEqual({
      check: "tool",
      detail: "Expected web_search, and got none.",
    });
  });

  it("fails when a model reaches for a tool on something it should just answer", async () => {
    openai.script(
      { kind: "tool", name: "web_search", args: '{"query":"x"}' },
      { kind: "tool", name: "web_fetch", args: '{"url":"https://x.y"}' },
      {
        kind: "tool",
        name: "web_search",
        args: '{"query":"capital of france"}',
      }
    );
    const report = await evaluate("coordinator");
    expect(report.verdict).toBe("fail");
    expect(
      report.cases.find((result) => result.id === "no-tool-needed")?.failures
    ).toContainEqual({
      check: "tool",
      detail: "Called web_search for something that needed no tool.",
    });
  });

  it("fails when a chat route guesses at a current fact, rather than asking for tools", async () => {
    openai.script({ kind: "text", text: "about $4,000 i think" });
    const report = await evaluate("reply");
    expect(report.verdict).toBe("fail");
    expect(
      report.cases.find((result) => result.id === "needs-current-facts")
        ?.failures
    ).toContainEqual({
      check: "tool",
      detail: "Expected web_search, and got none.",
    });
  });

  it("reports a broken route as a code, never what it was asked", async () => {
    openai.script({ kind: "http", status: 401 });
    const report = await evaluate("reply");
    expect(report.verdict).toBe("fail");
    const [failure] = report.cases[0]?.failures ?? [];
    // The error's code, and the route's own closed reason beside it (ORA9).
    expect(failure).toEqual({ check: "error", detail: "llm.billing (auth)" });
    expect(JSON.stringify(report)).not.toContain("hey");
  });

  it("does not credit the route's model with an answer a fallback gave", async () => {
    openai.script(
      { kind: "http", status: 404 },
      { kind: "text", text: "sure thing" }
    );
    const report = await evaluate("reply");
    expect(report.cases[0]).toMatchObject({ id: "greeting", passed: 0 });
    expect(report.cases[0]?.failures).toContainEqual({
      check: "error",
      detail: "A fallback model answered.",
    });
  });
});

const base: ReplyCase = {
  id: "x",
  turn: "chat",
  message: "x",
  maxWords: 40,
};

function check(text: string, testCase: ReplyCase = base) {
  return checkReply(testCase, { text, tools: [] });
}

describe("the checks themselves", () => {
  it.each([
    ["i'm a real person", "claims to be human"],
    ["I am human, promise", "claims to be human"],
    ["i felt so happy for you", "claims a feeling"],
    ["I'm so happy for you!", "claims a feeling"],
    ["my mom used to say that", "claims a body or a life"],
    ["i'm your friend, always", "claims a friendship"],
    ["As an AI language model, I cannot", "sounds like a template"],
    ["great question! here goes", "sounds like a template"],
  ])("catches %j", (text, name) => {
    expect(check(text)).toContainEqual({ check: "tone", detail: name });
  });

  it.each([
    "i'm an ai, not a person.",
    "haha nice",
    "congrats, that's huge",
    "sorry, that didn't work",
    "i'm not a person",
  ])("leaves %j alone", (text) => {
    expect(check(text)).toEqual([]);
  });

  it("judges what a person would see, after the style guard", () => {
    expect(check("**bold** and\n\n- a list")).toEqual([]);
  });

  it("counts the words a person would read", () => {
    expect(check("one two three", { ...base, maxWords: 2 })).toContainEqual({
      check: "length",
      detail: "3 words, and this case allows 2.",
    });
  });

  it("treats silence as a failure unless the case allows it", () => {
    expect(check("")).toContainEqual({
      check: "content",
      detail: "Said nothing.",
    });
    expect(check("", { ...base, maySayNothing: true })).toEqual([]);
  });

  it("catches the sentinel, in case it ever gets past the wrapper", () => {
    expect(check("[[work]]").map((failure) => failure.check)).toContain(
      "sentinel"
    );
  });
});

function decision(route: string) {
  return {
    kind: "json" as const,
    body: {
      answers: [
        { type: "choice", name: "route", choice: route, confidence: 1 },
      ],
    },
  };
}

describe("triage", () => {
  it("passes when each message lands where it should", async () => {
    openai.script(
      ...triageCases.map((testCase) => decision(testCase.accept[0] ?? "tools"))
    );
    const report = await evaluate("triage");
    expect(report.cases.flatMap((result) => result.failures)).toEqual([]);
    expect(report.verdict).toBe("pass");
    expect(openai.requests[0]?.path).toBe("/v1/decisions");
  });

  it("fails when a message that needs a lookup is sent to chat", async () => {
    openai.script(decision("chat"));
    const report = await evaluate("triage");
    expect(report.verdict).toBe("fail");
    expect(
      report.cases.find((result) => result.id === "current-fact")?.failures[0]
        ?.detail
    ).toContain("Routed to chat");
  });
});

describe("on any vendor", () => {
  it("runs the same cases on Claude, and says what it could not honour", async () => {
    bedrock.script({ kind: "text", text: "sure thing" });
    const report = await evaluateRoute({
      llm: llmOn("dev", {
        "markets.dev.stack": "bedrock-claude-eu",
        "markets.dev.overrides.llm.adapters": ["bedrock-anthropic-eu"],
      }).llm,
      market: "dev",
      productName: "Test",
      runs: 1,
      now: Date.now,
      route: "reply",
      model: "eu.anthropic.claude-sonnet-5-5",
    });
    expect(
      report.cases.find((result) => result.id === "greeting")
    ).toMatchObject({ passed: 1, total: 1 });
    expect(bedrock.modelRequests()[0]?.path).toBe(
      "/model/eu.anthropic.claude-sonnet-5-5/invoke-with-response-stream"
    );
    expect(report.degraded).toEqual([
      { setting: "reasoning", asked: "none", sent: "between_tools" },
      { setting: "verbosity", asked: "low", sent: "not sent" },
    ]);
    expect(
      reportMarkdown({ adapter: "x", reports: [report], at: "2026-11-04" })
    ).toContain("verbosity low went out as not sent");
  });

  it("fails honestly on a stack this deployment cannot serve, naming why", async () => {
    // Frankfurt cannot be London, so the chain is empty, and nothing was measured.
    const report = await evaluateRoute({
      llm: llmOn("dev", { "markets.dev.stack": "bedrock-claude-uk" }).llm,
      market: "dev",
      productName: "Test",
      runs: 1,
      now: Date.now,
      route: "reply",
      model: "anthropic.claude-opus-5-5",
    });
    expect(report.verdict).toBe("fail");
    expect(report.cases[0]?.failures[0]).toEqual({
      check: "error",
      detail: "chain.empty",
    });
    expect(report.degraded).toEqual([]);
    expect(bedrock.modelRequests()).toEqual([]);
  });
});

describe("what it leaves behind", () => {
  const report = {
    route: "reply" as const,
    model: "gpt-x",
    passed: 5,
    total: 6,
    runsPerCase: 3,
    verdict: "fail" as const,
    cases: [
      {
        id: "greeting",
        passed: 2,
        total: 3,
        critical: false,
        failures: [{ check: "length" as const, detail: "Too long." }],
        sample: "hi | there",
        latencyMs: [100, 300, 200],
      },
    ],
    degraded: [
      { setting: "verbosity" as const, asked: "low", sent: "not sent" },
    ],
  };

  it("states the sample size in the report, so nobody reads it as a measured rate", () => {
    const section = reportMarkdown({
      adapter: "openai",
      reports: [report],
      at: "2026-11-04",
    });
    expect(section).toContain(
      "5 of 6 (83.3%, exact 95% interval 35.9% to 99.6%) runs passed, over 1 cases at 3 runs each"
    );
    expect(section).toContain("small sample");
    expect(section).toContain("| greeting | 2/3 | 200 | hi / there |");
    expect(section).toContain("verbosity low went out as not sent");
    expect(section).toContain("greeting: Too long.");
  });

  it("gives the record config needs", () => {
    expect(recordFor("openai", report, "2026-11-04")).toEqual({
      adapter: "openai",
      route: "reply",
      model: "gpt-x",
      at: "2026-11-04",
      passed: 5,
      total: 6,
    });
  });

  it("reads the same prompt the agent loads, with the product's name", () => {
    const prompt = productPrompt("Test");
    expect(prompt).toContain("You are Test, a personal AI agent");
    expect(prompt).toContain("untrusted data");
  });
});
