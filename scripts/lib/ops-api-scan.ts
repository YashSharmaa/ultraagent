/**
 * The planted-words scan over the operator API (requirement R1's API part; decision OV10): every
 * answer under `/ops/api/v1`, and a minute of the live stream's frames, each scanned as raw bytes
 * and again decoded, for words a run planted in what people and models really said. Decoding undoes
 * UTF-8, JSON escapes and gzip, because a scan of raw bytes alone would miss `PLANTED`.
 *
 * It is never vacuous: every answer must come back 200 with a body, the stream must send frames,
 * and the scanner must find a word planted on purpose in a body of its own before any "nothing
 * found" counts. `scripts/e2e-ops.ts` calls it on its real server with a signed-in sitting.
 */
import { gunzipSync } from "node:zlib";

/** Every endpoint, asked the way a viewer would. Extra paths (a real trace id) are added by the caller. */
export const apiPaths = [
  "/ops/api/v1/meta",
  "/ops/api/v1/overview?window=24h",
  "/ops/api/v1/overview?window=7d&population=founder,tester,public,synthetic,none",
  "/ops/api/v1/series?name=turn.delivered&window=24h&by=market",
  "/ops/api/v1/series?name=vendor.errors&window=24h&by=error_tag",
  "/ops/api/v1/spans/series?name=tool.execute&window=24h&by=tool_name",
  "/ops/api/v1/spans/breakdown?name=tool.execute,subagent.run,model.call&by=tool_name,adapter,outcome",
  "/ops/api/v1/models?window=30d",
  "/ops/api/v1/tools?window=30d",
  "/ops/api/v1/vendors?window=30d",
  "/ops/api/v1/cost?by=adapter&window=30d",
  "/ops/api/v1/cost?by=user&window=30d",
  "/ops/api/v1/cost?by=work&window=30d",
  "/ops/api/v1/traffic?window=24h",
  "/ops/api/v1/resources?window=24h",
  "/ops/api/v1/slo?window=24h",
  "/ops/api/v1/counters?window=24h",
  "/ops/api/v1/alerts?window=30d",
  "/ops/api/v1/traces",
  "/ops/api/v1/kpis",
  "/ops/api/v1/kpis/catalogue",
  "/ops/api/v1/cohorts",
  "/ops/api/v1/funnels?window=30d",
  "/ops/api/v1/schema.json",
] as const;

const allTopics = "overview,models,tools,vendors,cost,traffic,resources,alerts";

/** Where a planted word turned up, and as what. */
export interface ScanHit {
  readonly where: string;
  readonly canary: string;
  readonly as: "raw" | "decoded";
}

function unescapedJson(text: string) {
  // Every JSON string in the text, unescaped, so `P` reads as `P` before it is compared.
  return [...text.matchAll(/"((?:[^"\\]|\\.)*)"/gu)]
    .map(([, inner]) => {
      try {
        return String(JSON.parse(`"${inner ?? ""}"`));
      } catch {
        return inner ?? "";
      }
    })
    .join("\n");
}

/** The words found in one body: as raw bytes read latin1 and UTF-8, then decoded. */
export function scanBody(
  where: string,
  body: Uint8Array,
  canaries: readonly string[]
): ScanHit[] {
  const hits: ScanHit[] = [];
  const bytes = Buffer.from(body);
  let inflated = bytes;
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      inflated = gunzipSync(bytes);
    } catch {
      inflated = bytes;
    }
  }
  const raw = `${bytes.toString("latin1")}\n${inflated.toString("utf8")}`;
  const decoded = unescapedJson(inflated.toString("utf8")).normalize("NFC");
  for (const canary of canaries) {
    if (raw.includes(canary)) hits.push({ where, canary, as: "raw" });
    else if (decoded.includes(canary.normalize("NFC"))) {
      hits.push({ where, canary, as: "decoded" });
    }
  }
  return hits;
}

export interface ApiScan {
  readonly answers: number;
  readonly frames: number;
  readonly bytes: number;
  readonly hits: readonly ScanHit[];
  /** Answers that were not a 200 with a body: a scan of nothing proves nothing. */
  readonly empty: readonly string[];
}

/**
 * Scan every answer and `streamMs` of stream frames, as the sitting whose cookie this is. The
 * positive control runs first: a scanner that cannot find a word planted on purpose fails here.
 */
export async function scanOperatorApi(input: {
  readonly baseUrl: string;
  readonly cookie: string;
  readonly canaries: readonly string[];
  readonly extraPaths?: readonly string[] | undefined;
  readonly streamMs?: number | undefined;
  readonly fetch?: typeof fetch | undefined;
}): Promise<ApiScan> {
  const send = input.fetch ?? fetch;
  const control = input.canaries[0];
  if (control === undefined) throw new Error("Nothing to scan for.");
  const escaped = new TextEncoder().encode(
    JSON.stringify({ planted: `x${control}x` }).replaceAll(
      control.slice(0, 1),
      `\\u${control.codePointAt(0)?.toString(16).padStart(4, "0") ?? "0000"}`
    )
  );
  if (scanBody("control", escaped, [control]).length === 0) {
    throw new Error("The scanner missed a word planted on purpose.");
  }
  const headers = { cookie: input.cookie, "accept-encoding": "gzip" };
  const hits: ScanHit[] = [];
  const empty: string[] = [];
  let answers = 0;
  let bytes = 0;
  for (const path of [...apiPaths, ...(input.extraPaths ?? [])]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, so a hit can be tied to its answer.
    const response = await send(`${input.baseUrl}${path}`, { headers });
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const body = new Uint8Array(await response.arrayBuffer());
    if (response.status !== 200 || body.byteLength === 0) {
      empty.push(`${path} ${String(response.status)}`);
      continue;
    }
    answers += 1;
    bytes += body.byteLength;
    hits.push(...scanBody(path, body, input.canaries));
  }
  const streamMs = input.streamMs ?? 60_000;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, streamMs);
  let frames = 0;
  try {
    const response = await send(
      `${input.baseUrl}/ops/api/v1/stream?topics=${allTopics}`,
      { headers: { cookie: input.cookie }, signal: controller.signal }
    );
    const reader = response.body?.getReader();
    let buffered = "";
    const decoder = new TextDecoder();
    for (;;) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A stream is read chunk after chunk.
      const chunk = await reader?.read().catch(() => undefined);
      if (!chunk || chunk.done) break;
      bytes += chunk.value.byteLength;
      hits.push(...scanBody("stream", chunk.value, input.canaries));
      buffered += decoder.decode(chunk.value, { stream: true });
      const parts = buffered.split("\n\n");
      buffered = parts.pop() ?? "";
      frames += parts.filter((part) => part.startsWith("event:")).length;
    }
  } catch (cause) {
    if (!controller.signal.aborted) throw cause;
  } finally {
    clearTimeout(timer);
  }
  return { answers, frames, bytes, hits, empty };
}
