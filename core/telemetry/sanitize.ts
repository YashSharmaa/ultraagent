/**
 * The last check before a span or a metric goes anywhere. The names are closed by type, and
 * this closes the values: a value that is not a number, a boolean or a short code is dropped
 * and counted, because a free-form string is how a person's words end up in a trace. A count
 * above zero on either of these is meant to page someone.
 */
import { z } from "zod";
import { PortError } from "../ports/common";
import { metricLabelNames, spanAttributeNames } from "../ports/telemetry";
import type {
  MetricLabels,
  MetricLabelName,
  SpanAttributeName,
  SpanAttributes,
  TelemetryFields,
} from "../ports/telemetry";

const attributeNames: ReadonlySet<string> = new Set(spanAttributeNames);
const labelNames: ReadonlySet<string> = new Set(metricLabelNames);

/** A code, an id or a host. No spaces, so no sentence fits. */
const codeValue = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;

const labelValueSchema = z.string().regex(codeValue);
const attributeValueSchema = z.union([
  z.boolean(),
  z.number(),
  labelValueSchema,
]);
const codedFailureSchema = z.looseObject({ code: labelValueSchema });

/**
 * The plane's own tables a person or a decision can be filed under before a country is known:
 * `__default__` (where everyone unplaced is sent), `__held__`, `__deny__`, and `noMarket`
 * (`__none__`). None is a market, and no code starts with an underscore, so as a `market` they are
 * held as no market, as the decision recorder's `countedMarket` holds them (B4Y1), rather than
 * dropped as a leak that pages AL8 (decision KI3). Anything else not a code still counts.
 */
const planeTables: ReadonlySet<TelemetryFields[string]> = new Set([
  "__default__",
  "__held__",
  "__deny__",
  "__none__",
]);

function isPlaneTable(name: string, value: TelemetryFields[string]) {
  return name === "market" && planeTables.has(value);
}

export function isTelemetryCode(value: string) {
  return codeValue.test(value);
}

/**
 * A model id as the ledger and telemetry hold it (decision BM6). A slash is no code character, so
 * an id that names its family before one, as OpenRouter's do (`family/model`), is held with a colon
 * in its place (`family:model`): one id for one model, since no id a route may send has a colon of
 * its own. Every other id is held as it is. Without this the ledger refused every such call's row,
 * and the founders' ceiling never counted it.
 */
export function modelCode(model: string) {
  return model.replaceAll("/", ":");
}

function isAttributeName(name: string): name is SpanAttributeName {
  return attributeNames.has(name);
}

function isLabelName(name: string): name is MetricLabelName {
  return labelNames.has(name);
}

export interface Sanitized<T> {
  readonly clean: T;
  /** Names that are not on the list. */
  readonly unknownNames: number;
  /** Values that could have held something a person wrote. */
  readonly suspectValues: number;
}

export function sanitizeAttributes(
  attributes: TelemetryFields
): Sanitized<SpanAttributes> {
  const clean: Partial<Record<SpanAttributeName, string | number | boolean>> =
    {};
  let unknownNames = 0;
  let suspectValues = 0;
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined) continue;
    if (!isAttributeName(name)) {
      unknownNames += 1;
      continue;
    }
    if (isPlaneTable(name, value)) continue;
    const parsed = attributeValueSchema.safeParse(value);
    if (parsed.success) clean[name] = parsed.data;
    else suspectValues += 1;
  }
  return { clean, unknownNames, suspectValues };
}

export function sanitizeLabels(
  labels: TelemetryFields
): Sanitized<MetricLabels> {
  const clean: Partial<Record<MetricLabelName, string>> = {};
  let unknownNames = 0;
  let suspectValues = 0;
  for (const [name, value] of Object.entries(labels)) {
    if (value === undefined) continue;
    if (!isLabelName(name)) {
      unknownNames += 1;
      continue;
    }
    if (isPlaneTable(name, value)) continue;
    const parsed = labelValueSchema.safeParse(value);
    if (parsed.success) clean[name] = parsed.data;
    else suspectValues += 1;
  }
  return { clean, unknownNames, suspectValues };
}

/** A failure's closed tag. An error's message can quote anything, so it never goes in. */
export function errorTagOf(cause: unknown) {
  if (!(cause instanceof Error)) return "unexpected";
  const coded = codedFailureSchema.safeParse(cause);
  if (coded.success) return coded.data.code;
  return isTelemetryCode(cause.name) ? cause.name : "unexpected";
}

