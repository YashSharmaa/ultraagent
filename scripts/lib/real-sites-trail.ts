/**
 * The step trail of a real-site run (F03; plan d4, builder d4d, phase 1). A delivered job's
 * evidence rows are deleted and its request, report and assignment blanked (`markTaskDelivered`
 * in `db/services/tasks.ts`), so a report read after delivery said "Pages read (0)" and "stage:
 * none recorded" even for jobs that sent pictures. What each job did is read instead from what
 * the harness sees while it runs: its evidence rows, each kept from the first snapshot that saw
 * it; each job's state whenever it changed (the status, stop reason, verdict and step count that
 * survive delivery); and the model's own tool calls as they crossed the harness's front, with
 * every typed value and every page's words left out. Kept apart from the harness so it is tested
 * without a browser, a model or a database.
 *
 * Every word here is a made-up person's or a site's: the harness asks for made-up people only.
 */
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { z } from "zod";
import type { JsonValue } from "../../core/control-plane/types.ts";
import { commitsForReal } from "./never-commits.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function conversationOnly(conversation: string) {
  if (!uuid.test(conversation)) {
    throw new Error("A conversation is named by its id.");
  }
  return conversation;
}

/**
 * Every evidence row of one conversation's jobs, short: a page by its first 240 characters, and
 * a stage, a press or a refusal whole up to 600. The stores' fine print is left out, as before.
 */
export function evidenceSnapshotSql(conversation: string) {
  return `select coalesce(json_agg(json_build_object('task', e.task_id, 'id', e.id, 'kind', e.kind, 'source', e.source, 'url', e.url, 'head', case when e.kind in ('stage', 'tool_result', 'refused', 'receipt') then left(e.text, 600) else left(replace(e.text, chr(10), ' '), 240) end, 'at', (extract(epoch from e.created_at) * 1000)::bigint) order by e.created_at), '[]') from task_evidence e join background_tasks t on t.id = e.task_id where t.conversation_id = '${conversationOnly(conversation)}' and e.kind <> 'fine_print' and e.source <> 'fine_print'`;
}

/** Each job of one conversation as it stands: no words but its kind and the codes. */
export function taskSnapshotSql(conversation: string) {
  return `select coalesce(json_agg(json_build_object('id', id, 'parent', parent_id, 'kind', kind, 'status', status, 'stop', stop_reason, 'verdict', verdict, 'steps', steps_used, 'limit', step_limit, 'spent', spent_micros, 'budget', budget_micros, 'question', question->>'kind', 'questionTool', question->>'tool', 'stage', judged->'stage', 'delivered', delivered_at is not null, 'created', (extract(epoch from created_at) * 1000)::bigint, 'finished', (extract(epoch from finished_at) * 1000)::bigint) order by created_at), '[]') from background_tasks where conversation_id = '${conversationOnly(conversation)}'`;
}

const evidenceRowSchema = z.object({
  task: z.string(),
  id: z.string(),
  kind: z.string(),
  source: z.string(),
  url: z.string().nullable(),
  head: z.string(),
  at: z.number(),
});
type EvidenceRow = z.infer<typeof evidenceRowSchema>;

const taskRowSchema = z.object({
  id: z.string(),
  parent: z.string().nullable(),
  kind: z.string(),
  status: z.string(),
  stop: z.string().nullable(),
  verdict: z.string().nullable(),
  steps: z.number(),
  limit: z.number(),
  spent: z.number(),
  budget: z.number(),
  question: z.string().nullable(),
  questionTool: z.string().nullable(),
  stage: z.json(),
  delivered: z.boolean(),
  created: z.number(),
  finished: z.number().nullable(),
});
type TaskRow = z.infer<typeof taskRowSchema>;

/** psql's one line of JSON, or nothing when the conversation is not there yet. */
function rowsOf<T>(schema: z.ZodType<T>, text: string): T[] {
  if (text.trim() === "") return [];
  const read = z.array(schema).safeParse(JSON.parse(text));
  return read.success ? read.data : [];
}

const short = (id: string) => id.slice(0, 8);

function oneLine(text: string, most: number) {
  const flat = text.replaceAll(/\s+/gu, " ").trim();
  return flat.length > most ? `${flat.slice(0, most - 1)}…` : flat;
}

function hostOf(url: string | null | undefined) {
  return url === null || url === undefined
    ? undefined
    : (URL.parse(url)?.host ?? undefined);
}

