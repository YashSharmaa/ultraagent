/**
 * A phone call with nobody on it (decision VOX10): the real desk, the real call-agent and
 * telephony adapters, and a fake of each vendor's documented API, with a made-up business on the
 * other end. The agent's side is a `Brain`: a script in the tests, or a model in
 * `scripts/call-sim-live.ts`, which gets the very brief and tool the real agent would. Every
 * agreement goes through the desk's tool webhook, signed as the real one is, so what is tested is
 * what decides on a real call. No number is dialled and nobody is called.
 */
import { z } from "zod";
import { callDeskFor } from "@compose/calls";
import { promptSeeds } from "@config/prompts/seeds";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject } from "@core/control-plane/types";
import type { CallDesk, PlaceCallInput } from "@core/calls/desk";
import type { Ctl } from "@core/ports/common";

/** What the agent does on its turn: say something, and ask the tool first if it means to agree. */
export interface BrainStep {
  readonly ask?: JsonObject | undefined;
  /** Said after the tool's answer, if any: `{say}` in it is replaced by the tool's words. */
  readonly say: string;
}

export interface Brain {
  /** The opening and brief the agent was given, once, when the call starts. */
  start(input: {
    readonly opening: string;
    readonly instructions: string;
  }): void;
  /** The business said this; what does the agent do? `tool` asks `check_with_approval`. */
  turn(
    heard: string,
    tool: (args: JsonObject) => Promise<{ verdict: string; say: string }>
  ): Promise<string>;
}

interface FakeTurn {
  role: "agent" | "user";
  message: string;
  time_in_call_secs: number;
  tool_calls: { tool_name: string; params_as_json: string }[];
}

export const simulatedEnv = {
  ELEVENLABS_API_KEY: "sim-key",
  ELEVENLABS_AGENT_ID: "agent_sim",
  ELEVENLABS_PHONE_NUMBER_ID: "phnum_sim",
  CALL_TOOL_SECRET: "sim-tool-secret",
  ELEVENLABS_WEBHOOK_SECRET: "sim-webhook-secret",
  TWILIO_ACCOUNT_SID: "AC00000000000000000000000000000000",
  TWILIO_AUTH_TOKEN: "sim-twilio-token",
  TWILIO_PHONE_NUMBER: "+15005550006",
} as const;

export interface SimulatedCall {
  readonly placed: Awaited<ReturnType<CallDesk["place"]>>;
  readonly report: Awaited<ReturnType<CallDesk["report"]>>;
  readonly transcript: readonly FakeTurn[];
  readonly wire: readonly {
    readonly method: string;
    readonly url: string;
    readonly body: string;
  }[];
  readonly started?: JsonObject | undefined;
}

/** What the call agent was started with, as the fake vendor read it. */
const startedSchema = z.looseObject({
  conversation_initiation_client_data: z.looseObject({
    conversation_config_override: z.looseObject({
      agent: z.looseObject({
        first_message: z.string(),
        prompt: z.looseObject({ prompt: z.string() }),
      }),
    }),
    dynamic_variables: z.looseObject({ call_ref: z.string() }),
  }),
});

/**
 * Runs one call: places it through the desk, plays the business's lines against the brain, and
 * reports. The fake vendor answers as ElevenLabs documents its outbound-call, conversation and
 * delete endpoints, and as Twilio documents its Calls resource.
 */