/** A send its own time limit stopped: the channel's closed code, beside the vendor's. */
export const channelTimeoutTag = "channel.timeout";
/** A send stopped before its time ran out: a cancel, a steer, a process going down. */
export const channelAbortedTag = "channel.aborted";

const abortNames: ReadonlySet<string> = new Set(["AbortError", "TimeoutError"]);

/**
 * Whether a channel's call failed because it was stopped, and if so which way: its own time limit
 * (`channel.timeout`) or a stop before that (`channel.aborted`). A stop is a code of ours ending in
 * `.aborted` or `.timeout` (`telegram.aborted`, `linq.aborted`), or the runtime's own abort, and
 * which way is read from the call's signal: a signal a timer ended carries a `TimeoutError`, as
 * `AbortSignal.timeout` makes it, and so does a passed deadline. Undefined for any other failure,
 * which keeps its own tag (2026-11-30: a send that timed out read as `unexpected`).
 */
export function stoppedTagOf(
  cause: unknown,
  stop: {
    readonly signal?: AbortSignal | undefined;
    readonly deadlineAt?: number | undefined;
    readonly now: number;
  }
) {
  const code = errorTagOf(cause);
  // The runtime's own stops are errors (`DOMException` is one), named by the runtime.
  const causeName = cause instanceof Error ? cause.name : undefined;
  const reason: unknown = stop.signal?.reason;
  const reasonName = reason instanceof Error ? reason.name : undefined;
  const stopped =
    code.endsWith(".aborted") ||
    code.endsWith(".timeout") ||
    abortNames.has(causeName ?? "");
  if (!stopped) return undefined;
  const timedOut =
    reasonName === "TimeoutError" ||
    causeName === "TimeoutError" ||
    code.endsWith(".timeout") ||
    (stop.deadlineAt !== undefined && stop.now >= stop.deadlineAt);
  return timedOut ? channelTimeoutTag : channelAbortedTag;
}

/**
 * The names the language and the runtime give their own errors. A person's code cannot choose one
 * of these, and an exception class it defines is never on the list.
 */
const platformErrorNames: ReadonlySet<string> = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "EvalError",
  "URIError",
  "AggregateError",
  "AbortError",
  "TimeoutError",
  "ZodError",
]);

/** A Postgres SQLSTATE, such as `22001` or `40P01`: its class and subclass, from the server. */
const sqlState = /^[0-9A-Z]{5}$/u;

/** A Node or undici system code: `ECONNRESET`, `ERR_STREAM_PREMATURE_CLOSE`, `UND_ERR_SOCKET`. */
const systemCode =
  /^(?:E[A-Z0-9]{2,20}|ERR_[A-Z0-9_]{2,60}|UND_ERR_[A-Z0-9_]{2,40}|ABORT_ERR)$/u;

/**
 * Whether a failure's tag is one the platform writes: a built-in error's name, a Node or undici
 * system code, or a Postgres SQLSTATE. A person's code cannot choose one of these.
 */
export function isPlatformFailureTag(tag: string) {
  return (
    platformErrorNames.has(tag) || sqlState.test(tag) || systemCode.test(tag)
  );
}

/**
 * A failure's tag for a log line and `ops.failure` (R19), from a closed list rather than a shape:
 * our own `PortError` codes, which our code writes, and what the platform names (a built-in
 * error's name, a Node or undici system code, a Postgres SQLSTATE). An exception class or a code a
 * person's own code made up reads as a code too, so `errorTagOf` would print it; this says
 * `unexpected` instead, as `computeErrorTag` does for a machine's.
 */
export function failureTagOf(cause: unknown) {
  if (!(cause instanceof Error)) return "unexpected";
  if (cause instanceof PortError) {
    return isTelemetryCode(cause.code) ? cause.code : "unexpected";
  }
  // A web error's number (a DOMException's legacy `code`) says less than its name, so only a
  // written code counts here.
  const code = codedFailureSchema.safeParse(cause);
  if (
    code.success &&
    (sqlState.test(code.data.code) || systemCode.test(code.data.code))
  ) {
    return code.data.code;
  }
  return platformErrorNames.has(cause.name) ? cause.name : "unexpected";
}

/** Which order of magnitude, so a size can be seen without being a fingerprint. */
export function bytesBucket(bytes: number) {
  if (bytes < 1024) return "lt_1k";
  if (bytes < 1024 * 1024) return "lt_1m";
  if (bytes < 10 * 1024 * 1024) return "lt_10m";
  return "ge_10m";
}

export function itemsBucket(count: number) {
  if (count === 0) return "0";
  if (count <= 10) return "1_10";
  if (count <= 100) return "11_100";
  return "gt_100";
}