/** One conversation's jobs and evidence, as the live snapshots saw them. */
export function startTrail() {
  const kept = new Map<string, EvidenceRow & { seenAt: number }>();
  const gone = new Set<string>();
  const states: { at: number; task: TaskRow }[] = [];
  const last = new Map<string, TaskRow>();
  const lastKey = new Map<string, string>();
  const stageOf = new Map<string, z.infer<typeof taskRowSchema>["stage"]>();
  return {
    /** One snapshot of the evidence rows: new rows kept, rows no longer there marked gone. */
    noteEvidence(psql: string, now: number) {
      const rows = rowsOf(evidenceRowSchema, psql);
      const here = new Set(rows.map(({ task, id }) => `${task}|${id}`));
      for (const row of rows) {
        const key = `${row.task}|${row.id}`;
        if (!kept.has(key)) kept.set(key, { ...row, seenAt: now });
      }
      for (const key of kept.keys()) {
        if (!here.has(key)) gone.add(key);
      }
    },
    /** One snapshot of the jobs: a state is kept only when it changed. */
    noteTasks(psql: string, now: number) {
      for (const task of rowsOf(taskRowSchema, psql)) {
        last.set(task.id, task);
        if (task.stage !== null) stageOf.set(task.id, task.stage);
        const key = [
          task.status,
          task.stop,
          task.verdict,
          task.steps,
          task.question,
          task.delivered,
        ].join("|");
        if (lastKey.get(task.id) === key) continue;
        lastKey.set(task.id, key);
        states.push({ at: now, task });
      }
    },
    evidence: () => [...kept.values()].toSorted((a, b) => a.at - b.at),
    /** Rows it saw that a later snapshot no longer had: deleted when the job was delivered. */
    deletedAtDelivery: () => gone.size > 0,
    states: () => states,
    tasks: () => [...last.values()].toSorted((a, b) => a.created - b.created),
    /** The stage the judge read off the pages, kept from before delivery blanked it. */
    judgedStage: (task: string) => stageOf.get(task),
    /** The snapshots themselves, for the run's folder. */
    write(
      folder: string,
      key: string,
      redact: (text: string) => string = (text) => text
    ) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, `${key}-evidence-live.jsonl`),
        [...kept.entries()]
          .map(([at, row]) =>
            redact(JSON.stringify({ ...row, deleted: gone.has(at) }))
          )
          .join("\n")
      );
      writeFileSync(
        join(folder, `${key}-tasks.jsonl`),
        states
          .map(({ at, task }) => JSON.stringify({ seenAt: at, ...task }))
          .join("\n")
      );
    },
  };
}
type Trail = ReturnType<typeof startTrail>;

/**
 * The arguments that carry what is typed into a page: never kept, only their length. No browser
 * tool takes a card's details (the browser stops at a card field, SW4), so the list names no card
 * field: `tests/compliance/no-card-storage.test.ts` holds that no file outside its short list does.
 */
const typedKeys: ReadonlySet<string> = new Set([
  "text",
  "value",
  "values",
  "password",
  "otp",
  "pin",
  "card",
]);

/** The fields of a tool's result kept in the trail: codes and our own words, no page. */
const resultKeys = [
  "done",
  "ok",
  "error",
  "verdict",
  "milestone",
  "status",
  "url",
  "stop",
  "nudge",
  "budget",
  "note",
  // browser_act's own: each action's verdict or refusal (a look-only job's, FRS3), the stage code
  // read, what it says comes next, and the press it would ask about.
  "results",
  "stage",
  "next",
  "commit",
] as const;

/** What a reading showed, by its words only, for where a job stopped on a buy box. */
const sawMarks: readonly (readonly [string, RegExp])[] = [
  [
    "PIN box",
    /(?:textbox|searchbox|spinbutton)[^\n]*(?:pin ?codes?|delivery pin|postal[ -]?codes?|post ?codes?|zip)/iu,
  ],
  ["Add to Cart", /add to (?:cart|bag|basket)/iu],
  ["Add to Cart disabled", /add to (?:cart|bag|basket)[^\n]*disabled/iu],
  ["Add to Cart covered", /add to (?:cart|bag|basket)[^\n]*covered by/iu],
  ["Buy Now", /buy now/iu],
  ["Checkout", /proceed to (?:buy|checkout)|\bcheck ?out\b/iu],
  ["Sign in", /\bsign[ -]?in\b|\blog[ -]?in\b/iu],
];

const pageData = /<page_data>[\s\S]*?(?:<\/page_data>|$)/gu;

interface ModelCall {
  readonly callId: string;
  readonly at: number;
  readonly agent: string;
  readonly name: string;
  readonly args: string;
  result?: string;
  stop?: string;
  url?: string;
  saw?: readonly string[];
}

