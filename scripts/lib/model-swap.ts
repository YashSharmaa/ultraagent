/**
 * A stack and a model per route, from an eval's flags (decision ORA9): `--stack <id>` and
 * `--model <route>=<id>[@<context tokens>]`, once for each route that moves. A stack that serves at
 * `internal` alone goes on as the market's internal stack, with the market at `internal`, as FD1's
 * overlay would serve it; any other goes on as its stack. Each model goes to the adapter that
 * answers its route on that stack, and that adapter's own check refuses one it would not send, an
 * id off OpenRouter's allow-list or a window bigger than the model holds, before anything is spent.
 */
import { adapterRegistry } from "@compose/registry";
import { effectiveLlmRoute } from "@core/control-plane/chain";
import { validateControlPlane } from "@core/control-plane/define";
import {
  buildEffectiveControlPlane,
  controlPlaneTree,
  setAtPath,
} from "@core/control-plane/overrides";
import type {
  ControlPlane,
  JsonValue,
  LlmRoute,
} from "@core/control-plane/types";
import { jsonValueSchema, llmRouteSchema } from "@core/control-plane/types";
import { modelCode } from "@core/telemetry/sanitize";

export interface ModelSwap {
  readonly route: LlmRoute;
  readonly model: string;
  /** The model's own window, where it holds less than the route counts on. */
  readonly contextWindowTokens?: number | undefined;
}

const swapPattern = /^([A-Za-z]+)=([^@\s]+)(?:@(\d+))?$/u;

/** Every `--model <route>=<id>` flag. A bare `--model <id>` is some other script's, and is left. */
export function modelSwaps(argv: readonly string[]): readonly ModelSwap[] {
  return argv.flatMap((flag, at): readonly ModelSwap[] => {
    const value = argv[at + 1];
    if (flag !== "--model" || value === undefined || !value.includes("=")) {
      return [];
    }
    const [, route, model, tokens] = swapPattern.exec(value) ?? [];
    const parsed = llmRouteSchema.safeParse(route);
    if (!parsed.success || model === undefined) {
      throw new Error(
        `--model takes <route>=<model id>, such as reply=anthropic/claude-sonnet-5.5, with @<tokens> after it for a model that holds less context than the route counts on. "${value}" is not one.`
      );
    }
    return [
      {
        route: parsed.data,
        model,
        contextWindowTokens: tokens === undefined ? undefined : Number(tokens),
      },
    ];
  });
}

/** The adapter that answers a route on a stack: the stack's own list for that route, or its first. */
function adapterFor(plane: ControlPlane, stackId: string, route: LlmRoute) {
  const stack = Object.hasOwn(plane.stacks, stackId)
    ? plane.stacks[stackId]
    : undefined;
  if (!stack) throw new Error(`There is no stack "${stackId}".`);
  const adapter =
    stack.llm.routeAdapters?.[route]?.[0] ?? stack.llm.adapters[0];
  if (adapter === undefined)
    throw new Error(`"${stackId}" has no LLM adapter.`);
  return adapter;
}

/** The edits that put a market on a stack, and each model on its route. */
export function swapEdits(input: {
  readonly plane: ControlPlane;
  readonly market: string;
  readonly stackId: string | undefined;
  readonly swaps: readonly ModelSwap[];
}): readonly (readonly [string, JsonValue])[] {
  const { plane, market, stackId, swaps } = input;
  const current = Object.hasOwn(plane.markets, market)
    ? plane.markets[market]
    : undefined;
  if (!current) throw new Error(`There is no market "${market}".`);
  const served = stackId ?? current.internalStack ?? current.stack;
  const onStack: readonly (readonly [string, JsonValue])[] =
    stackId === undefined
      ? []
      : plane.stacks[stackId]?.internalOnly === true
        ? [
            [`markets.${market}.status`, "internal"],
            [`markets.${market}.internalStack`, stackId],
          ]
        : [[`markets.${market}.stack`, stackId]];
  const edits: (readonly [string, JsonValue])[] = [...onStack];
  for (const { route, model, contextWindowTokens } of swaps) {
    const adapter = adapterFor(plane, served, route);
    const at = `markets.${market}.overrides.llm.routes.${adapter}.${route}`;
    edits.push([`${at}.model`, model]);
    if (contextWindowTokens !== undefined) {
      edits.push([`${at}.contextWindowTokens`, contextWindowTokens]);
    }
  }
  return edits;
}

