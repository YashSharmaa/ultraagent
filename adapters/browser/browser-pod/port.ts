/**
 * The agent's side of the browser service (decision BW15). Every port call is one authenticated
 * HTTP call to the service, which owns every Chromium, so any agent copy can drive a browser
 * another copy made. A live view is a streamed response down and one call per input up. The
 * secret goes in a header and nowhere else, and nothing that identifies a person is sent.
 */
import { z } from "zod";
import type {
  BrowserCapabilities,
  BrowserPort,
  ElementTarget,
  PageSnapshot,
  SignInState,
  ActOutcome,
} from "@core/ports/browser";
import {
  LatestValue,
  QueuedValues,
  decodeFrame,
  liveNotices,
} from "@core/ports/browser-live";
import type {
  FocusState,
  LiveFrame,
  LiveNotice,
  LiveSignals,
  LiveStream,
  LiveView,
  PressedCommit,
} from "@core/ports/browser-live";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { RawPageMedia } from "@core/ports/page-media";
import {
  MessageReader,
  errorFromWire,
  healthPath,
  livePath,
  liveJsonSchema,
  messageFrame,
  messageJson,
  rpcAnswerSchema,
  rpcPath,
  secretHeader,
  wireFileSchema,
} from "./wire";
import type { LiveInput, RpcMethod } from "./wire";

const sessionSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  active: z.boolean(),
  writable: z.boolean(),
  viewport: z.object({ width: z.number(), height: z.number() }).optional(),
  heldBy: z.enum(["agent", "person"]).optional(),
  // Where the page is and where it has been since the latest act (BW46, BW51), as served.
  url: z.string().optional(),
  journey: z
    .object({
      act: z.number(),
      hops: z.array(z.object({ url: z.string(), late: z.boolean() })),
      held: z.literal(true).optional(),
      turned: z.string().optional(),
    })
    .optional(),
});

// What the service hands back is the served adapter's own reading, made with the port's own
// programs, over an authenticated link inside the cell. Checked for its outline here, and taken
// as the port's type, so this client keeps no second copy of each shape to drift from the first.
const capabilitiesSchema = z.custom<BrowserCapabilities>(
  (value) => z.object({ liveView: z.string() }).safeParse(value).success
);
const snapshotSchema = z.custom<PageSnapshot>(
  (value) =>
    z
      .object({
        url: z.string(),
        text: z.string(),
        elements: z.array(z.object({})),
      })
      .safeParse(value).success
);
const targetSchema = z.custom<ElementTarget>(
  (value) =>
    z.object({ role: z.string(), name: z.string() }).safeParse(value).success
);
const outcomeSchema = z.custom<ActOutcome>(
  (value) =>
    z.object({ url: z.string(), navigated: z.boolean() }).safeParse(value)
      .success
);
const signInSchema = z.custom<SignInState>(
  (value) =>
    z
      .object({
        origin: z.string(),
        cookies: z.array(z.object({})),
        localStorage: z.array(z.object({})),
      })
      .safeParse(value).success
);
const rawMediaSchema = z.custom<RawPageMedia>(
  (value) =>
    z
      .object({
        url: z.string(),
        meta: z.array(z.unknown()),
        jsonLd: z.array(z.string()),
        images: z.array(z.object({ src: z.string() })),
      })
      .safeParse(value).success
);
const focusSchema = z.custom<FocusState | null>(
  (value) =>
    value === null ||
    z.object({ kind: z.string(), seq: z.number() }).safeParse(value).success
);
const signalsSchema = z.object({
  captcha: z.boolean(),
  login: z.boolean(),
  code: z.boolean(),
});
const noticeSchema = z.enum(liveNotices);

const figure = z.number().nonnegative().optional();
/** The health route's answer, as `service.ts` writes it. Unknown keys are left behind. */
const healthSchema = z.object({
  browsers: z.number().int().nonnegative(),
  supervisor: z
    .object({
      browsers: z.number().int().nonnegative(),
      memoryBytes: z.number().nonnegative(),
      largestBrowserBytes: z.number().nonnegative(),
      killed: z.object({
        memory: z.number().int().nonnegative(),
        cpu: z.number().int().nonnegative(),
        orphan: z.number().int().nonnegative(),
      }),
    })
    .optional(),
  resources: z
    .object({
      instance: z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/u),
      memoryBytes: figure,
      memoryLimitBytes: figure,
      oomKills: figure,
      cpuSeconds: figure,
      heapBytes: figure,
      eventLoopP99Ms: figure,
      networkRxBytes: figure,
      networkTxBytes: figure,
    })
    .optional(),
});

function unreachable(cause: unknown) {
  return new PortError(
    "browser.pod_unreachable",
    "The browser service did not answer.",
    { retryable: true, cause }
  );
}