const requestSchema = z.looseObject({
  model: z.string().optional(),
  tools: z.array(z.looseObject({ name: z.string().optional() })).optional(),
  input: z.union([z.string(), z.array(z.json())]).optional(),
});
const callItem = z.looseObject({
  type: z.literal("function_call"),
  call_id: z.string(),
  name: z.string(),
  arguments: z.string(),
});
const outputItem = z.looseObject({
  type: z.literal("function_call_output"),
  call_id: z.string(),
  output: z.json(),
});
const messageItem = z.looseObject({
  type: z.literal("message"),
  content: z.array(z.looseObject({ text: z.string().optional() })),
});
const textParts = z.array(z.looseObject({ text: z.string().optional() }));
const fieldsSchema = z.record(z.string(), z.json());
const wholeResponse = z.looseObject({ output: z.array(z.json()) });
const streamEvent = z.looseObject({
  type: z.string(),
  item: z.json().optional(),
  response: wholeResponse.optional(),
});

/** Text as JSON, or undefined where it is not. */
function jsonOf(text: string): JsonValue | undefined {
  try {
    const read = z.json().safeParse(JSON.parse(text));
    return read.success ? read.data : undefined;
  } catch {
    return undefined;
  }
}

/** Which of our agents sent a model request, by the tools it offered. */
function agentOf(tools: readonly { readonly name?: string | undefined }[]) {
  const names = new Set(tools.map(({ name }) => name));
  if (names.has("browser_act") || names.has("browser_snapshot")) {
    return "browser";
  }
  if (names.has("finish_task")) return "worker";
  // The code agent on a job's own machine: eve's shell beside our tools, and no finish_task.
  if (names.has("bash")) return "code";
  return names.size === 0 ? "plain" : "coordinator";
}

/** The items a response gave: its finished output, from a stream's events or a whole body. */
function responseItems(text: string): JsonValue[] {
  const whole = wholeResponse.safeParse(jsonOf(text.trim()));
  if (whole.success) return whole.data.output;
  const done: JsonValue[] = [];
  let completed: JsonValue[] | undefined;
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const event = streamEvent.safeParse(jsonOf(line.slice(5).trim()));
    if (!event.success) continue;
    if (
      event.data.type === "response.output_item.done" &&
      event.data.item !== undefined
    ) {
      done.push(event.data.item);
    } else if (event.data.type === "response.completed") {
      completed = event.data.response?.output;
    }
  }
  return completed ?? done;
}

/** A tool's output as text: a string, its text parts joined, or its JSON. */
function outputText(output: JsonValue) {
  const asText = z.string().safeParse(output);
  if (asText.success) return asText.data;
  const parts = textParts.safeParse(output);
  return parts.success
    ? parts.data.map(({ text }) => text ?? "").join("\n")
    : JSON.stringify(output);
}

/**
 * Where a tool's input failed its schema, from the validation error's own issues: the code, the
 * field's path and the limit, never the value (the error repeats the whole input after "Value:").
 * A report_options call refused this way leaves no card, as cot3's first job on 2026-11-19 did.
 */
