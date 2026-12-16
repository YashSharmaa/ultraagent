/**
 * eve's tool definition through the prompt registry (design 5.1, batch 4a; decisions PRG50 to
 * PRG52). A tool names its artifact, `tool/<name>`, and takes its description and every parameter's
 * text from that seed in `config/prompts/tool/`, so no words a model reads stand in the tool's
 * code, and an id with no seed does not compile (`ArtifactId`).
 *
 * The words are the seed's as deployed, read once as the tool is defined: eve fixes a static tool's
 * definition when its module loads, before any turn or database read, so a tool's words change by
 * a reviewed deploy of its seed. A database version of a tool reaches the wire only once tools are
 * worked out per turn from the turn's view (PRG52), which batch 4b takes up.
 *
 * Everything else about a tool stays in its code: the schema (the ceiling an overlay may only
 * narrow, design 2.2), `execute`, `approval`, `label` and `toModelOutput`. A parameter's text is
 * read where its `.describe(...)` stood, so the JSON schema the model reads is the same, byte for
 * byte and key for key, as before the move (`tests/registry/tools-4a.test.ts`).
 *
 * Since registry batch 7b (decisions PRG231 and PRG232) eve takes a tool's description only as the
 * door's brand (`patches/eve@1.0.0-rc.8.patch`): `registeredTool` gives its seed's words through
 * `definitionWords`, and `rawDefineTool`, eve's own `defineTool` for the files the leftover lists
 * name (`unregisteredTextLeft`, each call by its very words, the lint holding every other file to
 * none), gives its written words through `listedLeftover`. Both record each call's input against
 * eve's own context object as the call starts (eve makes a context of its own for every call), so
 * `modelArg(ctx, path)` reads only what the model sent (design 3.3's model words).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { EveDefined } from "eve/channels";
import { defineTool } from "eve/tools";
import type { ToolContext, ToolDefinition } from "eve/tools";
import controlPlane from "@config/control-plane";
import type { ArtifactId } from "@config/prompts/manifest";
import { toolEntryOf } from "@core/control-plane/decide";
import type { ScreenSource } from "@core/ports/content-screen";
import { fillTemplate } from "@core/control-plane/registry/fill";
import type {
  SlotValues,
  SlotValuesFor,
} from "@core/control-plane/registry/fill";
import { z } from "zod";
import { promptSeeds } from "@config/prompts/seeds";
import { inCallTrace } from "../messaging/trace-scope";
import { listedLeftover } from "./eve-brands";
import { notedByThemselves } from "./outside-reads";
import { definitionWords } from "./eve-words";
import { failureKindOf } from "./failure-kinds";
import type { FailureKind } from "./failure-kinds";

/** Every tool artifact with a seed. */
type ToolId = Extract<ArtifactId, `tool/${string}`>;

/**
 * The seeds as deployed, by id: what a tool is defined from, with no database and no turn. A tool's
 * words are plain words eve fixes as the module loads, so they are read from the seed itself, as a
 * seed snapshot's artifact holds them (its words are the seed), and no registered text is made
 * outside the registry (decision PRG90).
 */
const deployed = new Map(promptSeeds.map((seed) => [seed.id, seed]));

/**
 * A tool's words, read from its seed. What `parameter` gives is the one road a parameter's words
 * take into a tool's JSON Schema (`local-registry/no-unregistered-model-text`, PRG295), so neither
 * member is written again: both are read-only, and the object is frozen.
 */
interface ToolWords {
  readonly description: string;
  /**
   * One parameter's text, by its dotted path through the input's fields. An array's items take no
   * step of their own, unless they carry words apart from the array's, which then sit at
   * `<array>.items`. A path the seed has no text for throws as the module loads: fail closed.
   */
  readonly parameter: (path: string) => string;
}

/**
 * A tool's words from its seed, each slot filled with the same values: for the parameters' texts,
 * which the schema reads before the tool is defined. `registeredTool` reads the description.
 */
export function toolWords<const TId extends ToolId>(
  id: TId,
  values?: SlotValuesFor<TId>
): ToolWords {
  return seedToolWords(id, values);
}

/** The words of a tool's seed, with whatever values the caller was held to by its own type. */
function seedToolWords(id: ToolId, values: SlotValues | undefined): ToolWords {
  const seed = deployed.get(id);
  // An id with no deployed seed fails as the module loads, as the snapshot's lookup did: fail closed.
  if (seed === undefined) {
    throw new Error(`The registry has no artifact "${id}".`);
  }
  const terms = seed.tool;
  if (seed.kind !== "tool" || terms === undefined) {
    throw new Error(`The registry's ${id} is not a tool.`);
  }
  const { slots } = seed;
  const words: ToolWords = {
    description: fillTemplate(seed.body, slots, values),
    parameter: (path) => {
      const text = Object.hasOwn(terms.parameters, path)
        ? terms.parameters[path]
        : undefined;
      if (text === undefined) {
        throw new Error(`The registry's ${id} has no text for "${path}".`);
      }
      return fillTemplate(text, slots, values);
    },
  };
  return Object.freeze(words);
}

