/**
 * The browser service (decision BW15): one process owns every Chromium, and each agent copy reaches
 * it through the `browser-pod` adapter, so a worker's next step can land on any copy. It serves a
 * `BrowserPort` it is handed, which in production is local-chromium, built by the composition root
 * (`compose/browser-service.ts`), so this adapter never imports another.
 *
 * Only `/internal/browser/*`, which the ingress refuses from outside, and only with the shared
 * secret, compared in constant time and never logged. Nothing here logs a request at all. On drain
 * it takes no new browser and ends every live view, which the far end reads as `gone`.
 */
import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { z } from "zod";
import { BrowserBusyError, pageFileLimits } from "@core/ports/browser";
import type {
  BrowserInputAction,
  BrowserPort,
  CaptureTarget,
  CreateBrowser,
  ElementPointer,
  PageAction,
  ServiceResources,
} from "@core/ports/browser";
import {
  encodeFrame,
  handoffReasons,
  liveKeys,
} from "@core/ports/browser-live";
import type { LiveStream } from "@core/ports/browser-live";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import {
  drainPath,
  errorToWire,
  healthPath,
  liveInputSchema,
  livePath,
  messageFrame,
  messageJson,
  maxCallBytes,
  maxFileCallBytes,
  packMessage,
  rpcPath,
  rpcRequestSchema,
  secretHeader,
  wireFileSchema,
} from "./wire";
import type { LiveJson, RpcRequest } from "./wire";
import { createUseBook } from "./supervisor";
import type { Supervisor } from "./supervisor";

const maxBody = maxCallBytes;
const callMs = 30_000;

const idSchema = z.string().min(1).max(200);
const viewportSchema = z.strictObject({
  width: z.number().int().min(1).max(4000),
  height: z.number().int().min(1).max(4000),
});
const liveRequestSchema = z.strictObject({
  width: z.number().int().min(100).max(2000),
  height: z.number().int().min(100).max(3000),
  dpr: z.number().min(0.5).max(4),
  mobile: z.boolean(),
  reason: z.enum(handoffReasons),
  // Frames only, while the agent still holds it (decision SW3).
  watch: z.boolean().optional(),
});
// The port's own shapes, from our own client behind the secret. The adapter served checks each
// again (refs by their form, every address through its egress checks, an unknown action refused),
// so the service does not keep a second copy of each type to drift from the first.
const createSchema = z.custom<CreateBrowser>(
  (value) => z.object({ workspaceId: z.string() }).safeParse(value).success
);
const pointerSchema = z.custom<ElementPointer>(
  (value) => z.object({}).safeParse(value).success
);
const actionSchema = z.custom<PageAction>(
  (value) => z.object({ type: z.string() }).safeParse(value).success
);
const inputsSchema = z.custom<readonly BrowserInputAction[]>(
  (value) =>
    z
      .array(z.object({ type: z.string() }))
      .max(50)
      .safeParse(value).success
);
const captureSchema = z.custom<CaptureTarget>(
  (value) => z.object({ kind: z.string() }).safeParse(value).success
);
const addressSchema = z.object({ port: z.number() });
const cardSchema = z.strictObject({
  html: z.string().max(maxBody),
  width: z.number().min(1).max(4000),
  maxHeight: z.number().min(1).max(8000),
  scale: z.number().min(1).max(4),
  maxMs: z.number().min(1).max(callMs),
});

/**
 * The check from outside every call (decision ST2): on a timer, the supervisor's look at the
 * process table, then any browser the service made that nothing has used, held or watched for
 * `idleMs` is closed, and any a kill or crash took is forgotten.
 */
export interface ServiceSupervision {
  readonly supervisor: Supervisor;
  readonly everyMs: number;
  readonly idleMs: number;
  readonly now: () => number;
}

export interface BrowserService {
  readonly url: string;
  /** Stop taking browsers and end every live view. Returns how many views ended. */
  drain(): Promise<number>;
  close(): Promise<void>;
  /** The browsers made through it and still open, for shutdown. */
  readonly open: ReadonlySet<string>;
}

function secretMatches(given: string | string[] | undefined, secret: Buffer) {
  const parsed = z.string().safeParse(given);
  if (!parsed.success) return false;
  const bytes = Buffer.from(parsed.data);
  return bytes.length === secret.length && timingSafeEqual(bytes, secret);
}

/**
 * A call's body, at most `maxCallBytes`, or `maxFileCallBytes` for the one call that carries a
 * file (an upload, or a file the person picked in the live view), which is read whole before its
 * kind is known and refused after if it was not one of those (decision FN2).
 */