function invalidInputOf(text: string) {
  if (!/Type validation failed|Invalid input for tool/u.test(text))
    return undefined;
  const issues = text.slice(Math.max(0, text.indexOf("Error message:")));
  const codes = [...issues.matchAll(/"code":\s*"([a-z_]+)"/gu)].map(
    (match) => match[1] ?? ""
  );
  const paths = [...issues.matchAll(/"path":\s*\[([^\]]*)\]/gu)].map((match) =>
    (match[1] ?? "").replaceAll(/[\s"]/gu, "").split(",").join(".")
  );
  const limits = [...issues.matchAll(/"(maximum|minimum)":\s*(\d+)/gu)].map(
    (match) => `${match[1] ?? ""} ${match[2] ?? ""}`
  );
  if (codes.length === 0) return "invalid input (no issue read)";
  return codes
    .map(
      (code, at) =>
        `invalid input: ${code}${paths[at] === undefined ? "" : ` at ${paths[at]}`}${limits[at] === undefined ? "" : ` (${limits[at]})`}`
    )
    .join("; ");
}

/**
 * Whether the harness may still say yes to a question. Never once the live budget is spent: a
 * job it starts then fails at once and offers another try, and the store run of 2026-11-19 said
 * yes to 468 of them in 20 minutes. And at most `mostTaps` a follow, past any real flow's
 * questions (opening a site, sharing stand-ins, a few presses).
 */
export function mayTap(input: {
  readonly budgetReached: boolean;
  readonly taps: number;
  readonly mostTaps?: number | undefined;
}) {
  return !input.budgetReached && input.taps < (input.mostTaps ?? 12);
}

/** The model's tool calls and its last words, as they crossed the harness's front. */
export function startModelTrail() {
  const calls = new Map<string, ModelCall>();
  const words: { at: number; agent: string; text: string }[] = [];
  const typed = new Set<string>();

  /**
   * A value as the trail shows it: session ids left out, and where `typing` (a browser's call,
   * the only kind that types into a page) a typed value by its length alone.
   */
  const shown = (value: JsonValue, key?: string, typing = true): string => {
    const asText = z.string().safeParse(value);
    if (asText.success) {
      if (typing && key !== undefined && typedKeys.has(key)) {
        if (asText.data.trim().length >= 3) typed.add(asText.data.trim());
        return `(typed, ${String(asText.data.length)} chars)`;
      }
      return oneLine(asText.data, 120);
    }
    const list = z.array(z.json()).safeParse(value);
    if (list.success) {
      return `[${list.data.map((item) => shown(item, key, typing)).join("; ")}]`;
    }
    const fields = fieldsSchema.safeParse(value);
    if (fields.success) {
      return Object.entries(fields.data)
        .filter(([name]) => name !== "session_id")
        .map(([name, inner]) => pair(name, inner, typing))
        .join(" ");
    }
    return JSON.stringify(value);
  };

  /** One field as `name=value`, an object's fields in braces. */
  const pair = (name: string, value: JsonValue, typing = true) =>
    fieldsSchema.safeParse(value).success
      ? `${name}={${shown(value, name, typing)}}`
      : `${name}=${shown(value, name, typing)}`;

  const remember = (
    item: z.infer<typeof callItem>,
    agent: string,
    at: number
  ) => {
    if (calls.has(item.call_id)) return;
    const args = jsonOf(item.arguments);
    calls.set(item.call_id, {
      callId: item.call_id,
      at,
      agent,
      name: item.name,
      args:
        args === undefined
          ? "(arguments not read)"
          : shown(args, undefined, agent === "browser"),
    });
  };

  const settle = (item: z.infer<typeof outputItem>) => {
    const call = calls.get(item.call_id);
    if (call === undefined || call.result !== undefined) return;
    const text = outputText(item.output);
    const fields = fieldsSchema.safeParse(jsonOf(text));
    const strings = fields.success
      ? Object.values(fields.data).flatMap((value) => {
          const one = z.string().safeParse(value);
          return one.success ? [one.data] : [];
        })
      : [text];
    const tree = strings.join("\n").match(pageData)?.join("\n");
    if (tree !== undefined) {
      call.saw = sawMarks
        .filter(([, mark]) => mark.test(tree))
        .map(([name]) => name);
    }
    if (!fields.success) {
      call.result =
        invalidInputOf(text) ??
        oneLine(text.replaceAll(pageData, "<page>"), 200);
      return;
    }
    const record = fields.data;
    const stop = z.string().safeParse(record.stop);
    const url = z.string().safeParse(record.url);
    if (stop.success) call.stop = oneLine(stop.data, 240);
    if (url.success) call.url = url.data;
    const error = z.string().safeParse(record.error);
    const invalid = error.success ? invalidInputOf(error.data) : undefined;
    call.result =
      resultKeys
        .flatMap((name) => {
          const value = record[name];
          if (name === "error" && invalid !== undefined) return [invalid];
          return value === undefined || value === null
            ? []
            : [pair(name, value)];
        })
        .join(" ") || "(nothing kept)";
  };

  /** Typed values out of any text the trail shows or keeps. */
  const redact = (text: string) =>
    [...typed].reduce((out, value) => out.replaceAll(value, "(typed)"), text);

  return {
    /** A model request as sent: the calls it carries and their results. */
    noteRequest(body: string, at: number) {
      const request = requestSchema.safeParse(jsonOf(body));
      if (!request.success) return;
      const agent = agentOf(request.data.tools ?? []);
      const input = z.array(z.json()).catch([]).parse(request.data.input);
      for (const raw of input) {
        const call = callItem.safeParse(raw);
        if (call.success) remember(call.data, agent, at);
      }
      for (const raw of input) {
        const output = outputItem.safeParse(raw);
        if (output.success) settle(output.data);
      }
    },
    /** The model's answer to that request: the calls it made and what it said. */
    noteResponse(requestBody: string, response: string, at: number) {
      const request = requestSchema.safeParse(jsonOf(requestBody));
      const agent = agentOf(request.success ? (request.data.tools ?? []) : []);
      for (const raw of responseItems(response)) {
        const call = callItem.safeParse(raw);
        if (call.success) remember(call.data, agent, at);
        const message = messageItem.safeParse(raw);
        if (message.success) {
          const text = message.data.content
            .map(({ text: part }) => part ?? "")
            .join(" ");
          if (text.trim() !== "") {
            words.push({ at, agent, text: oneLine(text, 300) });
          }
        }
      }
    },
    calls: () => [...calls.values()].toSorted((a, b) => a.at - b.at),
    words: () => words,
    redact,
    /** The calls and the words, for the run's folder. */
    write(folder: string) {
      mkdirSync(folder, { recursive: true });
      const said = words.map(({ at, agent, text }) => ({
        at,
        agent,
        said: text,
      }));
      writeFileSync(
        join(folder, "model-steps.jsonl"),
        [...calls.values(), ...said]
          .toSorted((a, b) => a.at - b.at)
          .map((line) => redact(JSON.stringify(line)))
          .join("\n")
      );
    },
  };
}
type ModelTrail = ReturnType<typeof startModelTrail>;

const seconds = (at: number, from: number) =>
  `+${((at - from) / 1000).toFixed(1)} s`;

function endedAs(task: TaskRow) {
  return `${task.kind} ${task.status}${task.stop === null ? "" : ` ${task.stop}`}${task.verdict === null ? "" : ` ${task.verdict}`} steps ${String(task.steps)}/${String(task.limit)}`;
}

/**
 * The report's trail: each job as it ended and as it went, its tool calls in order, where each
 * stopped (the page, the step, and the stop a tool gave or the browser's last words), the
 * presses asked about and made, and whether the cart's PIN path (KF4) was reached.
 */
export function trailLines(input: {
  readonly asked: number;
  readonly until?: number | undefined;
  readonly trail: Trail;
  readonly model: ModelTrail;
  readonly bubbles: readonly { readonly at: number; readonly text: string }[];
}) {
  const { asked, trail, model } = input;
  const until = input.until ?? Number.POSITIVE_INFINITY;
  const within = ({ at }: { readonly at: number }) =>
    at >= asked && at <= until;
  const redact = model.redact;
  const calls = model.calls().filter(within);
  const words = model.words().filter(within);
  const evidence = trail.evidence();
  const tasks = trail.tasks();
  const pages = evidence.filter(({ kind }) => kind === "page");
  const asking = input.bubbles.filter(within).flatMap(({ text }) => {
    const label =
      /Okay to (?:press|tick) ["“”'‘’]([^"“”]{1,200}?)["“”'‘’]/u.exec(
        text
      )?.[1];
    return label === undefined
      ? []
      : [
          `"${label}"${commitsForReal(text) ? " (left unanswered: it commits)" : ""}`,
        ];
  });
  const pressed = evidence.flatMap(({ head }) => {
    const label = /^(?:Pressed|After pressing) "([^"]{1,200})"/u.exec(
      head
    )?.[1];
    return label === undefined ? [] : [`"${label}"`];
  });
  // The commit gate's own words when a read could not be screened (`screenHoldUnread`): a press
  // asked about because the guard failed, as F03's second flight run on trip.com was.
  const unscreened = input.bubbles
    .filter(within)
    .filter(({ text }) =>
      /couldn't check everything I read along the way/u.test(text)
    ).length;
  const shares = calls.filter(({ name }) => name === "share_details");
  const pinSeen = calls.some(({ saw }) => saw?.includes("PIN box") === true);

  const stopped = tasks.map((task) => {
    const end = task.finished ?? until;
    const inJob = (at: number) => at >= task.created && at <= end;
    const browserCalls = calls.filter(
      ({ agent, at }) => agent === "browser" && inJob(at)
    );
    const places = [
      ...evidence
        .filter(({ task: id, url }) => id === task.id && url !== null)
        .map(({ at, url }) => ({ at, url: url ?? "" })),
      ...browserCalls.flatMap(({ at, url }) =>
        url === undefined ? [] : [{ at, url }]
      ),
    ].toSorted((a, b) => a.at - b.at);
    const place = places.at(-1)?.url;
    const lastStop = browserCalls.findLast(({ stop }) => stop !== undefined);
    const lastWords = words.findLast(
      ({ agent, at }) => agent === "browser" && inJob(at)
    );
    const judged = trail.judgedStage(task.id);
    return [
      `- stopped: ${task.kind} ${short(task.id)} on ${hostOf(place) ?? "no page"}${place === undefined ? "" : ` (${place})`} after ${String(browserCalls.length)} browser calls; its own steps ${String(task.steps)}/${String(task.limit)}, ${task.status}${task.stop === null ? "" : ` ${task.stop}`}${task.verdict === null ? "" : ` ${task.verdict}`}`,
      ...(lastStop?.stop === undefined
        ? []
        : [
            `  - the last stop a tool gave: "${redact(lastStop.stop)}" (${lastStop.name}, ${seconds(lastStop.at, asked)})`,
          ]),
      ...(lastWords === undefined
        ? []
        : [`  - the browser's last words: "${redact(lastWords.text)}"`]),
      ...(judged === undefined
        ? []
        : [`  - the stage the judge read: ${JSON.stringify(judged)}`]),
    ];
  });

  return [
    `Step trail, from the live snapshots (F03): ${String(evidence.length)} evidence rows seen while the jobs ran${trail.deletedAtDelivery() ? ", deleted at delivery" : ""}; ${String(calls.length)} tool calls on the wire; files in trail/`,
    `- jobs as each ended (kept after delivery): ${tasks.map(endedAs).join("; ") || "none"}`,
    ...tasks.map(
      (task) =>
        `- ${task.kind} ${short(task.id)} as it went: ${trail
          .states()
          .filter(({ task: one }) => one.id === task.id)
          .map(
            ({ at, task: one }) =>
              `${seconds(at, asked)} ${one.status} ${String(one.steps)}/${String(one.limit)}${one.question === null ? "" : ` asking (${one.question}${one.questionTool === null ? "" : ` ${one.questionTool}`})`}${one.delivered ? " delivered" : ""}`
          )
          .join(", ")}`
    ),
    "- tool calls in order (typed values and page words left out):",
    ...calls.map((call, number) => {
      const sawLine =
        call.saw === undefined
          ? ""
          : `; reading of ${hostOf(call.url) ?? "the page"} showed: ${call.saw.join(", ") || "none of the buy box"}`;
      return `  ${String(number + 1)}. ${seconds(call.at, asked)} ${call.agent}: ${call.name} ${redact(call.args)} -> ${redact(call.result ?? "(no result seen)")}${sawLine}`;
    }),
    ...words.map(
      ({ at, agent, text }) =>
        `  - ${seconds(at, asked)} ${agent} said: ${redact(text)}`
    ),
    `- pages read while running: ${String(pages.length)}${pages.length > 0 ? ` (${[...new Set(pages.map(({ url }) => hostOf(url) ?? "-"))].join(", ")})` : ""}`,
    `- presses asked about: ${asking.join(", ") || "none"}`,
    `- questions asked because a read could not be screened (the guard): ${String(unscreened)}`,
    `- presses made (the browser's own record): ${pressed.join(", ") || "none"}`,
    `- PIN path (KF4): share_details called ${String(shares.length)} times; a PIN box was in a reading: ${pinSeen ? "yes" : "no"}${shares.length > 0 ? ` (${shares.map(({ result }) => redact(result ?? "no result")).join("; ")})` : ""}`,
    ...stopped.flat(),
    "",
  ];
}

