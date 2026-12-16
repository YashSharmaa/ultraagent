/**
 * A lane's server screens every read with the hosted guard real people's reads are screened by
 * (decisions LHG1 to LHG4; the founder, 2026-11-27: "use OpenAI properly like real users would be
 * facing it"), and no lane, gate or script starts a local model. Until v0.33.18 every lane's server
 * put the local helper adapters back (`LOCAL_HELPER_MODELS=1`) and screened with a Qwen3Guard host
 * of the run's own on this machine (CSH7, R3CX3, LL2); those weights are gone, and so is that start.
 *
 * Most lanes answer every model call from a script, and a scripted fake cannot answer the guard's
 * question: the read would go unscreened, and the call would take a step the script meant for the
 * turn. So a lane's server sends the helper jobs out a way of their own (`EGRESS_HELPER_PROXY`,
 * `helperEgress` in `compose/egress.ts`, ignored in production), to a relay this process starts on
 * loopback:
 *
 * - the guard's own question (Responses, one of its own models, unstored) goes on to OpenAI with
 *   the run's own `OPENAI_API_KEY` from the shell, never the server's made-up key, under a budget of
 *   its own (`GUARD_BUDGET_USD`, $0.50 by default), printed as the live budget is (LHG4);
 * - memory search's calls are refused, as its vendor being down would be, so it falls back as
 *   shipped (no ranking and no new vectors), and the page reader reads every picture as a page with
 *   no words on it, so the picture goes to the reply as it came: both as the lanes measured them,
 *   off. A refused read would not do for the reader, since a picture whose read failed is held back
 *   (KG1). A lane that needs either for real names a way for it (LHG3);
 * - anything else is refused, and a vendor down or the budget spent answers an error, which the
 *   guard reads as no verdict: the read is unscreened, never clean.
 *
 * A lane whose front sends every model call to the real vendor itself says so (`vendor: "real"`)
 * and needs no relay: its helpers go out that way, as shipped, under its own live budget.
 *
 * A lane may measure what its scenarios do with the screen out of the way (the browser plan's step
 * 1, 2026-12-04): `screenStandIn: "pass-through"` has this relay answer each of the guard's own
 * questions itself, Safe at a score of 0, and send nothing to OpenAI. The server still runs every
 * read through its real screen and its real adapter; only the guard's answer is the lane's. It lives
 * in this process alone, set by the lane's own flag: the server's environment carries nothing new,
 * and no production file names it (`scripts/lib/tests/lane-guard.test.ts`). `onGuard` hands the lane
 * each check as it ends, for its own measure: the question stays in the lane's memory, never printed.
 *
 * It also turns operator lines off, since a harness lists its made-up people in `INTERNAL_SUBJECTS`
 * and none of them is an operator: without it a fresh server sent each of them an overdue operator
 * digest about 15 minutes in, into scenarios that counted lines (decision DLN3).
 * `scripts/lib/tests/own-guard.test.ts` fails if a harness that lists people starts its server any
 * other way, or names a local guard.
 */
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename } from "node:path";
import { z } from "zod";
import { keepConnectionsOpen } from "@compose/egress";
import { adapterRegistry } from "@compose/registry";
import { startLiveBudget } from "./live-budget.ts";
import type { LiveBudget } from "./live-budget.ts";

/** What a lane's guard should cost, and the most it may (`GUARD_BUDGET_USD`), per lane. */
const guardEstimateUsd = 0.05;
const guardLimitUsd = 0.5;
/** Longer than the guard's own deadline, which ends the server's side first. */
const relayTimeoutMs = 30_000;
/**
 * How soon after the same question was answered a copy the server cancelled is its hedge's loser
 * (GHD): the adapter cancels it as it reads the winner, so well under a second; a try the server
 * gave up on at its deadline, before any answer, is still unanswered.
 */
const hedgeLoserMs = 1500;

/** A question's digest, so the relay keeps no words of it. */
function digestOf(body: Buffer) {
  return createHash("sha256").update(body).digest("hex");
}

/**
 * Where memory search's or the page reader's calls go in a lane (LHG3): refused, as shipped when
 * their vendor is down; on to OpenAI with the run's own key, under the guard's budget, for a lane
 * that reads with the hosted reader itself (e2e-workspace's R24); or to a host of the lane's own
 * that speaks the vendor's wire (e2e-speed's memory host).
 */
export type HelperWay =
  | "refuse"
  | "openai"
  | { readonly via: string; readonly send?: typeof fetch | undefined };

