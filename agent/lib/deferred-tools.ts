/**
 * Deferred tool loading on a person's own turn (plan O.3, F24; decision CSP2). The tools
 * `core/turn/deferred-tools.ts` lists go to the framework marked `deferred`, so they leave the
 * call's tool list and the framework's count against the compaction line, and the coordinator
 * finds one with `eve__search` and runs it with `eve__tool` when it needs it. The framework then
 * runs it as a direct call, its approval and hooks by its own name.
 *
 * A call through `eve__tool` reaches the model's gate as `eve__tool`, so a deferred tool asks the
 * gate by its own name before it runs: a market that refuses it refuses it here too, as the gate
 * refuses a direct call to it (decision FC7).
 *
 * The switch is read by market status (FD1) off the effective plane, which is async, and a tool
 * list is worked out with no wait: so each market's reading is held for a while and read again
 * behind it, and a market not read yet keeps every tool on the list, as before.
 */
import { calls } from "eve/events";
import type { CallObservation, SessionView } from "eve/events";
import { defineTool } from "eve/tools";
import type { DynamicToolSet } from "eve/tools";
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";
import controlPlane from "@config/control-plane";
import { deferredToolLoading } from "@config/settings";
import { ownEntry, toolEntryOf } from "@core/control-plane/decide";
import {
  broughtBack,
  broughtBackBy,
  bringsBackSchema,
  defersTool,
  lastReached,
} from "@core/turn/deferred-tools";

interface Reading {
  readonly on: boolean;
  readonly until: number;
}

/** Each market's switch, as last read, and until when that reading stands. */
const readings = new Map<string, Reading>();

async function readSwitch(market: string) {
  const { productionComposition } = await import("@compose/production");
  const { plane } = await productionComposition.source.effective();
  return ownEntry(plane.markets, market)?.status === "internal"
    ? deferredToolLoading.on.internal
    : deferredToolLoading.on.otherwise;
}

/** Whether a market defers its rare tools now: its last reading, read again once it is old. */
function deferralOn(market: string, now = Date.now()) {
  const held = readings.get(market);
  if (held === undefined || held.until <= now) {
    // Held while it is read, so one call reads it and the others keep the last answer.
    readings.set(market, {
      on: held?.on ?? false,
      until: now + deferredToolLoading.readForMs,
    });
    void readSwitch(market).then(
      (on) => {
        readings.set(market, {
          on,
          until: Date.now() + deferredToolLoading.readForMs,
        });
        return on;
      },
      () => undefined
    );
  }
  return held?.on ?? false;
}

const offerInput = z.looseObject({ tool: z.string() });

/**
 * What this session has already reached for by name: a tool it ran (through `eve__tool` too, which
 * records the tool's own name) or offered with `offer_next`, so a yes to the offer, or a second use,
 * finds it on the list; and what a tool's own result brought back, such as the picture tools after
 * a code job refused as a picture (OM-1).
 */
function reachedIn(view: SessionView | undefined): ReadonlySet<string> {
  if (view === undefined) return new Set();
  return lastReached(
    calls(view, { kind: "tool" }).flatMap((call) => {
      const offered =
        call.name === "offer_next" ? offerInput.safeParse(call.input) : null;
      return offered?.success
        ? [call.name, offered.data.tool]
        : [call.name].concat(
            // start_task's own result brings any rare tool back; another of ours brings back only
            // the tool its own question names (WT16), since a result can carry words from outside,
            // such as a page's (OX12).
            call.name === "start_task"
              ? broughtBackIn(call.output)
              : broughtBackBy(call.name, broughtBackIn(call.output))
          );
    }),
    deferredToolLoading.bringBackAtMost
  );
}

/** The deferred tools a call's result brought back by name (OM-1), read here at the boundary. */
function broughtBackIn(output: CallObservation["output"]) {
  const read = bringsBackSchema.safeParse(output);
  return read.success ? broughtBack(read.data.brings_back) : [];
}

/** What a deferred tool's own execute is called with and gives back, as the framework calls it. */
type ToolExecute = (input: never, context: never) => Promise<JsonValue>;

const executable = z.looseObject({
  execute: z.custom<ToolExecute>((value) => value instanceof Function),
});

/** The one field of a tool's context the gate's controller reads past the session. */
const abortable = z.looseObject({
  abortSignal: z.instanceof(AbortSignal).optional(),
});

/** A deferred tool, which asks the gate by its own name before it does anything. */
function deferredEntry(
  name: string,
  effectClass: "read" | "reversible",
  tool: DynamicToolSet[string]
) {
  const run = executable.parse(tool).execute;
  return defineTool({
    ...tool,
    deferred: true,
    async execute(input: never, context: never) {
      const { turnStack } = await import("@agent/lib/turn-stack");
      const { stack, ctl } = await turnStack(context);
      // Its row's switch and port too, as the gate reads them for a direct call (FC7); and only a
      // plain yes runs it, since nothing here can ask (AF5).
      const entry = toolEntryOf(controlPlane, name);
      const decision = await stack.authorize(
        {
          tool: name,
          effectClass,
          port: entry?.port,
          features: entry?.feature ? [entry.feature] : undefined,
        },
        ctl(abortable.parse(context).abortSignal)
      );
      if (decision.outcome !== "allow") {
        throw new Error(`${name} is not offered here.`);
      }
      return run(input, context);
    },
  });
}

/**
 * A person's own call's tools, with the rare ones deferred where their market has the switch on.
 * Anything not a plain tool with its own execute (a provider's, a workflow's) is left as it is.
 */
export function withRareToolsDeferred(
  tools: DynamicToolSet,
  input: {
    readonly market: string;
    readonly view?: SessionView | undefined;
    readonly now?: number;
    /**
     * Tools this turn's own words asked for (the hard-moment GIF line, decision PSV1): kept on the list as
     * if reached already, so the model holds them by name and never says it can't.
     */
    readonly askedThisTurn?: readonly string[] | undefined;
  }
): DynamicToolSet {
  if (!deferralOn(input.market, input.now)) return tools;
  const reached = new Set([
    ...reachedIn(input.view),
    ...(input.askedThisTurn ?? []),
  ]);
  const deferredNames: string[] = [];
  const entries = Object.entries(tools).map(([name, tool]) => {
    const effectClass = toolEntryOf(controlPlane, name)?.effectClass;
    if (
      !executable.safeParse(tool).success ||
      "task" in tool ||
      "serve" in tool ||
      (effectClass !== "read" && effectClass !== "reversible") ||
      !defersTool({ name, effectClass, reachedThisSession: reached })
    ) {
      return [name, tool] as const;
    }
    deferredNames.push(name);
    return [name, deferredEntry(name, effectClass, tool)] as const;
  });
  return deferredNames.length > 0 ? Object.fromEntries(entries) : tools;
}