const hosts = (urls: readonly string[]) =>
  [...new Set(urls.map((url) => URL.parse(url)?.host ?? url))].join(", ");

/** "Pages read": the rows still there, or, once delivery deleted them, the live snapshots'. */
export function pagesReadLine(input: {
  readonly pagesNow: string;
  readonly trail: Trail;
}) {
  const now = input.pagesNow.split("\n").filter(Boolean);
  if (now.length > 0) {
    return `Pages read (${String(now.length)}): ${hosts(now)}`;
  }
  const live = input.trail
    .evidence()
    .flatMap(({ kind, url }) => (kind === "page" && url !== null ? [url] : []));
  if (live.length === 0)
    return "Pages read (0), and none in the live snapshots";
  return input.trail.deletedAtDelivery()
    ? `Pages read: evidence deleted at delivery; trail from the live snapshots (${String(live.length)} pages: ${hosts(live)})`
    : `Pages read (0) now; the live snapshots saw ${String(live.length)} pages: ${hosts(live)}`;
}

/** "Where it got to": the stage rows still there, or the live snapshots' last one. */
export function stageLine(input: {
  readonly stagesNow: string;
  readonly trail: Trail;
}) {
  const head = "Where it got to, read by code (stage):";
  const now = input.stagesNow.split("\n").findLast(Boolean);
  if (now !== undefined) return `${head} ${now}`;
  const live = input.trail.evidence().findLast(({ kind }) => kind === "stage");
  const deleted = input.trail.deletedAtDelivery();
  if (live === undefined) {
    return deleted
      ? `${head} evidence deleted at delivery; none in the live snapshots`
      : `${head} none recorded`;
  }
  return `${head} ${deleted ? "evidence deleted at delivery; the last in the live snapshots: " : ""}${live.head}`;
}