async function bodyOf(
  request: IncomingMessage,
  carriesFile?: (raw: string) => boolean
) {
  const limit = carriesFile ? maxFileCallBytes : maxBody;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = z.instanceof(Buffer).parse(chunk);
    size += buffer.length;
    if (size > limit) throw new PortError("browser.pod_too_big", "Too big.");
    chunks.push(buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (size > maxBody && carriesFile && !carriesFile(raw)) {
    throw new PortError("browser.pod_too_big", "Too big.");
  }
  return raw;
}

const callCarriesFile = (raw: string) =>
  rpcRequestSchema.safeParse(JSON.parse(raw)).data?.method === "upload";
const inputCarriesFile = (raw: string) =>
  z.object({ op: z.literal("file") }).safeParse(JSON.parse(raw)).success;

const uploadSchema = z.strictObject({
  ref: z.string().min(1).max(200),
  files: z.array(wireFileSchema).min(1).max(pageFileLimits.maxFiles),
});

/** One JSON answer, already written out, so nothing broad crosses this function. */
function answer(response: ServerResponse, status: number, body: string) {
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  response.end(body);
}

function failure(error: Error | undefined) {
  return JSON.stringify({ ok: false, error: errorToWire(error) });
}

/** Down: frames and JSON, as they come, until the view closes or the far end goes. */
async function streamDown(stream: LiveStream, response: ServerResponse) {
  response.writeHead(200, {
    "content-type": "application/octet-stream",
    "cache-control": "no-store",
  });
  let connected = true;
  response.on("close", () => {
    connected = false;
  });
  const sendJson = (value: LiveJson) => {
    if (!connected) return;
    response.write(
      packMessage(messageJson, new TextEncoder().encode(JSON.stringify(value)))
    );
  };
  const pump = async <T>(
    source: AsyncIterable<T>,
    each: (value: T) => void
  ) => {
    for await (const value of source) {
      if (!connected) return;
      each(value);
    }
  };
  await Promise.all([
    pump(stream.frames(), (frame) => {
      response.write(packMessage(messageFrame, encodeFrame(frame)));
    }),
    pump(stream.focus(), (focus) => {
      sendJson({ type: "focus", focus });
    }),
    pump(stream.signals(), (signals) => {
      sendJson({ type: "signals", signals });
    }),
    pump(stream.notices(), (notice) => {
      sendJson({ type: "notice", notice });
    }),
  ]).catch(() => undefined);
  sendJson({ type: "gone" });
  response.end();
}

/** Up: one input, and the state the phone's bar shows after it. */
async function inputUp(stream: LiveStream, raw: string) {
  const input = liveInputSchema.parse(JSON.parse(raw));
  switch (input.op) {
    case "tap":
      await stream.tap(input.x, input.y);
      break;
    case "touch":
      await stream.touch(input.phase, input.points);
      break;
    case "text":
      await stream.insertText(input.s);
      break;
    case "key":
      await stream.key(z.enum(liveKeys).parse(input.k));
      break;
    case "scroll":
      await stream.scroll(input.dy);
      break;
    case "blur":
      await stream.blur(input.seq);
      break;
    case "ack":
      stream.ack(input.seq, input.rtt);
      break;
    case "back":
      await stream.back();
      break;
    case "close":
      await stream.close();
      break;
    case "file":
      // The file the person picked for the page's own chooser (decision FN4).
      if (!stream.chooseFile) {
        throw new PortError(
          "browser.file_refused",
          "That file was not moved: this view takes no files."
        );
      }
      await stream.chooseFile({
        name: input.name,
        mediaType: input.mediaType,
        bytes: new Uint8Array(Buffer.from(input.data, "base64")),
      });
      break;
  }
  return {
    type: "state" as const,
    pressedCommit: stream.pressedCommit(),
    personFilled: stream.personFilled(),
  };
}

export async function serveBrowserPort(options: {
  readonly port: BrowserPort;
  readonly secret: string;
  readonly host?: string;
  readonly listenPort?: number;
  readonly supervision?: ServiceSupervision;
  /**
   * The most browsers open at once in this service. Past it a new one is refused as busy, before
   * Chromium starts: under Docker a 1 GiB browser container held 3 browsers and the kernel killed
   * the whole container at the 4th, every browser in it with it (audit of wave 3c, VA10).
   */
  readonly maxOpen?: number;
  /**
   * The service's own resource figures (observability plan 3.6). It has no telemetry hub of its
   * own, so its health route carries them to the scheduler, which writes them.
   */
  readonly resources?: () => ServiceResources | undefined;
}): Promise<BrowserService> {
  const secret = Buffer.from(options.secret);
  if (secret.length < 32) {
    throw new PortError(
      "browser.pod_secret_short",
      "The browser service's secret has to be at least 32 characters."
    );
  }
  const { port } = options;
  const streams = new Map<string, LiveStream>();
  const open = new Set<string>();
  // Browsers asked for and still starting. Counted with the open ones, so two asks that arrive
  // together cannot both pass the check while the first is still starting (found by the soak, LS17).
  let starting = 0;
  let draining = false;
  const { supervision } = options;
  const uses = createUseBook(supervision?.now ?? Date.now);

  const ctlOf = (request: RpcRequest): Ctl => ({
    market: request.market,
    signal: AbortSignal.timeout(callMs),
    deadlineAt: request.deadlineAt,
  });

  const call = async (request: RpcRequest): Promise<object | string | null> => {
    const ctl = ctlOf(request);
    uses.touch(request);
    const [first, second] = request.args;
    switch (request.method) {
      case "capabilities":
        return port.capabilities(ctl);
      case "create": {
        if (draining) throw new BrowserBusyError();
        if (
          options.maxOpen !== undefined &&
          open.size + starting >= options.maxOpen
        ) {
          // One that has gone since the last round of supervision does not count.
          await Promise.all(
            [...open].map(async (id) => {
              const session = await port.get(id, ctl).catch(() => null);
              if (session === null || !session.active) open.delete(id);
            })
          );
          if (open.size + starting >= options.maxOpen) {
            throw new BrowserBusyError();
          }
        }
        // Taken in the same step as the check, before anything waits.
        starting += 1;
        try {
          const created = await port.create(createSchema.parse(first), ctl);
          open.add(created.id);
          uses.made(created.id);
          return created;
        } finally {
          starting -= 1;
        }
      }
      case "get":
        return port.get(idSchema.parse(first), ctl);
      case "resize":
        return port.resize(
          idSchema.parse(first),
          viewportSchema.parse(second),
          ctl
        );
      case "destroy": {
        const id = idSchema.parse(first);
        await port.destroy(id, ctl);
        open.delete(id);
        uses.forget(id);
        return null;
      }
      case "findProfileWriter":
        return port.findProfileWriter(idSchema.parse(first), ctl);
      case "debugEndpoint":
        return port.debugEndpoint(idSchema.parse(first), ctl);
      case "observe":
        return port.observe(idSchema.parse(first), ctl);
      case "target":
        return port.target(
          idSchema.parse(first),
          pointerSchema.parse(second),
          ctl
        );
      case "act":
        return port.act(idSchema.parse(first), actionSchema.parse(second), ctl);
      case "input":
        await port.input(
          idSchema.parse(first),
          inputsSchema.parse(second),
          ctl
        );
        return null;
      case "capture": {
        const shot = await port.capture(
          idSchema.parse(first),
          captureSchema.parse(second),
          ctl
        );
        return { bytes: Buffer.from(shot).toString("base64") };
      }
      case "navigations": {
        const events = [];
        for await (const event of port.navigations(
          idSchema.parse(first),
          z.string().parse(second),
          ctl
        )) {
          events.push(event);
        }
        return events;
      }
      case "control":
        await port.control(
          idSchema.parse(first),
          z.enum(["agent", "person"]).parse(second),
          ctl
        );
        return null;
      case "hold":
        await port.hold(idSchema.parse(first), z.number().parse(second), ctl);
        return null;
      case "openLiveView": {
        if (draining) throw new BrowserBusyError();
        const view = await port.openLiveView(
          idSchema.parse(first),
          liveRequestSchema.parse(second),
          ctl
        );
        if (view.kind !== "stream") return view;
        const streamId = randomUUID();
        streams.set(streamId, view.stream);
        uses.viewOpened(streamId, idSchema.parse(first));
        return { kind: "stream", streamId };
      }
      case "exportSignIn":
        return port.exportSignIn(
          idSchema.parse(first),
          z.url().parse(second),
          ctl
        );
      case "readMedia":
        return port.readMedia(idSchema.parse(first), ctl);
      case "upload": {
        if (!port.upload) {
          throw new PortError(
            "browser.file_refused",
            "That file was not moved: this browser takes no files."
          );
        }
        const asked = uploadSchema.parse(second);
        return port.upload(
          idSchema.parse(first),
          {
            ref: asked.ref,
            files: asked.files.map((file) => ({
              name: file.name,
              mediaType: file.mediaType,
              bytes: new Uint8Array(Buffer.from(file.data, "base64")),
            })),
          },
          ctl
        );
      }
      case "sealShown":
        await port.sealShown?.(
          idSchema.parse(first),
          z.array(z.string().max(200)).max(40).parse(second),
          ctl
        );
        return null;
      case "download": {
        if (!port.download) {
          throw new PortError(
            "browser.file_refused",
            "That file was not moved: this browser keeps no downloads."
          );
        }
        const got = await port.download(
          idSchema.parse(first),
          z.string().min(1).max(200).parse(second),
          ctl
        );
        return {
          name: got.name,
          mediaType: got.mediaType,
          data: Buffer.from(got.bytes).toString("base64"),
        };
      }
      case "renderCard": {
        const drawn = await port.renderCard(cardSchema.parse(first), ctl);
        return {
          bytes: Buffer.from(drawn.bytes).toString("base64"),
          width: drawn.width,
          height: drawn.height,
        };
      }
    }
    throw new PortError("browser.pod_unknown", "No such call.");
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const path = new URL(request.url ?? "/", "http://pod").pathname;
    // Anything not ours, and anything without the secret, gets the same 404 as the ingress gives.
    if (
      !path.startsWith("/internal/browser/") ||
      !secretMatches(request.headers[secretHeader], secret)
    ) {
      answer(response, 404, JSON.stringify({ ok: false }));
      return;
    }
    if (path === healthPath && request.method === "GET") {
      answer(
        response,
        200,
        JSON.stringify({
          ok: true,
          draining,
          browsers: open.size,
          views: streams.size,
          supervisor: supervision?.supervisor.latest(),
          resources: options.resources?.(),
        })
      );
      return;
    }
    if (path === drainPath && request.method === "POST") {
      answer(
        response,
        200,
        JSON.stringify({ ok: true, ended: await service.drain() })
      );
      return;
    }
    if (path === rpcPath && request.method === "POST") {
      try {
        const parsed = rpcRequestSchema.parse(
          JSON.parse(await bodyOf(request, callCarriesFile))
        );
        answer(
          response,
          200,
          JSON.stringify({ ok: true, value: await call(parsed) })
        );
      } catch (error) {
        answer(
          response,
          200,
          failure(error instanceof Error ? error : undefined)
        );
      }
      return;
    }
    if (path.startsWith(livePath)) {
      const streamId = path.slice(livePath.length);
      const stream = streams.get(streamId);
      if (!stream) {
        answer(
          response,
          200,
          JSON.stringify({
            ok: false,
            error: { code: "browser.gone", message: "Gone.", retryable: false },
          })
        );
        return;
      }
      if (request.method === "GET") {
        await streamDown(stream, response);
        streams.delete(streamId);
        uses.viewClosed(streamId);
        return;
      }
      if (request.method === "POST") {
        try {
          answer(
            response,
            200,
            JSON.stringify({
              ok: true,
              value: await inputUp(
                stream,
                await bodyOf(request, inputCarriesFile)
              ),
            })
          );
        } catch (error) {
          answer(
            response,
            200,
            failure(error instanceof Error ? error : undefined)
          );
        }
        return;
      }
    }
    answer(response, 404, JSON.stringify({ ok: false }));
  };

  const server: Server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (response.headersSent) response.end();
      else answer(response, 500, JSON.stringify({ ok: false }));
    });
  });
  server.keepAliveTimeout = 65_000;
  await new Promise<void>((resolve) => {
    server.listen(
      options.listenPort ?? 0,
      options.host ?? "127.0.0.1",
      resolve
    );
  });
  const listening = addressSchema.parse(server.address()).port;

  /** One round: the process table, then idle and gone browsers. A failed round waits for the next. */
  const supervise = async (every: ServiceSupervision) => {
    await every.supervisor.check();
    const ctl: Ctl = { market: "us", signal: AbortSignal.timeout(callMs) };
    await Promise.all(
      [...open].map(async (id) => {
        const session = await port.get(id, ctl).catch(() => null);
        if (session === null || !session.active) {
          open.delete(id);
          uses.forget(id);
        }
      })
    );
    await Promise.all(
      uses.idle(open, every.idleMs).map(async (id) => {
        await port.destroy(id, ctl).catch(() => undefined);
        open.delete(id);
        uses.forget(id);
      })
    );
  };
  let supervising = false;
  const timer = supervision
    ? setInterval(() => {
        if (supervising) return;
        supervising = true;
        void supervise(supervision)
          .catch(() => undefined)
          .finally(() => {
            supervising = false;
          });
      }, supervision.everyMs)
    : undefined;
  timer?.unref();

  const service: BrowserService = {
    url: `http://${options.host ?? "127.0.0.1"}:${String(listening)}`,
    open,
    async drain() {
      draining = true;
      const views = [...streams.values()];
      streams.clear();
      await Promise.all(
        views.map((stream) => stream.close().catch(() => undefined))
      );
      return views.length;
    },
    async close() {
      clearInterval(timer);
      await service.drain();
      await new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      });
    },
  };
  return service;
}
