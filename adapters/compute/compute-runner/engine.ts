/**
 * The Docker Engine API, as the runner speaks it: over the composition's `fetch`, which on the
 * runner is bound to the engine's own socket, so the same code reaches Docker on a droplet, Podman's
 * compatible API in a local VM, or the fake engine in a test, with nothing but an address changed.
 *
 * Plain requests, but for one: a command's output is read from a non-upgraded exec start, and a file
 * goes in host-side through the archive endpoints. Only a command that reads stdin needs the
 * engine's upgraded connection, which the composition hands over as `upgrade`.
 * Nothing that names a person crosses this wire either: names are keyed hashes, labels are codes,
 * times and caps, and a command or a file's bytes are the machine's own.
 */
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";

/** The newest API this speaks, and the oldest it accepts (Podman 5 answers 1.41). */
const engineApiVersion = "1.47";
const oldestApiVersion = [1, 41] as const;

/**
 * An exec start over an upgraded connection, the one call plain `fetch` cannot make: the request,
 * then `stdin` written on the same connection and half-closed, then the command's output until it
 * ends. The composition makes it on the engine's own socket. Stdin goes no other way, so what a
 * command reads, such as a password, is never in a file, a command line or an environment.
 */
export type EngineUpgrade = (input: {
  /** The path with its version, such as `/v1.47/exec/<id>/start`. */
  readonly path: string;
  readonly body: string;
  readonly stdin: Uint8Array;
  readonly signal: AbortSignal;
}) => Promise<AsyncIterable<Uint8Array>>;

export interface EngineOptions {
  readonly fetch: typeof fetch;
  /** `http://host:port`, or for a socket whatever host the composition's `fetch` routes there. */
  readonly base: string;
  /** For a command with stdin. Without one, a command takes none. */
  readonly upgrade?: EngineUpgrade | undefined;
}

/** A failure the engine answered with, by its status. The message stays here: it can quote a path. */
export class EngineError extends PortError {
  readonly status: number;

  constructor(status: number, what: string) {
    super(
      status >= 500 ? "compute.engine_failed" : "compute.engine_refused",
      `The engine refused ${what} (${String(status)}).`,
      { retryable: status >= 500 }
    );
    this.name = "EngineError";
    this.status = status;
  }
}

const versionSchema = z.looseObject({ ApiVersion: z.string() });

const infoSchema = z.looseObject({
  MemTotal: z.number().optional(),
  NCPU: z.number().optional(),
  DefaultRuntime: z.string().optional(),
  Runtimes: z.record(z.string(), z.unknown()).optional(),
});
type EngineInfo = z.infer<typeof infoSchema>;

const mountSchema = z.looseObject({
  Type: z.string().optional(),
  Name: z.string().optional(),
  Destination: z.string().optional(),
});

const inspectSchema = z.looseObject({
  Id: z.string(),
  Name: z.string().optional(),
  Created: z.string().optional(),
  State: z.looseObject({
    Status: z.string(),
    Running: z.boolean().optional(),
    Paused: z.boolean().optional(),
    OOMKilled: z.boolean().optional(),
    ExitCode: z.number().nullable().optional(),
    StartedAt: z.string().optional(),
    FinishedAt: z.string().optional(),
  }),
  Config: z
    .looseObject({
      Labels: z.record(z.string(), z.string()).nullable().optional(),
    })
    .optional(),
  Mounts: z.array(mountSchema).nullable().optional(),
});
export type ContainerInspect = z.infer<typeof inspectSchema>;

const summarySchema = z.looseObject({
  Id: z.string(),
  Names: z.array(z.string()).nullable().optional(),
  State: z.string().optional(),
  Labels: z.record(z.string(), z.string()).nullable().optional(),
  Created: z.number().optional(),
});
type ContainerSummary = z.infer<typeof summarySchema>;

const execInspectSchema = z.looseObject({
  Running: z.boolean(),
  ExitCode: z.number().nullable().optional(),
});

