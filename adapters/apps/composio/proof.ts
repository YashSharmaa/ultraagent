/**
 * The zero-retention proof (apps plan 1.1, with the cold review's positive control). Composio has
 * no field that says zero retention is on and no switch per call, so the proof is the effect: a
 * fixed call with nobody's data in it (Hacker News user "pg", Composio's own example) runs through
 * a session of ours, and its log is read back by its id.
 *
 * A log proves nothing unless it is found by its id with the right tool, the right session and the
 * right status, and its content field (`data`) has an outline recorded from a no-content log. Any other
 * outline, a 404, a missing field or a log that says something unexpected is unproven, never a pass.
 * A control call in a second project with zero retention off must show content in the same field
 * at the same time, which proves the check can tell the two apart; with no control project set the
 * proof does not pass.
 *
 * Recorded 2026-11-21 on an account on the free plan (2,000 requests a minute, the free plan's
 * figure; zero retention is not offered there): a log with content. `data.request` holds
 * `payload`, the call's arguments, and `data.response.body` the tool's whole answer, with `logs`
 * naming the address the tool fetched. The outline of a no-content log could not be recorded, since
 * that needs a paid plan with zero retention on, so `noContentOutlines` is empty and the proof
 * cannot pass until an operator records one there (CMB1a: the founders' own tests at `internal`
 * run without it, and everyone else's calls are refused).
 *
 * After a real call under the proof, its log is read the same way. Content there trips this
 * instance: every later call is refused for the life of the process, and after a restart the canary
 * finds the same content, so it stays refused until zero retention is back on. An unproven log only
 * marks the canary stale, so the next call runs it again first.
 */
import { z } from "zod";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import type { AppCallPolicy } from "@core/ports/apps";
import type { Ctl } from "@core/ports/common";
import {
  foldJson,
  jsonRecordOf,
  jsonTextOf,
  someJsonNode,
} from "@core/ports/json-walk";
import { readbackMismatch, sessionBody } from "./session";
import type { SessionSpec } from "./session";
import type { ComposioWire } from "./wire";

/** The canary call: public data, a made-up owner, no connected account. */
export const canaryCall = {
  app: "hackernews",
  action: "HACKERNEWS_GET_USER",
  arguments: { username: "pg" },
  owner: `u_${"0".repeat(64)}`,
} as const;

export type LogVerdict = "no-content" | "content" | "unproven";

/**
 * Outlines of `data` in a no-content log, each as `outlineOf` writes it, recorded from a live log on a
 * zero-retention project. None is recorded yet (see above), so nothing matches.
 */
export const noContentOutlines: readonly string[] = [];

/** The two fields a log with content carried on 2026-11-21: the arguments and the tool's answer. */
const contentFields = ["request.payload", "response.body"] as const;

const logSchema = z.looseObject({
  id: z.string(),
  status: z.string(),
  metadata: z.looseObject({
    tool: z.looseObject({ slug: z.string(), version: z.string().optional() }),
  }),
  context: z.looseObject({ session_id: z.string() }),
});

/** Code-unit order, as `toSorted()` puts strings. */
const byKey = ([a]: [string, string], [b]: [string, string]) =>
  a < b ? -1 : a > b ? 1 : 0;

/** A leaf's kind, as an outline says it. */
function kindOf(leaf: JsonValue) {
  if (leaf === null) return "null";
  if (leaf === true || leaf === false) return "boolean";
  if (Number.isFinite(leaf)) return "number";
  return jsonTextOf(leaf) === undefined ? "unknown" : "string";
}

/**
 * A value's structure with every leaf replaced by its kind, keys sorted. One fold on an explicit
 * stack with no copy of any level (RLY7); a list is said as empty or not and never gone into.
 */
export function outlineOf(value: JsonValue | undefined): string {
  if (value === undefined) return "absent";
  return foldJson<string>(value, {
    leaf: kindOf,
    listWhole: (items) => (items.length === 0 ? "[]" : "[…]"),
    list: (items) => (items.length === 0 ? "[]" : "[…]"),
    record: (entries) =>
      `{${entries
        .toSorted(byKey)
        .map(([key, text]) => `${key}:${text}`)
        .join(",")}}`,
  });
}

function at(value: JsonValue | undefined, path: string) {
  let here: JsonValue | undefined = value;
  for (const part of path.split(".")) {
    const record = jsonRecordOf(here);
    if (record === undefined) return undefined;
    here = record[part];
  }
  return here;
}