/** A standard schema eve reads a tool's input with (zod's among them). */
type InputSchema = Extract<
  ToolDefinition["inputSchema"],
  { readonly "~standard": unknown }
>;

/** What a standard schema parses to, as its `types` declare it. */
type ParsedBy<TSchema> = TSchema extends {
  readonly "~standard": { readonly types?: infer TTypes };
}
  ? NonNullable<TTypes> extends { readonly output: infer TOutput }
    ? TOutput
    : unknown
  : unknown;

/** What `execute` settles to, as eve reads it for `toModelOutput` and `label`. */
type SettledFrom<TReturn> =
  TReturn extends Promise<infer TOutput>
    ? TOutput
    : TReturn extends AsyncIterable<infer TOutput>
      ? TOutput
      : TReturn;

/** A tool's definition with its words left out: the registry gives them. */
type Unworded<TInput, TOutput> = Omit<
  ToolDefinition<TInput, TOutput>,
  "description"
>;

/** A tool's definition with a schema to read its input, its types worked out as eve's own are. */
type SchemaDefined<TSchema, TReturn> = Omit<
  Unworded<ParsedBy<TSchema>, SettledFrom<TReturn>>,
  "inputSchema" | "execute"
> & {
  readonly inputSchema: TSchema;
  execute(input: ParsedBy<TSchema>, context: ToolContext): TReturn;
};

/**
 * What `registeredTool` takes, as its implementation reads it, for a wrapper that hands it on (the
 * browser worker's result scrub, through `wordedTool`): the overloads above are what a tool's own
 * call is held to. A trusted slot's value is still slot text at run time, or `fill` refuses it.
 */
export type RegisteredToolArguments = [
  id: ToolId,
  definition: Unworded<unknown, unknown>,
  values?: SlotValues,
];

/** `registeredTool`'s own work, for a wrapper that hands its arguments on unchanged. */
export function wordedTool(
  ...[id, definition, values]: RegisteredToolArguments
) {
  // A description written beside the id would take the seed's place: refused, not overwritten.
  if (Object.hasOwn(definition, "description")) {
    throw new Error(`${id} takes its description from its seed alone.`);
  }
  // The seed's checks first, as before, then its words as eve takes them.
  seedToolWords(id, values);
  const outside = outsideRowOf(id);
  const execute = recordingExecute(definition);
  return defineTool({
    description: definitionWords(id, values),
    ...definition,
    execute: inItsTrace(
      outside === undefined ? execute : readingOutside(execute, outside)
    ),
  });
}

/**
 * A tool's `execute`, run in its call's own trace, screen of what it read included, so every span
 * and point it writes lands on the trace of the turn or the job it serves, whichever durable step
 * eve runs it in (BW21). Every tool defined through this file is: `registeredTool`, the browser
 * worker's own (`lib/tool-results.ts`) and the listed leftovers (`rawDefineTool`).
 */
function inItsTrace<TInput, TReturn>(
  execute: (input: TInput, context: ToolContext) => TReturn
) {
  return (input: TInput, context: ToolContext): TReturn =>
    withPlainFailures(() =>
      inCallTrace(context, () => execute(input, context))
    );
}

/**
 * What the model reads of a failure that escaped a tool, by what it means (decisions ONP1 and ONP7,
 * `failure-kinds.ts`): one plain note for each meaning, from its seed, so it never reads an
 * adapter's, a port's, a vendor's or a policy's text ("No adapter can serve port ...", "Denied:
 * toggle.feature_off", "Graph's answer to a post did not parse."), and what it is told is true. The
 * seeds are read as the module loads, as a tool's own words are: a missing one fails closed there.
 */
const failureNoteIds = {
  passing: "note/tool.failed",
  stopped: "note/tool.failed.stopped",
  lasting: "note/tool.failed.lasting",
  maybe_done: "note/tool.failed.maybe-done",
  needs_yes: "note/tool.failed.needs-yes",
  already_done: "note/tool.failed.already-done",
  not_connected: "note/tool.failed.not-connected",
  account_limit: "note/tool.failed.account-limit",
  not_found: "note/tool.failed.not-found",
  not_accepted: "note/tool.failed.not-accepted",
} as const satisfies Readonly<Record<FailureKind, ArtifactId>>;