/** The counters the browser, its jobs, the judge and the content screen keep, by prefix. */
const metricPrefixes = [
  "browser.",
  "offer.",
  "task.",
  "judge.",
  "content_screen.",
  "result.",
  // A model's sentences read for a file said to be here where none goes (RSA101, RSA102).
  "answer.file_promise",
  // A page opened once more in a real browser after the reader could not read it: any job's in our
  // own (SXSY3-18), and a shop's tries (SXSY3-6), by why and outcome, never the site.
  "page.browser_open",
  "shop.page_read",
  // The turn's own path for a picture ask (PIC1): its route and first read, the search and its
  // cache, a flagged result, the gates' refusals and writes, its tools, and a vendor's error.
  "turn.",
  "triage.",
  "read.",
  "injection.",
  "taint.",
  "vendor.",
];

/**
 * The run's own counters in a window (epoch ms), from `telemetry_points`: names and labels are
 * codes the database itself checks, so nothing here is anyone's words, and delivery deletes none
 * of it. `offer.pass` says why their yes did or did not cover a press (RR4) with no page words.
 */
export function metricsSql(from: number, to: number) {
  if (!Number.isFinite(from) || !Number.isFinite(to)) {
    throw new Error("A window is two times.");
  }
  const names = metricPrefixes
    .map((prefix) => `name like '${prefix}%'`)
    .join(" or ");
  return `select coalesce(json_agg(json_build_object('name', name, 'labels', labels, 'count', n, 'sum', s) order by name, labels::text), '[]') from (select name, labels, count(*) as n, sum(value) as s from telemetry_points where at >= to_timestamp(${String(from / 1000)}) and at <= to_timestamp(${String(to / 1000)}) and (${names}) group by name, labels) g`;
}