export function createPodPort(deps: AdapterDeps): BrowserPort {
  const base = (deps.env.BROWSER_POD_URL ?? "").replace(/\/+$/u, "");
  const secret = deps.env.BROWSER_POD_SECRET ?? "";
  const headers = {
    "content-type": "application/json",
    [secretHeader]: secret,
  };

  const rpc = async <T>(
    method: RpcMethod,
    args: readonly (string | number | object)[],
    ctl: Ctl,
    schema: z.ZodType<T>
  ): Promise<T> => {
    let response: Response;
    try {
      response = await deps.fetch(`${base}${rpcPath}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          method,
          args,
          market: ctl.market,
          deadlineAt: ctl.deadlineAt,
        }),
        signal: ctl.signal,
      });
    } catch (cause) {
      throw unreachable(cause);
    }
    if (!response.ok) throw unreachable(response.status);
    const parsed = rpcAnswerSchema.parse(await response.json());
    if (!parsed.ok) {
      const id = z.string().safeParse(args[0]);
      throw errorFromWire(parsed.error, id.success ? id.data : "");
    }
    return schema.parse(parsed.value);
  };

  const liveStream = (streamId: string): LiveStream => {
    const at = `${base}${livePath}${encodeURIComponent(streamId)}`;
    const frames = new LatestValue<LiveFrame>();
    const focus = new LatestValue<FocusState | null>();
    const signals = new LatestValue<LiveSignals>();
    const notices = new QueuedValues<LiveNotice>();
    let pressed: PressedCommit | null = null;
    let filled = 0;
    let closed = false;
    const end = () => {
      frames.close();
      focus.close();
      signals.close();
      notices.close();
    };
    const down = new AbortController();
    void (async () => {
      try {
        const response = await deps.fetch(at, {
          headers: { [secretHeader]: secret },
          signal: down.signal,
        });
        if (!response.ok || !response.body) return;
        const reader = new MessageReader();
        for await (const chunk of response.body) {
          for (const message of reader.push(chunk)) {
            if (message.kind === messageFrame) {
              const frame = decodeFrame(message.payload);
              if (frame) frames.push(frame);
              continue;
            }
            if (message.kind !== messageJson) continue;
            const json = liveJsonSchema.parse(
              JSON.parse(new TextDecoder().decode(message.payload))
            );
            switch (json.type) {
              case "focus":
                focus.push(focusSchema.parse(json.focus));
                break;
              case "signals":
                signals.push(signalsSchema.parse(json.signals));
                break;
              case "notice":
                notices.push(noticeSchema.parse(json.notice));
                break;
              case "state":
                pressed = json.pressedCommit;
                filled = json.personFilled;
                break;
              case "gone":
                break;
            }
          }
        }
      } catch {
        // The view ended, or the service went: either way it is gone.
      } finally {
        end();
      }
    })();
    const send = async (input: LiveInput) => {
      if (closed && input.op !== "close") {
        throw new PortError(
          "browser.live_input_refused",
          "The view is closed."
        );
      }
      let response: Response;
      try {
        response = await deps.fetch(at, {
          method: "POST",
          headers,
          body: JSON.stringify(input),
        });
      } catch (cause) {
        throw unreachable(cause);
      }
      const parsed = rpcAnswerSchema.parse(await response.json());
      if (!parsed.ok) throw errorFromWire(parsed.error, streamId);
      const state = liveJsonSchema.safeParse(parsed.value);
      if (state.success && state.data.type === "state") {
        pressed = state.data.pressedCommit;
        filled = state.data.personFilled;
      }
    };
    return {
      frames: () => frames,
      focus: () => focus,
      signals: () => signals,
      notices: () => notices,
      tap: (x, y) => send({ op: "tap", x, y }),
      touch: (phase, points) =>
        send({ op: "touch", phase, points: [...points] }),
      insertText: (s) => send({ op: "text", s }),
      key: (k) => send({ op: "key", k }),
      scroll: (dy) => send({ op: "scroll", dy }),
      blur: (seq) => send({ op: "blur", seq }),
      ack: (seq, rtt) => {
        void send({ op: "ack", seq, rtt }).catch(() => undefined);
      },
      back: () => send({ op: "back" }),
      chooseFile: (file) =>
        send({
          op: "file",
          name: file.name,
          mediaType: file.mediaType,
          data: Buffer.from(file.bytes).toString("base64"),
        }),
      pressedCommit: () => pressed,
      personFilled: () => filled,
      async close() {
        if (closed) return;
        closed = true;
        await send({ op: "close" }).catch(() => undefined);
        down.abort();
        end();
      },
    };
  };

  const nothing = z.null();
  const maybeSession = sessionSchema.nullable();
  return {
    capabilities: (ctl) => rpc("capabilities", [], ctl, capabilitiesSchema),
    create: (request, ctl) => rpc("create", [request], ctl, sessionSchema),
    get: (id, ctl) => rpc("get", [id], ctl, maybeSession),
    resize: (id, viewport, ctl) =>
      rpc("resize", [id, viewport], ctl, sessionSchema),
    destroy: async (id, ctl) => {
      await rpc("destroy", [id], ctl, nothing);
    },
    findProfileWriter: (workspaceId, ctl) =>
      rpc("findProfileWriter", [workspaceId], ctl, maybeSession),
    debugEndpoint: (id, ctl) => rpc("debugEndpoint", [id], ctl, z.string()),
    observe: (id, ctl) => rpc("observe", [id], ctl, snapshotSchema),
    target: (id, pointer, ctl) =>
      rpc("target", [id, pointer], ctl, targetSchema.nullable()),
    act: (id, action, ctl) => rpc("act", [id, action], ctl, outcomeSchema),
    input: async (id, actions, ctl) => {
      await rpc("input", [id, actions], ctl, nothing);
    },
    readMedia: (id, ctl) => rpc("readMedia", [id], ctl, rawMediaSchema),
    upload: (id, request, ctl) =>
      rpc(
        "upload",
        [
          id,
          {
            ref: request.ref,
            files: request.files.map((file) => ({
              name: file.name,
              mediaType: file.mediaType,
              data: Buffer.from(file.bytes).toString("base64"),
            })),
          },
        ],
        ctl,
        outcomeSchema
      ),
    sealShown: async (id, values, ctl) => {
      await rpc("sealShown", [id, [...values]], ctl, z.null());
    },
    download: async (id, ref, ctl) => {
      const got = await rpc("download", [id, ref], ctl, wireFileSchema);
      return {
        name: got.name,
        mediaType: got.mediaType,
        bytes: new Uint8Array(Buffer.from(got.data, "base64")),
      };
    },
    renderCard: async (request, ctl) => {
      const drawn = await rpc(
        "renderCard",
        [request],
        ctl,
        z.object({
          bytes: z.string(),
          width: z.number(),
          height: z.number(),
        })
      );
      return {
        bytes: new Uint8Array(Buffer.from(drawn.bytes, "base64")),
        mediaType: "image/png" as const,
        width: drawn.width,
        height: drawn.height,
      };
    },
    capture: async (id, target, ctl) => {
      const { bytes } = await rpc(
        "capture",
        [id, target],
        ctl,
        z.object({ bytes: z.string() })
      );
      return new Uint8Array(Buffer.from(bytes, "base64"));
    },
    async *navigations(id, since, ctl) {
      yield* await rpc(
        "navigations",
        [id, since],
        ctl,
        z.array(z.object({ url: z.string(), at: z.string() }))
      );
    },
    control: async (id, holder, ctl) => {
      await rpc("control", [id, holder], ctl, nothing);
    },
    hold: async (id, untilMs, ctl) => {
      await rpc("hold", [id, untilMs], ctl, nothing);
    },
    openLiveView: async (id, request, ctl): Promise<LiveView> => {
      const value = await rpc(
        "openLiveView",
        [id, request],
        ctl,
        z.union([
          z.object({ kind: z.literal("stream"), streamId: z.string() }),
          z.object({
            kind: z.literal("vendor-url"),
            url: z.string(),
            expiresAt: z.string(),
            keystrokesSeenByVendor: z.literal(true),
          }),
        ])
      );
      return value.kind === "stream"
        ? { kind: "stream", stream: liveStream(value.streamId) }
        : value;
    },
    exportSignIn: (id, origin, ctl) =>
      rpc("exportSignIn", [id, origin], ctl, signInSchema),
    // Counts and bytes from the service's supervisor and its own sampler (3.6), for the
    // scheduler's minute. Never a page, a title or whose.
    health: async (ctl) => {
      let response: Response;
      try {
        response = await deps.fetch(`${base}${healthPath}`, {
          headers: { [secretHeader]: secret },
          signal: ctl.signal,
        });
      } catch (cause) {
        throw unreachable(cause);
      }
      if (!response.ok) throw unreachable(response.status);
      const answer = healthSchema.parse(await response.json());
      return {
        browsers: answer.supervisor?.browsers ?? answer.browsers,
        memoryBytes: answer.supervisor?.memoryBytes ?? 0,
        largestBrowserBytes: answer.supervisor?.largestBrowserBytes ?? 0,
        killed: answer.supervisor?.killed ?? { memory: 0, cpu: 0, orphan: 0 },
        service: answer.resources,
      };
    },
  };
}