/** The file with these edits on it, checked as a deploy would check it. */
export function planeWith(
  plane: ControlPlane,
  edits: readonly (readonly [string, JsonValue])[]
): ControlPlane {
  const tree = edits.reduce<JsonValue>(
    (current, [path, value]) => setAtPath(current, path, value),
    controlPlaneTree(plane)
  );
  const result = validateControlPlane(tree);
  if (!result.ok) throw new Error(result.issues.join("\n"));
  return result.plane;
}

/** What a server would run from this file: FD1's overlay on it, and no rows. */
export function servedPlane(file: ControlPlane): ControlPlane {
  return buildEffectiveControlPlane({
    file,
    layers: [],
    declarations: adapterRegistry.map((definition) => definition.handling),
  }).plane;
}

/** Throws with the adapter's own reason when it would not send a swapped model. */
export function assertSwapsSendable(
  file: ControlPlane,
  market: string,
  swaps: readonly ModelSwap[]
) {
  const served = servedPlane(file);
  const stackId = served.markets[market]?.stack ?? "";
  for (const { route, model } of swaps) {
    const adapter = adapterFor(served, stackId, route);
    const definition = adapterRegistry.find(({ id }) => id === adapter);
    const spec = effectiveLlmRoute(
      served,
      market,
      definition?.routesFrom ?? adapter,
      route
    );
    const refused = (definition?.checkRoute?.(spec) ?? []).flatMap((issue) =>
      issue.kind === "refused" && issue.modelId === model ? [issue.why] : []
    );
    if (refused.length > 0) {
      throw new Error(
        `${adapter} will not send ${route} to "${model}": ${refused.join(" ")}`
      );
    }
  }
}

/**
 * The edits that leave one adapter alone on a market's chain, so no other vendor can answer for it.
 * One whose routes come from the internal stack gets its whole table, as served, copied into the
 * market's own overrides: a market's adapter list is checked against its own stack's routes too.
 */
export function pinEdits(
  file: ControlPlane,
  market: string,
  adapter: string
): readonly (readonly [string, JsonValue])[] {
  const pin: readonly [string, JsonValue] = [
    `markets.${market}.overrides.llm.adapters`,
    [adapter],
  ];
  const own = file.stacks[file.markets[market]?.stack ?? ""];
  const routesFrom =
    adapterRegistry.find(({ id }) => id === adapter)?.routesFrom ?? adapter;
  if (own && Object.hasOwn(own.llm.routes, routesFrom)) return [pin];
  const served = servedPlane(file);
  const table = Object.fromEntries(
    llmRouteSchema.options.map((route) => [
      route,
      effectiveLlmRoute(served, market, routesFrom, route),
    ])
  );
  return [
    pin,
    [
      `markets.${market}.overrides.llm.routes.${routesFrom}`,
      jsonValueSchema.parse(table),
    ],
  ];
}

/** One ledger row, as far as a fallback check reads it. */
export interface AnsweredRow {
  readonly port?: string | undefined;
  readonly adapter: string;
  readonly route?: string | undefined;
  readonly model?: string | undefined;
}

/**
 * Each swapped route, with the model calls on it that some other model answered (decision LS9):
 * OpenAI behind OpenRouter on `openrouter-eval`, a fallback model, or a market that served its own
 * stack after all. A run that fell back does not measure the model it was given, and says so.
 */
export function fellBack(
  rows: readonly AnsweredRow[],
  swaps: readonly ModelSwap[]
) {
  return swaps.map(({ route, model }) => {
    const onRoute = rows.filter(
      (row) => row.route === route && (row.port ?? "llm") === "llm"
    );
    // A row read back from the ledger holds the id as a code, a slash read as a colon (BM6).
    const elsewhere = onRoute.filter(
      (row) =>
        row.model === undefined || modelCode(row.model) !== modelCode(model)
    );
    const by: Record<string, number> = {};
    for (const row of elsewhere) {
      const who = `${row.model ?? "an unnamed model"} on ${row.adapter}`;
      by[who] = (by[who] ?? 0) + 1;
    }
    return { route, model, calls: elsewhere.length, of: onRoute.length, by };
  });
}

/** The flag a run prints: a line for each swapped route that fell back, or nothing. */
export function fellBackLines(checks: ReturnType<typeof fellBack>) {
  return checks
    .filter(({ calls }) => calls > 0)
    .map(
      ({ route, model, calls, of, by }) =>
        `FELL BACK: ${route} was answered by ${Object.entries(by)
          .map(([who, count]) => `${who} (${String(count)})`)
          .join(
            ", "
          )} on ${String(calls)} of ${String(of)} calls, so this run does not measure ${model} there.`
    );
}