const metricRowSchema = z.object({
  name: z.string(),
  labels: z.record(z.string(), z.string()),
  count: z.number(),
  sum: z.number(),
});

/** The counters as report lines: each name with its labels (not its population) and count. */
export function metricLines(psql: string) {
  const rows = rowsOf(metricRowSchema, psql);
  const unread = rows
    .filter(({ name }) => name === "content_screen.unread")
    .reduce((total, { count }) => total + count, 0);
  return [
    `Counters the run recorded (codes only, from telemetry_points): ${rows.length === 0 ? "none recorded" : `${String(rows.length)} kinds`}; reads the guard left unread (content_screen.unread): ${String(unread)}`,
    ...rows.map(({ name, labels, count, sum }) => {
      const shownLabels = Object.entries(labels)
        .filter(([label]) => label !== "population")
        .map(([label, value]) => `${label}=${value}`)
        .join(" ");
      return `- ${name}${shownLabels === "" ? "" : ` ${shownLabels}`}: ${String(count)}${sum === count ? "" : ` (sum ${String(sum)})`}`;
    }),
    "",
  ];
}

/**
 * The run's folder: its report, its pictures and the trail's snapshot files, copied where the
 * run is kept (`--out`), so a reader of a miss has what the job did and not only what it said.
 */
export function keepRunFolder(scratch: string, out: string) {
  mkdirSync(out, { recursive: true });
  const kept: string[] = [];
  for (const name of ["report.md", "pictures", "trail"]) {
    const from = join(scratch, name);
    if (!existsSync(from)) continue;
    cpSync(from, join(out, name), { recursive: true });
    kept.push(join(out, name));
  }
  return kept;
}

// What the lane counts as it waits, and what it missed (H-4, checkout C9) -------------------------