const dfSchema = z.looseObject({
  Volumes: z
    .array(
      z.looseObject({
        Name: z.string(),
        Labels: z.record(z.string(), z.string()).nullable().optional(),
        UsageData: z
          .looseObject({ Size: z.number().optional() })
          .nullable()
          .optional(),
      })
    )
    .nullable()
    .optional(),
});

const idSchema = z.looseObject({ Id: z.string() });

const waitSchema = z.looseObject({ StatusCode: z.number() });

/** The stat the archive endpoints put in a header: Go's file mode, where the top bit is a folder. */
const pathStatSchema = z.looseObject({
  mode: z.number(),
  size: z.number().optional(),
  linkTarget: z.string().optional(),
});

/** One frame of an exec's multiplexed output: which stream, and its bytes. */
export interface EngineFrame {
  readonly stream: "stdout" | "stderr";
  readonly bytes: Uint8Array;
}

/**
 * Splits a multiplexed stream into frames as its bytes arrive: one byte for the stream, three
 * zeros, a big-endian length, then that many bytes (Engine API, "Attach to a container").
 */
async function* demultiplex(
  body: AsyncIterable<Uint8Array>
): AsyncGenerator<EngineFrame> {
  let pending = new Uint8Array(0);
  for await (const chunk of body) {
    const joined = new Uint8Array(pending.byteLength + chunk.byteLength);
    joined.set(pending, 0);
    joined.set(chunk, pending.byteLength);
    pending = joined;
    let at = 0;
    while (pending.byteLength - at >= 8) {
      const view = new DataView(pending.buffer, pending.byteOffset + at, 8);
      const kind = view.getUint8(0);
      const size = view.getUint32(4);
      if (pending.byteLength - at - 8 < size) break;
      const bytes = pending.slice(at + 8, at + 8 + size);
      at += 8 + size;
      // Stream 0 is stdin echoed back, which nothing here asks for.
      if (kind === 1 || kind === 2) {
        yield { stream: kind === 2 ? "stderr" : "stdout", bytes };
      }
    }
    pending = pending.slice(at);
  }
}

/** A response's body as chunks, whatever the runtime hands back. */
async function* chunksOf(response: Response): AsyncGenerator<Uint8Array> {
  if (!response.body) return;
  for await (const chunk of response.body) yield chunk;
}

/** The body read and dropped, so the connection can go back to the pool. */
async function drain(response: Response) {
  await response.arrayBuffer().catch(() => undefined);
}

function parseVersion(version: string) {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return [major, minor] as const;
}

function atLeast(
  version: readonly [number, number],
  floor: readonly [number, number]
) {
  return (
    version[0] > floor[0] || (version[0] === floor[0] && version[1] >= floor[1])
  );
}