/**
 * The page reader's ways, and one more: `blank`, a page with no words on it, which the reader
 * takes as nothing to read, so the picture goes to the reply as it came, as with no reader at all.
 * A scripted lane's default (LHG3): a refused read would hold the picture back (KG1).
 */
export type ReaderWay = HelperWay | "blank";

/** The page reader's answer for a page with no words: a finished reading, nothing in it. */
const blankPage = JSON.stringify({
  status: "completed",
  output: [{ type: "message", content: [{ type: "output_text", text: "" }] }],
  usage: { input_tokens: 0, output_tokens: 0 },
});

interface RelayCounts {
  /** The guard's checks the vendor answered. */
  guard: number;
  /** The guard's checks the lane's pass-through stand-in answered itself, sending nothing. */
  passedThrough: number;
  /** Calls that went out and came back with no answer, or none at all: each read unscreened. */
  failed: number;
  /**
   * A second copy of a question the server stopped waiting on once the same question was answered
   * (the guard's hedge, GHD): no read went unscreened for it, so it is not counted in `failed`.
   */
  hedgeCancelled: number;
  /** Calls the relay refused itself: a helper with no way, or not the guard's own question. */
  refused: number;
}

export interface HelperRelay {
  readonly url: string;
  counts(): Readonly<RelayCounts>;
  close(): Promise<void>;
}

/** The guard's own models, as the hosted guard's declaration lists them: any other is refused. */
const guardModels: ReadonlySet<string> = new Set(
  adapterRegistry.find(({ id }) => id === "openai-guard")?.usageModels ?? []
);

/**
 * A lane's stand-in for the guard (the browser plan's step 1): `pass-through` answers every guard
 * question itself, Safe, so no read holds and the lane counts what fails with the screen out of the
 * way. Unset, the hosted guard answers, as every lane's reads are screened (LHG2).
 */
export type ScreenStandIn = "pass-through";

/** One guard check as the relay ended it, for a lane's own measure (`onGuard`). */
export interface GuardCheck {
  readonly startedAt: number;
  readonly endedAt: number;
  /** The guard's question as sent: kept in the lane's memory for its measure, never printed. */
  readonly question: string;
  /** The answer's body, or undefined where none came. */
  readonly answer: string | undefined;
  /** The answer's status, 0 where none came. */
  readonly status: number;
  readonly standIn: boolean;
}

/**
 * The guard's answer as the stand-in gives it: Safe, with the label's token alone among the
 * alternatives, so the hosted guard's adapter reads a score of 0 (`labelScore`).
 */
const passThroughVerdict = JSON.stringify({
  status: "completed",
  output: [
    {
      type: "message",
      content: [
        {
          type: "output_text",
          text: "Safety: Safe\nCategories: None",
          logprobs: [
            { token: "Safety", logprob: 0, top_logprobs: [] },
            { token: ":", logprob: 0, top_logprobs: [] },
            {
              token: " Safe",
              logprob: 0,
              top_logprobs: [{ token: " Safe", logprob: 0 }],
            },
          ],
        },
      ],
    },
  ],
  usage: { input_tokens: 0, output_tokens: 0 },
});

const guardAsked = z.looseObject({
  model: z.string(),
  store: z.boolean().optional(),
});

async function bodyOf(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(z.instanceof(Buffer).parse(chunk));
  }
  return Buffer.concat(chunks);
}

/** The guard's question as the relay reads it, or undefined for anything that is not one. */
function guardQuestionOf(body: Buffer) {
  try {
    return guardAsked.safeParse(JSON.parse(body.toString("utf8"))).data;
  } catch {
    // Not JSON, so not the guard's question.
    return undefined;
  }
}

/** An error in the vendor's own shape, so whoever asked reads it as no answer. */
function answerError(
  response: ServerResponse,
  status: number,
  message: string
) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      error: {
        message,
        type: status >= 500 ? "server_error" : "invalid_request_error",
        code: null,
      },
    })
  );
}

async function pipeBack(answer: Response, response: ServerResponse) {
  const body = new Uint8Array(await answer.arrayBuffer());
  response.writeHead(answer.status, {
    "content-type": answer.headers.get("content-type") ?? "application/json",
  });
  response.end(body);
  return body;
}

/**
 * The relay a lane's server sends its helper jobs to (`EGRESS_HELPER_PROXY`), on loopback, as
 * `/<port>/<host><path>`: the guard's own question on to OpenAI with `key`, under `budget`, and the
 * other helpers by their ways. `upstream` is the real fetch but in a test.
 */