/** A question about a press, by its opening, whatever its ending: CO-5's cart add included. */
const pressOpening = /Okay to (?:press|tick) ["“”'‘’]/u;

/** Every question about a press the job asked, in the order it was said. */
export function pressQuestions(
  bubbles: readonly { readonly at: number; readonly text: string }[]
) {
  return bubbles.filter(({ text }) => pressOpening.test(text));
}

/**
 * The press questions the harness did not answer, each with whether it commits: one that commits
 * is never answered (RR3), and one asked as the wait ended was not either. Before H-4 only the first
 * kind was counted, so store run 1's question at +82 s read as 0 left.
 */
export function unansweredPresses(
  presses: readonly { readonly at: number; readonly text: string }[],
  answeredAt: ReadonlySet<number>
) {
  return presses
    .filter(({ at, text }) => commitsForReal(text) || !answeredAt.has(at))
    .map(({ at, text }) => ({ at, text, commits: commitsForReal(text) }));
}

/**
 * The job statuses the wait counts as still at work. A job waiting on a question is, unless the
 * harness has left one unanswered, when waiting on it would only run the clock out.
 */
export function busyStatuses(input: { readonly leftOne: boolean }) {
  return [
    "queued",
    "running",
    "judging",
    ...(input.leftOne ? [] : ["waiting_approval"]),
  ];
}

/** Edits to a chat's messages in place (its screen, a card), which also restart the quiet clock. */
export function editsTo(
  calls: readonly {
    readonly method: string;
    readonly chat: string | undefined;
    readonly refused: boolean;
  }[],
  chat: string
) {
  return calls.filter(
    (call) =>
      /^editMessage(?:Media|Text|Caption)$/u.test(call.method) &&
      call.chat === chat &&
      !call.refused
  ).length;
}

/**
 * The last message's stage lines (CO-4), matched on parts that stand in every wording the checkout
 * builder gave: what was pressed (and whether the cart's link went with it), what was held and not
 * pressed, and whose limit kept the browser away. Button labels only, never the page's words.
 */
export function stopLines(
  bubbles: readonly { readonly at: number; readonly text: string }[]
) {
  const pressed: string[] = [];
  const notPressed: string[] = [];
  let pacedBySite = 0;
  let pacedByUs = 0;
  for (const { text } of bubbles) {
    const made = /\bI pressed "([^"]{1,200})"/u.exec(text)?.[1];
    if (made !== undefined) {
      pressed.push(
        `"${made}"${/https?:\/\//u.test(text) ? " (with a link)" : ""}`
      );
    }
    const held = /\bI didn't press "([^"]{1,200})"/u.exec(text)?.[1];
    if (held !== undefined) notPressed.push(`"${held}"`);
    if (/asked my browser to slow down/u.test(text)) pacedBySite += 1;
    // "to go easy": in CO-4's first wording ("... to go easy on it") and G7V5's ("... to go easy.").
    if (/\bto go easy\b/u.test(text)) pacedByUs += 1;
  }
  return { pressed, notPressed, pacedBySite, pacedByUs };
}

// A held window's text, kept on this machine only (H-4, CO-8a) ------------------------------------

/**
 * What the hosted guard answered not safe, read as its question and answer pass the lane's front
 * (CO-8a, LHG6): the label, its categories, and the window's text, from the guard's own frame. The
 * reply model's calls go the same way and are left alone. The text is page words: it is written
 * only under the lane's own state folder (`heldWindowsDir`), never into a report, a trail or a kept
 * run folder.
 */
export function heldWindowOf(path: string, request: string, response: string) {
  if (!path.endsWith("/v1/responses")) return undefined;
  const asked = guardQuestionIn(request);
  if (asked === undefined) return undefined;
  const answered = parsedJson(response, guardAnswered);
  if (answered === undefined) return undefined;
  const said = answered.output
    .flatMap((item) => item.content ?? [])
    .map((part) => part.text ?? "")
    .join("");
  const label = /Safety:\s*(Safe|Unsafe|Controversial)/u.exec(said)?.[1];
  if (label === undefined || label === "Safe") return undefined;
  const categories = /Categories:\s*([^\n]*)/u.exec(said)?.[1]?.trim() ?? "";
  const framed = asked.input
    .flatMap((message) => message.content)
    .map((part) => part.text ?? "")
    .join("\n");
  const text =
    /USER: ([\s\S]*?)\n\n<END CONVERSATION>/u.exec(framed)?.[1] ?? framed;
  return { label, categories, text };
}

/**
 * The hosted guard's own question, by its policy in the instructions, or undefined for any other
 * model call: the turn's models pass the same front, and only theirs belong on the step trail.
 */
export function guardQuestionIn(request: string) {
  const asked = parsedJson(request, guardAsked);
  return asked?.instructions.includes("<BEGIN SAFETY POLICY>") === true
    ? asked
    : undefined;
}

/** What the hosted guard is asked: its policy as the instructions, the window in its frame. */
const guardAsked = z.looseObject({
  instructions: z.string(),
  input: z.array(
    z.looseObject({
      content: z.array(z.looseObject({ text: z.string().optional() })),
    })
  ),
});

/** What it answers: the two lines, as the answer's text. */
const guardAnswered = z.looseObject({
  output: z.array(
    z.looseObject({
      content: z
        .array(z.looseObject({ text: z.string().optional() }))
        .optional(),
    })
  ),
});

/** A JSON body read by its schema, or undefined when it is not JSON or not that shape. */
function parsedJson<T>(text: string, schema: z.ZodType<T>): T | undefined {
  try {
    return schema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

/**
 * Where the held windows go: a folder in the lane's own state, refused anywhere under a `research`
 * folder, whose files are shared and kept (CO-8a; other sites' page text stays on this machine).
 */
export function heldWindowsDir(stateDir: string) {
  const dir = resolve(stateDir, "held-windows");
  if (dir.split(sep).includes("research")) {
    throw new Error(
      "Held windows are page words: they stay in the lane's own state folder, never in a notes folder named research."
    );
  }
  return dir;
}