function hasSomething(value: JsonValue | undefined) {
  if (value === undefined || value === null || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  const record = jsonRecordOf(value);
  return record === undefined ? true : Object.keys(record).length > 0;
}

/** How many telltales a log is checked for at most. */
const mostTelltales = 50;

/**
 * Every string leaf of four or more characters, which only content would repeat: the first 50, in
 * the order the values are written. One walk with no copy, which stops at the 50th (RLY7).
 */
export function telltalesOf(...values: readonly (JsonValue | undefined)[]) {
  const found = new Set<string>();
  for (const value of values) {
    const full = someJsonNode(value, (node) => {
      const text = jsonTextOf(node);
      if (text !== undefined && text.length >= 4) found.add(text);
      return found.size >= mostTelltales;
    });
    if (full) break;
  }
  return [...found];
}

export interface LogExpectation {
  readonly logId: string;
  readonly action: string;
  readonly sessionId: string;
  readonly status: "success" | "error";
  /** Strings from the call's arguments and answer; any of them in the log is content. */
  readonly telltales: readonly string[];
}

/** What one log shows, judged against what the call was. */
export function judgeLog(
  body: JsonValue | undefined,
  expect: LogExpectation,
  recordedNoContent: readonly string[] = noContentOutlines
): LogVerdict {
  const log = logSchema.safeParse(body);
  if (!log.success) return "unproven";
  if (
    log.data.id !== expect.logId ||
    log.data.metadata.tool.slug !== expect.action ||
    log.data.context.session_id !== expect.sessionId ||
    log.data.status !== expect.status
  ) {
    return "unproven";
  }
  const data = at(body, "data");
  if (contentFields.some((path) => hasSomething(at(data, path)))) {
    return "content";
  }
  const whole = JSON.stringify(body);
  if (expect.telltales.some((telltale) => whole.includes(telltale))) {
    return "content";
  }
  return recordedNoContent.includes(outlineOf(data))
    ? "no-content"
    : "unproven";
}

const executeSchema = z.looseObject({
  data: z.json().optional(),
  error: z.string().nullable().optional(),
  log_id: z.string(),
  result_type: z.string(),
});

const createdSchema = z.looseObject({ session_id: z.string() });

export interface ProofStatus {
  readonly proven: boolean;
  readonly at?: number | undefined;
  readonly reason?: string | undefined;
}

/** One canary through one project, judged. Never throws: anything odd is unproven. */
async function runCanary(
  wire: ComposioWire,
  signal: AbortSignal,
  recordedNoContent: readonly string[]
): Promise<{ readonly verdict: LogVerdict; readonly reason: string }> {
  const spec: SessionSpec = {
    owner: canaryCall.owner,
    app: canaryCall.app,
    tools: [canaryCall.action],
    readOnly: true,
    injectionCheck: false,
  };
  let sessionId: string | undefined;
  try {
    const created = createdSchema.safeParse(
      await wire.ok("POST", "/tool_router/session", {
        body: sessionBody(spec),
        signal,
      })
    );
    if (!created.success) return { verdict: "unproven", reason: "session" };
    sessionId = created.data.session_id;
    const readback = await wire.ok(
      "GET",
      `/tool_router/session/${encodeURIComponent(sessionId)}`,
      { signal }
    );
    const mismatch = readbackMismatch(spec, sessionId, readback);
    if (mismatch !== undefined) {
      return { verdict: "unproven", reason: `readback:${mismatch}` };
    }
    const canaryArguments: JsonObject = { ...canaryCall.arguments };
    const ran = executeSchema.safeParse(
      await wire.ok(
        "POST",
        `/tool_router/session/${encodeURIComponent(sessionId)}/execute`,
        {
          body: { tool_slug: canaryCall.action, arguments: canaryArguments },
          signal,
        }
      )
    );
    if (!ran.success || ran.data.result_type !== "completed") {
      return { verdict: "unproven", reason: "canary_failed" };
    }
    const log = await wire.send(
      "GET",
      `/logs/tool_execution/${encodeURIComponent(ran.data.log_id)}`,
      { signal }
    );
    if (log.status !== 200)
      return { verdict: "unproven", reason: "log_missing" };
    const verdict = judgeLog(
      log.body,
      {
        logId: ran.data.log_id,
        action: canaryCall.action,
        sessionId,
        status: "success",
        telltales: telltalesOf(ran.data.data),
      },
      recordedNoContent
    );
    return { verdict, reason: `log:${verdict}` };
  } catch {
    return { verdict: "unproven", reason: "unreachable" };
  } finally {
    if (sessionId !== undefined) {
      await wire
        .send(
          "DELETE",
          `/tool_router/session/${encodeURIComponent(sessionId)}`,
          {
            signal,
          }
        )
        .catch(() => undefined);
    }
  }
}

/**
 * The proof's state, on the adapter instance the composition owns (no module state). `control` is
 * the second project's wire, absent when no control key is set.
 */
export class RetentionProof {
  readonly #wire: ComposioWire;
  readonly #control: ComposioWire | undefined;
  readonly #now: () => number;
  readonly #recorded: readonly string[];
  #checkedAt: number | undefined;
  #passedAt: number | undefined;
  #reason = "not_run";
  #tripped: string | undefined;
  #running: Promise<void> | undefined;
  #day = "";
  #callsToday = 0;

  constructor(options: {
    readonly wire: ComposioWire;
    readonly control: ComposioWire | undefined;
    readonly now: () => number;
    /** For a test of the matching rule alone; production uses `noContentOutlines`. */
    readonly recordedNoContent?: readonly string[] | undefined;
  }) {
    this.#wire = options.wire;
    this.#control = options.control;
    this.#now = options.now;
    this.#recorded = options.recordedNoContent ?? noContentOutlines;
  }

  get tripped() {
    return this.#tripped;
  }

  /** Read through a method, so a check after an await sees what the await may have changed. */
  #trippedNow(): string | undefined {
    return this.#tripped;
  }

  /** Runs the canary when it is due, then says whether the proof holds now. */
  async status(
    policy: AppCallPolicy,
    ctl: Ctl,
    account: (calls: number) => void
  ): Promise<ProofStatus> {
    if (this.#tripped !== undefined) {
      return { proven: false, reason: `tripped:${this.#tripped}` };
    }
    const now = this.#now();
    const due =
      this.#checkedAt === undefined ||
      now - this.#checkedAt >= policy.proof.canaryEveryMs ||
      this.#passedAt === undefined;
    if (due) {
      // One canary at a time: calls arriving together wait on the same one.
      this.#running ??= this.#check(ctl.signal, account).finally(() => {
        this.#running = undefined;
      });
      await this.#running;
    }
    const passedAt = this.#passedAt;
    const tripped = this.#trippedNow();
    if (tripped !== undefined) {
      return { proven: false, reason: `tripped:${tripped}` };
    }
    if (passedAt === undefined) return { proven: false, reason: this.#reason };
    if (this.#now() - passedAt >= policy.proof.staleAfterMs) {
      return { proven: false, at: passedAt, reason: "stale" };
    }
    return { proven: true, at: passedAt };
  }

  async #check(signal: AbortSignal, account: (calls: number) => void) {
    this.#checkedAt = this.#now();
    if (this.#control === undefined) {
      this.#passedAt = undefined;
      this.#reason = "no_control_project";
      return;
    }
    const main = await runCanary(this.#wire, signal, this.#recorded);
    account(1);
    if (main.verdict === "content") {
      this.#trip("canary_content");
      return;
    }
    if (main.verdict !== "no-content") {
      this.#passedAt = undefined;
      this.#reason = main.reason;
      return;
    }
    const control = await runCanary(this.#control, signal, this.#recorded);
    if (control.verdict !== "content") {
      // The check cannot tell the two apart today, so it proves nothing.
      this.#passedAt = undefined;
      this.#reason = `control:${control.reason}`;
      return;
    }
    this.#passedAt = this.#checkedAt;
    this.#reason = "passed";
  }

  #trip(reason: string) {
    this.#tripped = reason;
    this.#passedAt = undefined;
    this.#reason = `tripped:${reason}`;
  }

  /** Whether this call's log is read afterwards: every call up to the day's count, then a sample. */
  afterCheckDue(policy: AppCallPolicy) {
    const day = new Date(this.#now()).toISOString().slice(0, 10);
    if (day !== this.#day) {
      this.#day = day;
      this.#callsToday = 0;
    }
    this.#callsToday += 1;
    return (
      this.#callsToday <= policy.proof.afterCheckEveryCallUpTo ||
      this.#callsToday % Math.max(1, policy.proof.afterCheckSampleOneIn) === 0
    );
  }

  /** Reads one real call's log. Content trips the instance; anything unproven makes the canary due. */
  async afterCheck(
    expect: LogExpectation,
    signal: AbortSignal
  ): Promise<LogVerdict> {
    const verdict: LogVerdict = await this.#wire
      .send("GET", `/logs/tool_execution/${encodeURIComponent(expect.logId)}`, {
        signal,
      })
      .then((log) =>
        log.status === 200
          ? judgeLog(log.body, expect, this.#recorded)
          : "unproven"
      )
      .catch((): LogVerdict => "unproven");
    if (verdict === "content") this.#trip("after_check_content");
    else if (verdict === "unproven") {
      this.#passedAt = undefined;
      this.#reason = "after_check_unproven";
    }
    return verdict;
  }

  /** A staged file in a result is kept outside zero retention: the same trip as content. */
  tripForStagedFile() {
    this.#trip("staged_file");
  }
}