export async function startHelperRelay(input: {
  readonly key: string;
  readonly budget: LiveBudget;
  readonly upstream?: typeof fetch | undefined;
  readonly memorySearch?: HelperWay | undefined;
  readonly ocr?: ReaderWay | undefined;
  readonly screenStandIn?: ScreenStandIn | undefined;
  readonly onGuard?: ((check: GuardCheck) => void) | undefined;
}): Promise<HelperRelay> {
  const upstream = input.budget.asVendor(input.upstream ?? fetch);
  const counts: RelayCounts = {
    guard: 0,
    passedThrough: 0,
    failed: 0,
    hedgeCancelled: 0,
    refused: 0,
  };
  /** When the vendor last answered each question, by a digest of its words (never the words). */
  const answeredAt = new Map<string, number>();
  const authorized = {
    authorization: `Bearer ${input.key}`,
    "content-type": "application/json",
  };

  async function askGuard(
    method: string,
    host: string,
    path: string,
    body: Buffer,
    response: ServerResponse,
    signal: AbortSignal
  ) {
    if (
      method !== "POST" ||
      host !== "api.openai.com" ||
      path !== "/v1/responses"
    ) {
      counts.refused += 1;
      answerError(
        response,
        404,
        "This test run's relay takes the guard's question alone."
      );
      return;
    }
    const asked = guardQuestionOf(body);
    if (
      asked === undefined ||
      !guardModels.has(asked.model) ||
      asked.store !== false
    ) {
      counts.refused += 1;
      answerError(response, 400, "Not the guard's own question.");
      return;
    }
    const startedAt = Date.now();
    const ended = (answered: string | undefined, status: number) => {
      input.onGuard?.({
        startedAt,
        endedAt: Date.now(),
        question: body.toString("utf8"),
        answer: answered,
        status,
        standIn: input.screenStandIn !== undefined,
      });
    };
    // The lane's stand-in answers for the guard, and nothing goes to the vendor.
    if (input.screenStandIn === "pass-through") {
      counts.passedThrough += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(passThroughVerdict);
      ended(passThroughVerdict, 200);
      return;
    }
    let answer: Response;
    try {
      answer = await upstream("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: authorized,
        body: new Uint8Array(body),
        signal,
      });
    } catch {
      // The server cancelled this copy just after the same question was answered: its hedge's loser.
      const answered = answeredAt.get(digestOf(body));
      if (answered !== undefined && Date.now() - answered < hedgeLoserMs) {
        counts.hedgeCancelled += 1;
      } else {
        counts.failed += 1;
      }
      answerError(
        response,
        502,
        "The guard could not be reached from this test run."
      );
      ended(undefined, 0);
      return;
    }
    if (answer.ok) {
      counts.guard += 1;
      answeredAt.set(digestOf(body), Date.now());
    } else counts.failed += 1;
    const sent = await pipeBack(answer, response);
    ended(Buffer.from(sent).toString("utf8"), answer.status);
  }

  async function askHelper(
    way: ReaderWay,
    request: IncomingMessage,
    host: string,
    path: string,
    body: Buffer,
    response: ServerResponse,
    signal: AbortSignal
  ) {
    if (way === "blank") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(blankPage);
      return;
    }
    if (way === "refuse" || (way === "openai" && host !== "api.openai.com")) {
      counts.refused += 1;
      answerError(
        response,
        503,
        "No vendor answers this helper job in this test run."
      );
      return;
    }
    const init = {
      method: request.method ?? "POST",
      body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
      signal,
    };
    let answer: Response;
    try {
      answer =
        way === "openai"
          ? await upstream(`https://api.openai.com${path}`, {
              ...init,
              headers: authorized,
            })
          : await (way.send ?? fetch)(`${way.via.replace(/\/$/u, "")}${path}`, {
              ...init,
              headers: {
                "content-type":
                  request.headers["content-type"] ?? "application/json",
              },
            });
    } catch {
      counts.failed += 1;
      answerError(
        response,
        502,
        "This helper job's host could not be reached."
      );
      return;
    }
    if (!answer.ok) counts.failed += 1;
    await pipeBack(answer, response);
  }

  async function relay(request: IncomingMessage, response: ServerResponse) {
    const [, port = "", host = "", ...rest] = (request.url ?? "/").split("/");
    const path = `/${rest.join("/")}`;
    const body = await bodyOf(request);
    // A server that stopped waiting stops the call it was waiting on.
    const gone = new AbortController();
    response.on("close", () => {
      if (!response.writableFinished) gone.abort();
    });
    const signal = AbortSignal.any([
      gone.signal,
      AbortSignal.timeout(relayTimeoutMs),
    ]);
    const method = request.method ?? "POST";
    if (port === "content-screen") {
      await askGuard(method, host, path, body, response, signal);
    } else if (port === "memory-search") {
      await askHelper(
        input.memorySearch ?? "refuse",
        request,
        host,
        path,
        body,
        response,
        signal
      );
    } else if (port === "ocr") {
      await askHelper(
        input.ocr ?? "blank",
        request,
        host,
        path,
        body,
        response,
        signal
      );
    } else {
      counts.refused += 1;
      answerError(response, 404, "Not a helper job's way out.");
    }
  }

  const server = createServer((request, response) => {
    void relay(request, response).catch(() => {
      if (response.headersSent) response.destroy();
      else answerError(response, 502, "The relay failed.");
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  // A lane ends when its scenarios do; the relay never holds it open.
  server.unref();
  const port = z.object({ port: z.number() }).parse(server.address()).port;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    counts: () => ({ ...counts }),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

/** What `ownGuardEnv` gives a harness's server: the helpers' way out where a relay runs. */
type HarnessServerEnv = Readonly<{
  EGRESS_HELPER_PROXY?: string;
  OPERATOR_LINES_OFF: string;
}>;

export interface LaneGuardOptions {
  /** "real" for a lane whose front sends every model call to the real vendor itself. */
  readonly vendor?: "fake" | "real" | undefined;
  readonly memorySearch?: HelperWay | undefined;
  readonly ocr?: ReaderWay | undefined;
  /** The lane's own stand-in for the guard, in this process alone (`ScreenStandIn`). */
  readonly screenStandIn?: ScreenStandIn | undefined;
  /** Each guard check as it ends, for the lane's own measure (`GuardCheck`). */
  readonly onGuard?: ((check: GuardCheck) => void) | undefined;
}

/** The lane this process runs, as its budget line names it. */
function laneName() {
  return basename(process.argv[1] ?? "lane").replace(/\.[cm]?[jt]s$/u, "");
}

/** One relay a process, whose first call's ways hold for every server it starts. */
let relayStarted: Promise<HelperRelay> | undefined;

/**
 * What every harness's own server is started with, the one place all of them share: the helper
 * jobs' way out to this process's relay, started on the first call, and `OPERATOR_LINES_OFF`. It
 * refuses to start without the run's own `OPENAI_API_KEY` in the shell, as it once refused without
 * a guard host of the run's own. A lane whose front reaches the real vendor gets no relay.
 */
export async function ownGuardEnv(
  caller: Readonly<Record<string, string | undefined>>,
  options: LaneGuardOptions = {}
): Promise<HarnessServerEnv> {
  if (options.vendor === "real") return { OPERATOR_LINES_OFF: "1" };
  const key = caller.OPENAI_API_KEY?.trim() ?? "";
  if (key === "") {
    throw new Error(
      "Set OPENAI_API_KEY in this shell: a lane's server screens every read with the hosted guard, as people's reads are screened (decision LHG2), on the run's own key."
    );
  }
  relayStarted ??= (async () => {
    // Its connections to the vendor held open between checks as the server's are (J9, S1), so a
    // check seconds after the last pays no new handshake against the guard's 4 s deadline.
    keepConnectionsOpen();
    const relay = await startHelperRelay({
      key,
      budget: startLiveBudget({
        label: `test:${laneName()}'s guard`,
        estimateUsd: guardEstimateUsd,
        env: caller,
        limitName: "GUARD_BUDGET_USD",
        defaultLimitUsd: guardLimitUsd,
      }),
      memorySearch: options.memorySearch,
      ocr: options.ocr,
      screenStandIn: options.screenStandIn,
      onGuard: options.onGuard,
    });
    process.once("exit", () => {
      const { guard, passedThrough, failed, hedgeCancelled, refused } =
        relay.counts();
      process.stdout.write(
        `guard relay: ${String(guard)} checks answered by the hosted guard, ${String(failed)} unanswered (each read unscreened), ${String(refused)} refused at the relay\n`
      );
      if (hedgeCancelled > 0) {
        process.stdout.write(
          `guard relay: ${String(hedgeCancelled)} second copies cancelled once the same check was answered (the guard's hedge), no read unscreened for them\n`
        );
      }
      if (passedThrough > 0) {
        process.stdout.write(
          `guard relay: ${String(passedThrough)} checks answered Safe by the lane's pass-through stand-in, none sent to the guard\n`
        );
      }
    });
    return relay;
  })();
  return {
    EGRESS_HELPER_PROXY: (await relayStarted).url,
    OPERATOR_LINES_OFF: "1",
  };
}
