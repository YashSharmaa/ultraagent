/**
 * What only calls off a turn's path carry, so a fake or a proxy can tell them from a turn's own:
 * the look back after a turn (`core/memory/open-loops.ts`) and its quick question first, a
 * background worker's own model, the quick questions that sort a worker's
 * reading and check its claims, and the call that writes a finished job's result
 * (`core/orchestration/fan-in.ts`, whose input alone holds `<findings>`). A script that counts
 * what a turn asked of a model leaves these out, and a scripted model never spends a scripted
 * step on one, because they land whenever a turn has ended, often in the next scenario: in wave
 * 5's integration a job's result took the empty reply `e2e-sim` meant for the next turn.
 */
import type { ServerResponse } from "node:http";
import { z } from "zod";
import { promptSeeds } from "../../config/prompts/seeds.ts";
import { seedSnapshot } from "../../core/control-plane/registry/snapshot.ts";
import { sensitiveKinds } from "../../core/proactive/sensitive.ts";
import {
  responseJson,
  textStreamEvents,
} from "../../tests/helpers/fake-openai.ts";

/**
 * The note-taker's own opening words (`system/occasion-noter`), up to its first comma, read from
 * the registry's seed as a server with no rows serves it (registry design, D4): what tells its
 * call from a turn's own. Taken from the seed, never written out here, so a new version of its
 * words cannot leave every lane's moment unanswered again (SXS2-6 changed them, and e2e-eq's
 * moments all timed out while e2e-memory's went on to a real model).
 */
export const noteTakerMarker = openingOf("system/occasion-noter");

function openingOf(id: string) {
  const words = seedSnapshot(promptSeeds).view().text(id).text;
  const opening = words.split(",")[0]?.trim() ?? "";
  // A few words would match a turn's own text as well, and then a turn's call is answered here.
  if (opening.split(/\s+/u).length < 6) {
    throw new Error(`${id} opens with too few words to tell its calls by.`);
  }
  return opening;
}

const modelSchema = z.looseObject({
  model: z.string().catch("fake"),
  stream: z.boolean().optional(),
});

/**
 * A model's text on the OpenAI wire, as the call asked for it: a stream where it streams, and one
 * JSON body where it does not, as `llm.complete` asks (the note-taker's call). Answering a call that
 * does not stream with a stream fails it as `llm.unavailable`, so nothing is kept (decision EQ74).
 */
function answerText(body: string, response: ServerResponse, text: string) {
  const call = modelSchema.safeParse(JSON.parse(body)).data;
  const model = call?.model ?? "fake";
  if (call?.stream !== true) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(responseJson(model, text)));
    return;
  }
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of textStreamEvents(model, text)) response.write(event);
  response.end();
}

export const backgroundMarkers = [
  "still carrying for one person",
  '"open-work-v1"',
  // The look back's question where moments are on, its note-taker, and the two reads of a moment
  // before it is kept (`core/memory/moments.ts`, `agent/lib/memory/occasions.ts`).
  '"look-back-moments-v1"',
  noteTakerMarker,
  '"moment-keep-v1"',
  '"moment-age-v1"',
  "You are one background worker for",
  '"relevance-v1"',
  '"judge-v1"',
  "<findings>",
] as const;

/**
 * The look back and its questions, which every scripted fake answers with nothing found. A proxy
 * that waits on the look back reads its calls by these (`lookBackSettled`): the look back's last
 * step asks whether they said a moment as their own (`mayBeKeptUnasked`), a question a turn's own
 * save asks too, so nothing on its wire tells whose it is (decision GHY1).
 */
export const lookBackMarkers = [
  "still carrying for one person",
  '"open-work-v1"',
  '"look-back-moments-v1"',
  noteTakerMarker,
  '"moment-keep-v1"',
  '"moment-age-v1"',
] as const;

function isLookBack(body: string) {
  return lookBackMarkers.some((marker) => body.includes(marker));
}

/**
 * A line's own health reading before it is kept (`healthNoteQuestions`, MEM-HEALTH-TYPED, TQ3),
 * asked where the message's reading was not in. A scripted vendor that never answers it reads as
 * one that timed out, and a timeout asks the health question about every line kept (B3X3).
 */
const healthNoteMarker = '"health-note-v1"';

/** What the note-taker writes for nothing coming up, in its version 2 shape (SXS2-6). */
const noNotes = JSON.stringify({ occasions: [] });

/**
 * Answers the look back or its question with nothing found, and a line's own health reading with
 * not health, as a vendor reads a made-up line (a line the word list reads as health still asks),
 * on the OpenAI wire, and says whether it did. It is not counted as a model a turn asked, and takes
 * no step from a script.
 */