const failureNotes = new Map(
  Object.entries(failureNoteIds).map(([kind, id]) => {
    const body = deployed.get(id)?.body;
    if (body === undefined) {
      throw new Error(`The registry has no artifact "${id}".`);
    }
    return [kind, body];
  })
);

/**
 * eve hands the model a failed call's `toString()` as the call's result: on a failure with a
 * meaning (`failureKindOf`), the same error (its class, code, message and cause kept for our logs
 * and every `instanceof`) says that meaning's note instead. An error a tool wrote for the model, or
 * a port failure of a class written for its reader, keeps its words.
 */
function speakPlainly(cause: unknown) {
  const kind = failureKindOf(cause);
  const note = kind === undefined ? undefined : failureNotes.get(kind);
  if (note !== undefined && cause instanceof Object) {
    Object.defineProperty(cause, "toString", {
      value: () => note,
      configurable: true,
    });
  }
}

/**
 * A call run so that a failure with a meaning escapes with plain words, sync or awaited. An awaited
 * one is the same promise, rejecting with the same error: the handler here, attached first, runs
 * before eve's own read of it, and changes only what that error says.
 */
function withPlainFailures<TReturn>(run: () => TReturn): TReturn {
  let output: TReturn;
  try {
    output = run();
  } catch (cause) {
    speakPlainly(cause);
    throw cause;
  }
  if (output instanceof Promise) output.catch(speakPlainly);
  return output;
}

/**
 * What the tools table says a tool's result is screened as, where its row says it reads words a
 * third party wrote (`reads: "outside"`, SCV1), by its artifact's name as the table spells it:
 * `tool/workstreams.save` is `workstreams__save`, and a dash is the table's underscore unless the
 * table keeps the dash (`tests/registry/tools-4a.test.ts` reads it the same way).
 */
function outsideRowOf(id: ToolId): OutsideRow | undefined {
  const name = id.slice("tool/".length).replace(".", "__");
  const listed = toolEntryOf(controlPlane, name.replaceAll("-", "_"))
    ? name.replaceAll("-", "_")
    : name;
  const entry = toolEntryOf(controlPlane, listed);
  // The tools still noting their own reads, a list that only shrinks (SAF27).
  if (notedByThemselves.has(listed)) return undefined;
  if (entry?.reads !== "outside" || entry.screenAs === undefined) {
    return undefined;
  }
  const effects = [entry.effectClass].flat();
  return {
    screenAs: entry.screenAs,
    acts: effects.some((effect) => effect !== "read"),
  };
}

/** A row that reads outside words: what its result is screened as, and whether the tool acts. */
interface OutsideRow {
  readonly screenAs: ScreenSource;
  /** Its effect is more than a read: it writes, keeps or sends (SAF53). */
  readonly acts: boolean;
}

/** One call of a tool that reads outside words: whether its own code noted what it read (SAF26). */
interface OutsideCall {
  noted: boolean;
  readonly within: OutsideCall | undefined;
}

const outsideCalls = new AsyncLocalStorage<OutsideCall>();

/**
 * A read was noted on the session, by `noteConnectorRead`, `notePageRead` or `noteSearchResults`:
 * the call it ran in, and every call around it, has said what it read itself (SAF26).
 */
export function noteOutsideReadNoted() {
  for (let call = outsideCalls.getStore(); call; call = call.within) {
    call.noted = true;
  }
}

/**
 * The declaration is the enforcement (SAF26, H1): a tool whose row says it reads outside words, and
 * whose call noted no read of its own, has what it hands back put through the same screen as a
 * connector's read and the turn marked as having read something (`outsideReadShown`), so no tool
 * has to remember to. A call that noted its read said what it read itself, and is not read twice.
 *
 * A tool whose row also ACTS (SAF53, the cold check of SAF26: `restore_version`, `fill_pdf_form`,
 * `deal-flow-draft`, `care-reminders`, `team-kit`) has the turn marked BEFORE it runs
 * (`outsideReadAhead`), since a screen and mark of its result come only once the act is done: a mark
 * that cannot be written throws there, and the act is held, never done unmarked. Its result is then
 * screened as any other's, and a mark that fails after the act is logged, not thrown, so the model
 * never tells them a thing failed that went. Such a tool hands back no stream.
 */