export interface Engine {
  version(signal: AbortSignal): Promise<string>;
  info(signal: AbortSignal): Promise<EngineInfo>;
  imageExists(reference: string, signal: AbortSignal): Promise<boolean>;
  /** Creates a container, or says the name is taken, which is how a claim stays atomic. */
  create(
    name: string,
    body: JsonObject,
    signal: AbortSignal
  ): Promise<{ readonly id: string } | "exists">;
  inspect(
    id: string,
    signal: AbortSignal
  ): Promise<ContainerInspect | undefined>;
  start(id: string, signal: AbortSignal): Promise<void>;
  /** SIGKILL to its first process, which ends the machine. Fine when it is not running. */
  kill(id: string, signal: AbortSignal): Promise<void>;
  pause(id: string, signal: AbortSignal): Promise<void>;
  unpause(id: string, signal: AbortSignal): Promise<void>;
  /** The container and its anonymous volumes. Fine when it is already gone. */
  remove(id: string, signal: AbortSignal): Promise<void>;
  list(
    label: string,
    signal: AbortSignal
  ): Promise<readonly ContainerSummary[]>;
  /** Starts a command and streams its output until it ends. With `stdin`, it reads that first. */
  exec(
    id: string,
    command: {
      readonly argv: readonly string[];
      readonly env?: readonly string[];
      readonly workingDir?: string;
      readonly user?: string;
      readonly stdin?: Uint8Array | undefined;
    },
    signal: AbortSignal
  ): Promise<{
    readonly execId: string;
    readonly frames: AsyncIterable<EngineFrame>;
  }>;
  /** A command's exit code once it has ended, or undefined while it runs. */
  execExit(execId: string, signal: AbortSignal): Promise<number | undefined>;
  /**
   * A short-lived container of the runner's own (never a machine), run to its end: its exit code
   * and what it printed, then removed whatever happened. For a reading only the engine's host can
   * make, such as a machine's cgroup counters.
   */
  runOnce(
    name: string,
    body: JsonObject,
    signal: AbortSignal
  ): Promise<{ readonly exitCode: number; readonly stdout: string }>;
  /** A tar extracted host-side into a folder of a volume. Refuses a file over a folder. */
  putArchive(
    id: string,
    folder: string,
    tar: Uint8Array,
    signal: AbortSignal
  ): Promise<void>;
  /** A path as a tar, read host-side, or undefined when there is no such path. */
  getArchive(
    id: string,
    path: string,
    signal: AbortSignal
  ): Promise<
    | { readonly folder: boolean; readonly body: AsyncIterable<Uint8Array> }
    | undefined
  >;
  /** Bytes each labelled volume holds, where the engine could measure it. */
  volumeUsage(
    label: string,
    signal: AbortSignal
  ): Promise<
    ReadonlyMap<
      string,
      {
        readonly bytes: number;
        readonly labels: Readonly<Record<string, string>>;
      }
    >
  >;
}