export function answerLookBack(
  path: string,
  body: string,
  response: ServerResponse
): boolean {
  if (path.endsWith("/decisions") && body.includes(healthNoteMarker)) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        answers: [
          { type: "predicate", name: "health_fact", probability: 0.02 },
        ],
        usage: { input_tokens: 0, output_tokens: 0 },
      })
    );
    return true;
  }
  if (!isLookBack(body)) return false;
  if (path.endsWith("/decisions")) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        answers: [
          { type: "predicate", name: "changes_open_work", probability: 0.01 },
          {
            type: "choice",
            name: "how_they_like_it",
            choice: "nothing",
            confidence: 1,
          },
        ],
        usage: { input_tokens: 0, output_tokens: 0 },
      })
    );
    return true;
  }
  // The note-taker's nothing found is its own list's empty shape (SXS2-6), so its reader is read.
  answerText(body, response, body.includes(noteTakerMarker) ? noNotes : "{}");
  return true;
}

/**
 * A message that mentions something coming up, read the same way every time, so a real-stack run
 * can check what is kept without a model deciding whether to keep it (`e2e-memory --only moment`).
 */
export interface ScriptedMoment {
  /** Words their newest message holds, which pick this reading. */
  readonly when: string;
  readonly kind: string;
  /** They asked to be checked on after it. */
  readonly asked?: boolean | undefined;
  /** What the note-taker writes down. */
  readonly note: {
    readonly words: string;
    readonly day: string;
    readonly time?: string | undefined;
    readonly checkIn?: boolean | undefined;
  };
  /** The sensitive kinds its words read as. */
  readonly sensitive?: readonly string[] | undefined;
}

/**
 * What the note-taker writes for a scripted moment, in its version 2 shape: a list of the
 * occasions their newest message names (SXS2-6), so a lane reads it as the product's reader does
 * and not only through its one-object fallback.
 */
export function scriptedNote(moment: Pick<ScriptedMoment, "note">) {
  return JSON.stringify({
    occasions: [
      {
        words: moment.note.words,
        day: moment.note.day,
        time: moment.note.time ?? "",
        check_in: moment.note.checkIn === true,
      },
    ],
  });
}

/** Their newest line in a request, as the look back and its note-taker are given the conversation. */
function newestTheySaid(body: string) {
  const said = [...body.matchAll(/They said: ((?:[^"\\]|\\.)*?)(?=\\n|")/gu)];
  return said.at(-1)?.[1] ?? "";
}

function decisions(
  response: ServerResponse,
  answers: readonly Readonly<Record<string, string | number>>[]
) {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({ answers, usage: { input_tokens: 0, output_tokens: 0 } })
  );
}

/**
 * Answers the look back's question, the note-taker and the two reads before a moment is kept, for a
 * message the script names, on the OpenAI wire, and says whether it did. Anything else goes on to
 * the real model as before.
 */
export function answerScriptedMoment(
  path: string,
  body: string,
  response: ServerResponse,
  script: readonly ScriptedMoment[]
): boolean {
  const newest = newestTheySaid(body);
  const picked = script.find(({ when }) => newest.includes(when));
  if (body.includes('"look-back-moments-v1"') && path.endsWith("/decisions")) {
    if (!picked) return false;
    decisions(response, [
      { type: "predicate", name: "changes_open_work", probability: 0.01 },
      {
        type: "choice",
        name: "how_they_like_it",
        choice: "nothing",
        confidence: 1,
      },
      {
        type: "predicate",
        name: "mentions_upcoming_occasion",
        probability: 0.95,
      },
      {
        type: "choice",
        name: "occasion_kind",
        choice: picked.kind,
        confidence: 0.9,
      },
      {
        type: "predicate",
        name: "asks_check_in",
        probability: picked.asked === true ? 0.95 : 0.02,
      },
      { type: "choice", name: "own_age", choice: "nothing", confidence: 0.98 },
    ]);
    return true;
  }
  if (body.includes(noteTakerMarker)) {
    if (!picked) return false;
    answerText(body, response, scriptedNote(picked));
    return true;
  }
  if (body.includes('"moment-keep-v1"') && path.endsWith("/decisions")) {
    const lower = body.toLowerCase();
    const kept = script.find(({ note }) =>
      lower.includes(note.words.toLowerCase())
    );
    if (!kept) return false;
    decisions(response, [
      ...sensitiveKinds.map((name) => ({
        type: "predicate",
        name,
        probability: kept.sensitive?.includes(name) === true ? 0.9 : 0.02,
      })),
      {
        type: "choice",
        name: "occasion_kind",
        choice: kept.kind,
        confidence: 0.9,
      },
    ]);
    return true;
  }
  if (body.includes('"moment-age-v1"') && path.endsWith("/decisions")) {
    if (!picked) return false;
    decisions(response, [
      { type: "choice", name: "own_age", choice: "nothing", confidence: 0.98 },
    ]);
    return true;
  }
  return false;
}