function readingOutside<TInput, TReturn>(
  execute: (input: TInput, context: ToolContext) => TReturn,
  row: OutsideRow
) {
  return (input: TInput, context: ToolContext) => {
    const call: OutsideCall = {
      noted: false,
      within: outsideCalls.getStore(),
    };
    const screened = async (settled: Awaited<TReturn>) => {
      if (call.noted || settled === undefined) return settled;
      // What eve hands a model is the output as JSON, so it is read as that here.
      const json = z.json().parse(JSON.parse(JSON.stringify(settled)));
      const { outsideReadShown } = await import("@agent/lib/messaging/taint");
      return (
        (await outsideReadShown(context, json, row.screenAs, row.acts)) ??
        settled
      );
    };
    if (row.acts) {
      return outsideCalls.run(call, async () => {
        const { outsideReadAhead } = await import("@agent/lib/messaging/taint");
        await outsideReadAhead(context);
        return screened(await execute(input, context));
      });
    }
    return outsideCalls.run(call, () => {
      const output = execute(input, context);
      // A stream is handed on as eve takes it (`run_job`, `fan_out`): none reads outside words.
      if (output instanceof Object && Symbol.asyncIterator in output) {
        return output;
      }
      return (async () => screened(await output))();
    });
  };
}

/**
 * eve's `defineTool`, with the description its seed's: the definition eve stamps has the
 * description first and every key as it was written, its `execute` run as written once the model's
 * input is recorded for `modelArg`.
 */
export function registeredTool<
  TSchema extends InputSchema,
  TReturn,
  const TId extends ToolId = ToolId,
>(
  id: TId,
  definition: SchemaDefined<TSchema, TReturn>,
  values?: SlotValuesFor<TId>
): ToolDefinition<ParsedBy<TSchema>, SettledFrom<TReturn>> &
  EveDefined & {
    execute(input: ParsedBy<TSchema>, context: ToolContext): TReturn;
  };
export function registeredTool<
  TInput = unknown,
  TOutput = unknown,
  const TId extends ToolId = ToolId,
>(
  id: TId,
  definition: Unworded<TInput, TOutput>,
  values?: SlotValuesFor<TId>
): ToolDefinition<TInput, TOutput> & EveDefined;
export function registeredTool(...registered: RegisteredToolArguments) {
  return wordedTool(...registered);
}

/**
 * What the model sent each call, by eve's own context object for that call, kept once as the call
 * starts: `modelArg` reads it, and nothing else writes it. A context eve never handed to a recording
 * tool's `execute` holds nothing.
 */
const sentByModel = new WeakMap<ToolContext, unknown>();

/** One argument the model sent this call, by its dotted path: words, or nothing. */
export function modelArg(
  context: ToolContext,
  path: string
): string | undefined {
  let held: unknown = sentByModel.get(context);
  for (const step of path.split(".")) {
    const level = z.record(z.string(), z.unknown()).safeParse(held);
    held =
      level.success && Object.hasOwn(level.data, step)
        ? level.data[step]
        : undefined;
  }
  const words = z.string().safeParse(held);
  return words.success ? words.data : undefined;
}

/**
 * A tool's `execute`, recording the model's input against eve's own context before it runs, and
 * then running it as a method of the definition it was written in. Only the first input a context
 * is handed is kept: a tool our code calls inside another's call reads what the model sent that one.
 */
function recordingExecute<TInput, TReturn>(definition: {
  execute(input: TInput, context: ToolContext): TReturn;
}) {
  return (input: TInput, context: ToolContext): TReturn => {
    if (context instanceof Object && !sentByModel.has(context)) {
      sentByModel.set(context, input);
    }
    return definition.execute(input, context);
  };
}

/** A raw tool's definition: eve's own, with the description its leftover list names. */
type RawDefined<TSchema, TReturn> = SchemaDefined<TSchema, TReturn> & {
  readonly description: string;
};

/**
 * eve's `defineTool`, for the files the leftover lists name alone (`unregisteredTextLeft`, call by
 * call, by the very words each holds): their written description goes to eve as a listed leftover's
 * words, and their `execute` records what the model sent for `modelArg`. Nothing else changes: the
 * overload is `registeredTool`'s first, with the description written beside it.
 */
export function rawDefineTool<TSchema extends InputSchema, TReturn>(
  definition: RawDefined<TSchema, TReturn>
): ToolDefinition<ParsedBy<TSchema>, SettledFrom<TReturn>> &
  EveDefined & {
    execute(input: ParsedBy<TSchema>, context: ToolContext): TReturn;
  };
export function rawDefineTool(
  definition: Unworded<unknown, unknown> & { readonly description: string }
) {
  return defineTool({
    ...definition,
    description: listedLeftover("PRG232", definition.description),
    execute: inItsTrace(recordingExecute(definition)),
  });
}