export async function simulateCall(input: {
  readonly place: PlaceCallInput;
  readonly business: readonly string[];
  readonly brain: Brain;
  /** The business stops early, as a real one may: hangs up after this line. */
  readonly hangUpAfter?: number;
}): Promise<SimulatedCall> {
  const wire: { method: string; url: string; body: string }[] = [];
  const transcript: FakeTurn[] = [];
  let started: JsonObject | undefined;
  let status = "initiated";
  let deleted = false;
  const conversationId = "conv_sim_0001";
  const callSid = `CA${"0".repeat(31)}1`;

  const fakeFetch: typeof fetch = async (address, init) => {
    const request = new Request(address, init);
    const body = await request.text();
    const url = new URL(request.url);
    wire.push({ method: request.method, url: request.url, body });
    if (url.host === "api.elevenlabs.io") {
      if (
        request.headers.get("xi-api-key") !== simulatedEnv.ELEVENLABS_API_KEY
      ) {
        return new Response("unauthorised", { status: 401 });
      }
      if (
        request.method === "POST" &&
        url.pathname.endsWith("/outbound-call")
      ) {
        started = jsonObjectSchema.parse(JSON.parse(body));
        status = "in-progress";
        return Response.json({
          success: true,
          message: "Call initiated",
          conversation_id: conversationId,
          callSid,
        });
      }
      if (url.pathname === `/v1/convai/conversations/${conversationId}`) {
        if (request.method === "DELETE") {
          deleted = true;
          return new Response(null, { status: 204 });
        }
        if (deleted) return new Response("gone", { status: 404 });
        return Response.json({
          agent_id: simulatedEnv.ELEVENLABS_AGENT_ID,
          conversation_id: conversationId,
          status,
          transcript,
          metadata: {
            call_duration_secs: transcript.at(-1)?.time_in_call_secs ?? 0,
            termination_reason: "end_call tool was called.",
            phone_call: { type: "twilio" },
          },
        });
      }
    }
    if (url.host === "api.twilio.com" && request.method === "POST") {
      return Response.json({ sid: callSid, status: "completed" });
    }
    return new Response("not found", { status: 404 });
  };

  const now = { at: 1_763_000_000_000 };
  const noRoute = "unused";
  const deps = {
    env: simulatedEnv,
    fetch: fakeFetch,
    now: () => now.at,
    // The call desk takes no model route here; this names none (the one model factory rule).
    routeFor: () => ({ model: noRoute }),
  };
  const built = callDeskFor({
    provider: "twilio",
    readEnv: (name) =>
      new Map<string, string>(Object.entries(simulatedEnv)).get(name),
    fetch: deps.fetch,
    now: deps.now,
    newRef: () => "ref_sim_7f3a9c",
    // The deployed seeds' brief (registry batch 6, PRG190): the call is worded as it ships.
    prompts: () => Promise.resolve(seedSnapshot(promptSeeds).view()),
  });
  if (!built.available)
    throw new Error(`Missing: ${built.missingEnv.join(", ")}`);
  const { desk } = built;
  const ctl: Ctl = { market: "sim", signal: new AbortController().signal };
  const placed = await desk.place(input.place, ctl);
  if (!placed.placed) {
    return { placed, report: undefined, transcript, wire, started };
  }

  const client =
    startedSchema.parse(started).conversation_initiation_client_data;
  const opening = client.conversation_config_override.agent.first_message;
  const instructions = client.conversation_config_override.agent.prompt.prompt;
  const callRef = client.dynamic_variables.call_ref;
  input.brain.start({ opening, instructions });
  let second = 0;
  const say = (
    role: FakeTurn["role"],
    message: string,
    tools: FakeTurn["tool_calls"] = []
  ) => {
    second += 4;
    now.at += 4000;
    transcript.push({
      role,
      message,
      time_in_call_secs: second,
      tool_calls: tools,
    });
  };
  say("agent", opening);

  /* oxlint-disable eslint/no-await-in-loop -- A call is one turn after another. */
  for (const [index, line] of input.business.entries()) {
    say("user", line);
    const tools: FakeTurn["tool_calls"] = [];
    // The agent's tool, as ElevenLabs calls it: our webhook, with the secret header we set up.
    const tool = async (args: JsonObject) => {
      const body = JSON.stringify({ ...args, call_ref: callRef });
      tools.push({ tool_name: "check_with_approval", params_as_json: body });
      const answer = desk.answerTool({
        url: "https://agent.example/calls/tool",
        method: "POST",
        headers: { "x-call-tool-secret": simulatedEnv.CALL_TOOL_SECRET },
        rawBody: body,
      });
      return { verdict: answer.body.verdict, say: answer.body.say };
    };
    const reply = await input.brain.turn(line, tool);
    say("agent", reply, tools);
    if (input.hangUpAfter !== undefined && index + 1 >= input.hangUpAfter)
      break;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  status = "done";
  const report = await desk.report(placed.callRef, ctl);
  return { placed, report, transcript, wire, started };
}

/** A brain from a script: for each business line, an optional tool question and a reply. */
export function scriptedBrain(steps: readonly BrainStep[]): Brain {
  let at = 0;
  return {
    start() {
      at = 0;
    },
    async turn(_heard, tool) {
      const step = steps[at] ?? { say: "Thank you, goodbye." };
      at += 1;
      if (step.ask === undefined) return step.say;
      const answer = await tool(step.ask);
      return step.say.replace("{say}", answer.say);
    },
  };
}