export function createEngine(options: EngineOptions): Engine {
  const base = options.base.replace(/\/+$/u, "");
  let negotiated: Promise<string> | undefined;

  /** The API version both sides speak: ours, or the engine's own where it is older. */
  const prefix = (signal: AbortSignal) => {
    negotiated ??= (async () => {
      const response = await options.fetch(`${base}/version`, { signal });
      if (!response.ok)
        throw new EngineError(response.status, "a version check");
      const { ApiVersion } = versionSchema.parse(await response.json());
      const theirs = parseVersion(ApiVersion);
      if (!atLeast(theirs, oldestApiVersion)) {
        throw new PortError(
          "compute.engine_too_old",
          `The engine speaks API ${ApiVersion}, older than this runner needs.`
        );
      }
      return atLeast(theirs, parseVersion(engineApiVersion))
        ? engineApiVersion
        : ApiVersion;
    })().catch((cause: unknown) => {
      negotiated = undefined;
      throw cause;
    });
    return negotiated.then((version) => `${base}/v${version}`);
  };

  const call = async (
    method: string,
    path: string,
    signal: AbortSignal,
    init: {
      readonly json?: unknown;
      readonly body?: Uint8Array;
      readonly type?: string;
    } = {}
  ) => {
    const url = `${await prefix(signal)}${path}`;
    const headers: Record<string, string> = {};
    let body: BodyInit | undefined;
    if (init.json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(init.json);
    } else if (init.body !== undefined) {
      headers["content-type"] = init.type ?? "application/octet-stream";
      body = Buffer.from(init.body);
    }
    try {
      return await options.fetch(url, { method, headers, body, signal });
    } catch (cause) {
      if (signal.aborted) throw cause;
      throw new PortError(
        "compute.engine_unreachable",
        "The engine did not answer.",
        {
          retryable: true,
          cause,
        }
      );
    }
  };

  const expectOk = async (
    response: Response,
    what: string,
    fine: readonly number[] = []
  ) => {
    if (response.ok || fine.includes(response.status)) {
      await drain(response);
      return;
    }
    await drain(response);
    throw new EngineError(response.status, what);
  };

  const engine: Engine = {
    async version(signal) {
      return (await prefix(signal)).replace(/^.*\/v/u, "");
    },

    async info(signal) {
      const response = await call("GET", "/info", signal);
      if (!response.ok) {
        await drain(response);
        throw new EngineError(response.status, "a look at the engine");
      }
      return infoSchema.parse(await response.json());
    },

    async imageExists(reference, signal) {
      const response = await call(
        "GET",
        `/images/${encodeURIComponent(reference)}/json`,
        signal
      );
      await drain(response);
      if (response.status === 404) return false;
      if (!response.ok)
        throw new EngineError(response.status, "an image look-up");
      return true;
    },

    async create(name, body, signal) {
      const response = await call(
        "POST",
        `/containers/create?name=${encodeURIComponent(name)}`,
        signal,
        { json: body }
      );
      if (response.status === 409) {
        await drain(response);
        return "exists";
      }
      if (!response.ok) {
        await drain(response);
        throw new EngineError(response.status, "a new machine");
      }
      return { id: idSchema.parse(await response.json()).Id };
    },

    async inspect(id, signal) {
      const response = await call(
        "GET",
        `/containers/${encodeURIComponent(id)}/json`,
        signal
      );
      if (response.status === 404) {
        await drain(response);
        return undefined;
      }
      if (!response.ok) {
        await drain(response);
        throw new EngineError(response.status, "a look at a machine");
      }
      return inspectSchema.parse(await response.json());
    },

    async start(id, signal) {
      // 304 is a machine already running, which is what was wanted.
      await expectOk(
        await call(
          "POST",
          `/containers/${encodeURIComponent(id)}/start`,
          signal
        ),
        "a start",
        [304]
      );
    },

    async kill(id, signal) {
      await expectOk(
        await call(
          "POST",
          `/containers/${encodeURIComponent(id)}/kill?signal=SIGKILL`,
          signal
        ),
        "a stop",
        [404, 409]
      );
    },

    async pause(id, signal) {
      await expectOk(
        await call(
          "POST",
          `/containers/${encodeURIComponent(id)}/pause`,
          signal
        ),
        "a pause",
        [409]
      );
    },

    async unpause(id, signal) {
      await expectOk(
        await call(
          "POST",
          `/containers/${encodeURIComponent(id)}/unpause`,
          signal
        ),
        "a wake",
        [409]
      );
    },

    async remove(id, signal) {
      await expectOk(
        await call(
          "DELETE",
          `/containers/${encodeURIComponent(id)}?force=true&v=true`,
          signal
        ),
        "a removal",
        [404]
      );
    },

    async list(label, signal) {
      const filters = encodeURIComponent(JSON.stringify({ label: [label] }));
      const response = await call(
        "GET",
        `/containers/json?all=true&filters=${filters}`,
        signal
      );
      if (!response.ok) {
        await drain(response);
        throw new EngineError(response.status, "a listing");
      }
      return z.array(summarySchema).parse(await response.json());
    },

    async exec(id, command, signal) {
      const withStdin = command.stdin !== undefined;
      if (withStdin && !options.upgrade) {
        throw new PortError(
          "compute.stdin_unsupported",
          "This engine takes no stdin."
        );
      }
      const created = await call(
        "POST",
        `/containers/${encodeURIComponent(id)}/exec`,
        signal,
        {
          json: {
            Cmd: command.argv,
            Env: command.env ?? [],
            WorkingDir: command.workingDir,
            User: command.user,
            AttachStdin: withStdin,
            AttachStdout: true,
            AttachStderr: true,
            Tty: false,
          },
        }
      );
      if (!created.ok) {
        await drain(created);
        throw new EngineError(created.status, "a command");
      }
      const execId = idSchema.parse(await created.json()).Id;
      if (command.stdin !== undefined && options.upgrade) {
        const output = await options.upgrade({
          path: `${(await prefix(signal)).slice(base.length)}/exec/${encodeURIComponent(execId)}/start`,
          body: JSON.stringify({ Detach: false, Tty: false }),
          stdin: command.stdin,
          signal,
        });
        return { execId, frames: demultiplex(output) };
      }
      // Not upgraded: the engine answers 200 and writes the output until the command ends.
      const started = await call(
        "POST",
        `/exec/${encodeURIComponent(execId)}/start`,
        signal,
        { json: { Detach: false, Tty: false } }
      );
      if (!started.ok) {
        await drain(started);
        throw new EngineError(started.status, "a command's start");
      }
      return { execId, frames: demultiplex(chunksOf(started)) };
    },

    async execExit(execId, signal) {
      const response = await call(
        "GET",
        `/exec/${encodeURIComponent(execId)}/json`,
        signal
      );
      if (!response.ok) {
        await drain(response);
        throw new EngineError(response.status, "a command's end");
      }
      const state = execInspectSchema.parse(await response.json());
      return state.Running ? undefined : (state.ExitCode ?? undefined);
    },

    async runOnce(name, body, signal) {
      const made = await engine.create(name, body, signal);
      if (made === "exists") throw new EngineError(409, "a helper");
      try {
        await engine.start(made.id, signal);
        const waited = await call(
          "POST",
          `/containers/${encodeURIComponent(made.id)}/wait`,
          signal
        );
        if (!waited.ok) {
          await drain(waited);
          throw new EngineError(waited.status, "a helper's end");
        }
        const { StatusCode } = waitSchema.parse(await waited.json());
        const logs = await call(
          "GET",
          `/containers/${encodeURIComponent(made.id)}/logs?stdout=true&stderr=false`,
          signal
        );
        if (!logs.ok) {
          await drain(logs);
          throw new EngineError(logs.status, "a helper's output");
        }
        const parts: Uint8Array[] = [];
        for await (const frame of demultiplex(chunksOf(logs))) {
          if (frame.stream === "stdout") parts.push(frame.bytes);
        }
        return {
          exitCode: StatusCode,
          stdout: Buffer.concat(parts).toString("utf8"),
        };
      } finally {
        await engine
          .remove(made.id, AbortSignal.timeout(10_000))
          .catch(() => undefined);
      }
    },

    async putArchive(id, folder, tar, signal) {
      const response = await call(
        "PUT",
        `/containers/${encodeURIComponent(id)}/archive?path=${encodeURIComponent(folder)}&noOverwriteDirNonDir=true`,
        signal,
        { body: tar, type: "application/x-tar" }
      );
      await expectOk(response, "a file");
    },

    async getArchive(id, path, signal) {
      const response = await call(
        "GET",
        `/containers/${encodeURIComponent(id)}/archive?path=${encodeURIComponent(path)}`,
        signal
      );
      if (response.status === 404) {
        await drain(response);
        return undefined;
      }
      if (!response.ok) {
        await drain(response);
        throw new EngineError(response.status, "a copy of the workspace");
      }
      const header = response.headers.get("x-docker-container-path-stat");
      let folder = false;
      if (header) {
        const stat = pathStatSchema.safeParse(
          JSON.parse(Buffer.from(header, "base64").toString("utf8"))
        );
        // Go's os.ModeDir is the top bit of a 32-bit mode.
        folder = stat.success && stat.data.mode >= 0x80_00_00_00;
      }
      return { folder, body: chunksOf(response) };
    },

    async volumeUsage(label, signal) {
      const response = await call("GET", "/system/df?type=volume", signal);
      if (!response.ok) {
        await drain(response);
        throw new EngineError(response.status, "a disk measurement");
      }
      const [key = "", value] = label.split("=");
      const usage = new Map<
        string,
        {
          readonly bytes: number;
          readonly labels: Readonly<Record<string, string>>;
        }
      >();
      for (const volume of dfSchema.parse(await response.json()).Volumes ??
        []) {
        const labels = volume.Labels ?? {};
        if (value === undefined ? !(key in labels) : labels[key] !== value)
          continue;
        const bytes = volume.UsageData?.Size ?? -1;
        if (bytes >= 0) usage.set(volume.Name, { bytes, labels });
      }
      return usage;
    },
  };
  return engine;
}
