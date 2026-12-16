/**
 * A Docker Engine that runs nothing: the Engine API's own wire format (v1.47), answered from memory,
 * so what our compute adapters ask a runner for can be held to account before any runner exists.
 * No runner droplet exists yet, so the workspace's checks run against this. It never executes a
 * command, model-written or otherwise. It understands the few plumbing scripts a sandbox
 * connection sends to move bytes (eve's own Docker binding: read with `exit 43` when absent, write
 * through `cat >` from stdin, `rm --`, the spawn wrapper with its pid file, the base setup and the
 * tree kill), keeps each container's files in memory, and hands every other command to a responder
 * a test installs. With no responder it answers 127 and says it runs no code.
 *
 * What a real kernel would decide (a fork loop meeting the pids cap, a disk filling its quota, the
 * metadata address unreachable, gVisor's overhead) cannot be answered here, and nothing here
 * pretends to: those wait for the founders' runner. What this does decide is everything visible on
 * the wire: the create body (runtime, network, capabilities, devices, mounts, user, environment,
 * limits), which endpoints were called, in what order, and with what.
 *
 *   const engine = await startFakeDockerEngine();
 *   engine.addImage("registry.example/sandbox@sha256:…", { user: "1000:1000" });
 *   …point the adapter at engine.origin…
 *   engine.createBodies()
 *
 * Paths are matched with or without the `/v1.NN` prefix a client adds. Errors are `{ message }`
 * with the status the real daemon gives (404 no such container or image, 409 a name in use or a
 * container in the wrong state, 403 a read-only root, 400 a bad body).
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { posix } from "node:path";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { jsonObjectSchema, jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";

const fakeEngineApiVersion = "1.47";

/** One request as the engine received it, with the version prefix taken off its path. */
export interface EngineRequest {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
  /** The JSON body, when it was one. */
  readonly body: JsonValue | undefined;
  /** How many bytes a body that was not JSON carried, such as a tar or stdin. */
  readonly bodyBytes: number;
  readonly at: number;
}

interface FileEntry {
  readonly kind: "file";
  readonly bytes: Uint8Array;
  readonly mode: number;
  readonly mtime: number;
}
interface DirectoryEntry {
  readonly kind: "dir";
  readonly mode: number;
  readonly mtime: number;
}
type Entry = FileEntry | DirectoryEntry;

export interface FakeImage {
  readonly id: string;
  readonly references: readonly string[];
  readonly user: string;
  readonly env: readonly string[];
  readonly home: string;
  /** Files the image itself carries, such as a committed template's workspace. */
  readonly files: Map<string, Entry>;
}

type ContainerState = "created" | "running" | "paused" | "exited" | "dead";

export interface FakeContainer {
  readonly id: string;
  readonly name: string;
  readonly image: FakeImage;
  /** The create body exactly as it came, so a check reads what was asked, not what we kept. */
  readonly createBody: JsonObject;
  /** What `update` changed since, over the create body's own. */
  hostConfig: JsonObject;
  readonly labels: Readonly<Record<string, string>>;
  readonly created: string;
  state: ContainerState;
  startedAt: string;
  finishedAt: string;
  exitCode: number;
  oomKilled: boolean;
  readonly networks: Set<string>;
  readonly files: Map<string, Entry>;
  /** What `/stats` reports, which a test sets to stand for load the kernel would measure. */
  readonly stats: {
    cpuTotalNanos: number;
    systemNanos: number;
    onlineCpus: number;
    memoryBytes: number;
    pids: number;
  };
  /** Execs in flight, so a test can see a command still running. */
  readonly running: Set<string>;
  /** What it printed, for a helper the runner runs to its end and reads with `/logs`. */
  logs: string;
}

/** What a responder sees of one command, after the plumbing around it is taken off. */
export interface ExecCall {
  readonly container: FakeContainer;
  /** The command a person's sandbox would run, as `bash -lc` gets it. */
  readonly command: string;
  readonly argv: readonly string[];
  readonly env: readonly string[];
  readonly workingDir: string;
  readonly user: string;
  readonly stdin: Uint8Array;
}

export interface ExecAnswer {
  readonly stdout?: Uint8Array | string;
  readonly stderr?: Uint8Array | string;
  readonly exitCode: number;
  /** Held this long before it answers, as a slow command would be. */
  readonly delayMs?: number;
  /** Files the command leaves behind, by absolute path. */
  readonly writes?: Readonly<Record<string, Uint8Array | string>>;
}

/** Answers a command, or leaves it to the next responder with `undefined`. */
export type ExecResponder = (call: ExecCall) => ExecAnswer | undefined;

const execBodySchema = z.looseObject({
  Cmd: z.array(z.string()).min(1),
  Env: z.array(z.string()).nullable().optional(),
  WorkingDir: z.string().optional(),
  User: z.string().optional(),
  AttachStdin: z.boolean().optional(),
  Tty: z.boolean().optional(),
});
type ExecBody = z.infer<typeof execBodySchema>;

interface ExecRecord {
  readonly id: string;
  readonly containerId: string;
  readonly body: ExecBody;
  running: boolean;
  exitCode: number | null;
}

/** An event as `GET /events` writes it, one JSON object a line. */
interface EngineEvent {
  readonly Type: "container" | "network";
  readonly Action: string;
  readonly Actor: {
    readonly ID: string;
    readonly Attributes: Readonly<Record<string, string>>;
  };
  readonly time: number;
  readonly timeNano: number;
}

interface Reply {
  readonly json: (status: number, value: JsonValue) => void;
  readonly empty: (status: number) => void;
  readonly response: ServerResponse;
  readonly headers: Readonly<Record<string, string>>;
}

const hostConfigSchema = z.looseObject({
  Runtime: z.string().optional(),
  NetworkMode: z.string().optional(),
  ReadonlyRootfs: z.boolean().optional(),
  Binds: z.array(z.string()).nullable().optional(),
  Mounts: z
    .array(
      z.looseObject({ Target: z.string(), ReadOnly: z.boolean().optional() })
    )
    .nullable()
    .optional(),
  Tmpfs: z.record(z.string(), z.string()).nullable().optional(),
});

const createBodySchema = z.looseObject({
  Image: z.string().min(1),
  User: z.string().optional(),
  Env: z.array(z.string()).nullable().optional(),
  WorkingDir: z.string().optional(),
  Labels: z.record(z.string(), z.string()).nullable().optional(),
  HostConfig: hostConfigSchema.optional(),
});

const listFiltersSchema = z
  .record(
    z.string(),
    z.union([z.array(z.string()), z.record(z.string(), z.boolean())])
  )
  .catch({});

const hex64 = () => randomBytes(32).toString("hex");
const nowIso = () => new Date().toISOString();
const encoder = new TextEncoder();

/** Bytes as given, or a string's UTF-8. */
function bytesOf(value: Uint8Array | string | undefined) {
  if (value === undefined) return new Uint8Array();
  return value instanceof Uint8Array ? value : encoder.encode(value);
}

/** A JSON text as the repository's JSON type, or undefined when it is not JSON. */
function jsonFrom(text: string): JsonValue | undefined {
  try {
    const parsed = jsonValueSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** `'it'\''s'` back to `it's`: eve's `shellQuote`, read the other way. */
function unquote(word: string) {
  let out = "";
  let at = 0;
  while (at < word.length) {
    const char = word[at] ?? "";
    if (char === "'") {
      const end = word.indexOf("'", at + 1);
      if (end === -1) return undefined;
      out += word.slice(at + 1, end);
      at = end + 1;
    } else if (char === "\\" && at + 1 < word.length) {
      out += word[at + 1] ?? "";
      at += 2;
    } else {
      return undefined;
    }
  }
  return out;
}

/** A single-quoted word, with its `'\''` joins. */
const quotedWord = String.raw`'(?:[^']|'\\'')*'`;
const readScript = new RegExp(
  String.raw`^if \[ -e (${quotedWord}) \]; then exec cat (${quotedWord}); else exit 43; fi$`,
  "u"
);
const writeScript = new RegExp(
  String.raw`^mkdir -p (${quotedWord}) && cat > (${quotedWord})$`,
  "u"
);
const spawnScript = new RegExp(
  String.raw`^echo "\$\$" > (${quotedWord}); bash -lc (${quotedWord}); status=\$\?; rm -f ${quotedWord}; exit \$status$`,
  "su"
);
/**
 * eve's `bash` tool (rc.4 on) runs a command through a launcher that can leave it running in the
 * background past its yield: the script ends in `eval '<command>'`, and when the launcher runs it
 * prints that command's output and exits with its code. A stand-in runs nothing, so it answers the
 * command itself, as the launcher would have relayed it.
 */
const eveLauncherScript = new RegExp(
  [
    String.raw`^if command -v bash >/dev/null 2>&1 && kill -0 "\$\$" 2>/dev/null; then`,
    String.raw`  set -- ${quotedWord} (${quotedWord})`,
    String.raw`  eval ${quotedWord}`,
    "fi",
    String.raw`eval ${quotedWord}$`,
  ].join("\n"),
  "su"
);
const homeLookups = new Set([
  'printf %s "$HOME"',
  "printf '%s' \"$HOME\"",
  'echo "$HOME"',
  "echo $HOME",
]);
const shells = new Set(["bash", "/bin/bash", "sh", "/bin/sh"]);

/** One frame of Docker's multiplexed stream: the stream, three zero bytes, the size, the bytes. */
function dockerFrame(stream: 1 | 2, payload: Uint8Array) {
  const header = Buffer.alloc(8);
  header.writeUInt8(stream, 0);
  header.writeUInt32BE(payload.byteLength, 4);
  return Buffer.concat([header, payload]);
}

/** The frames of a multiplexed stream, back to stdout and stderr. */
export function readDockerFrames(bytes: Uint8Array) {
  const buffer = Buffer.from(bytes);
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let at = 0;
  while (at + 8 <= buffer.byteLength) {
    const stream = buffer.readUInt8(at);
    const size = buffer.readUInt32BE(at + 4);
    const payload = buffer.subarray(at + 8, at + 8 + size);
    (stream === 2 ? stderr : stdout).push(payload);
    at += 8 + size;
  }
  return { stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) };
}

/** Docker's own copy buffer: a daemon writes a stream's bytes in frames of at most this. */
const frameBytes = 32 * 1024;

/** An answer as the daemon streams it: frames of at most 32 KiB, stdout's then stderr's. */
function framed(answer: ExecAnswer, tty: boolean) {
  const out = bytesOf(answer.stdout);
  const err = bytesOf(answer.stderr);
  if (tty) return Buffer.concat([out, err]);
  const frames: Buffer[] = [];
  for (const [stream, bytes] of [
    [1, out],
    [2, err],
  ] as const) {
    for (let at = 0; at < bytes.byteLength; at += frameBytes) {
      frames.push(dockerFrame(stream, bytes.subarray(at, at + frameBytes)));
    }
  }
  return Buffer.concat(frames);
}

// Tar, as the archive endpoints speak it ------------------------------------------------

const block = 512;

const octal = (value: number, length: number) =>
  `${value.toString(8).padStart(length - 1, "0")}\0`;

function tarHeader(
  name: string,
  size: number,
  mode: number,
  mtime: number,
  type: "0" | "5" | "x"
) {
  const header = Buffer.alloc(block);
  const write = (text: string, offset: number, length: number) => {
    header.write(text.slice(0, length), offset, length, "utf8");
  };
  write(name, 0, 100);
  write(octal(mode & 0o7777, 8), 100, 8);
  write(octal(0, 8), 108, 8);
  write(octal(0, 8), 116, 8);
  write(octal(size, 12), 124, 12);
  write(octal(Math.floor(mtime / 1000), 12), 136, 12);
  header.write("        ", 148, 8, "utf8");
  write(type, 156, 1);
  write("ustar\0", 257, 6);
  write("00", 263, 2);
  let sum = 0;
  for (const byte of header) sum += byte;
  write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return header;
}

function padded(bytes: Uint8Array) {
  const rest = bytes.byteLength % block;
  return rest === 0
    ? Buffer.from(bytes)
    : Buffer.concat([Buffer.from(bytes), Buffer.alloc(block - rest)]);
}

/** A tar of entries, each named relative to the archive's root, with PAX names past 99 bytes. */
export function makeTar(
  entries: readonly {
    readonly name: string;
    readonly bytes?: Uint8Array | undefined;
    readonly mode?: number;
    readonly directory?: boolean;
    readonly mtime?: number;
  }[]
) {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const bytes = entry.bytes ?? new Uint8Array();
    const mtime = entry.mtime ?? Date.now();
    const name = entry.directory
      ? `${entry.name.replace(/\/$/u, "")}/`
      : entry.name;
    if (Buffer.byteLength(name) > 99) {
      const record = `path=${name}\n`;
      let length = Buffer.byteLength(record) + 3;
      while (`${String(length)} ${record}`.length !== length) length += 1;
      const pax = Buffer.from(`${String(length)} ${record}`);
      parts.push(tarHeader("PaxHeader", pax.byteLength, 0o644, mtime, "x"));
      parts.push(padded(pax));
    }
    parts.push(
      tarHeader(
        name,
        entry.directory ? 0 : bytes.byteLength,
        entry.mode ?? (entry.directory ? 0o755 : 0o644),
        mtime,
        entry.directory ? "5" : "0"
      )
    );
    if (!entry.directory) parts.push(padded(bytes));
  }
  parts.push(Buffer.alloc(block * 2));
  return Buffer.concat(parts);
}

/** A tar's entries, plain or gzipped, with PAX and GNU long names honoured. */
export function readTar(input: Uint8Array) {
  const bytes =
    input[0] === 0x1f && input[1] === 0x8b
      ? gunzipSync(input)
      : Buffer.from(input);
  const entries: {
    name: string;
    bytes: Uint8Array;
    mode: number;
    directory: boolean;
  }[] = [];
  let at = 0;
  let longName: string | undefined;
  while (at + block <= bytes.byteLength) {
    const header = bytes.subarray(at, at + block);
    if (header.every((byte) => byte === 0)) break;
    const field = (offset: number, length: number) =>
      header
        .subarray(offset, offset + length)
        .toString("utf8")
        .replace(/\0.*$/su, "");
    const size = Number.parseInt(field(124, 12).trim() || "0", 8);
    const type = field(156, 1) || "0";
    const prefix = field(345, 155);
    const plain = prefix === "" ? field(0, 100) : `${prefix}/${field(0, 100)}`;
    const data = bytes.subarray(at + block, at + block + size);
    at += block + Math.ceil(size / block) * block;
    if (type === "x") {
      longName = /(?:^|\n)\d+ path=([^\n]*)\n/u.exec(
        data.toString("utf8")
      )?.[1];
      continue;
    }
    if (type === "L") {
      longName = data.toString("utf8").replace(/\0.*$/su, "");
      continue;
    }
    if (type === "g") continue;
    entries.push({
      name: longName ?? plain,
      bytes: new Uint8Array(data),
      mode: Number.parseInt(field(100, 8).trim() || "644", 8),
      directory: type === "5",
    });
    longName = undefined;
  }
  return entries;
}

// The engine ----------------------------------------------------------------------------

export class FakeDockerEngine {
  readonly requests: EngineRequest[] = [];
  readonly containers = new Map<string, FakeContainer>();
  readonly images = new Map<string, FakeImage>();
  readonly events: EngineEvent[] = [];
  /** What `/info` says the daemon has, which a check of the runtime can read. */
  readonly runtimes = new Map([
    ["runc", "runc"],
    ["runsc", "/usr/local/bin/runsc"],
  ]);
  defaultRuntime = "runsc";
  readonly #execs = new Map<string, ExecRecord>();
  readonly #responders: ExecResponder[] = [];
  /** Each container's cgroup count of kills for memory (`memory.events`, `oom_kill`). */
  readonly #cgroupOomKills = new Map<string, number>();
  readonly #eventWatchers = new Set<(event: EngineEvent) => void>();
  readonly #failures: {
    readonly method: string;
    readonly path: RegExp;
    readonly status: number;
    readonly message: string;
    times: number;
  }[] = [];
  readonly #server: Server;
  #origin = "";

  constructor() {
    this.#server = createServer((request, response) => {
      void this.#serve(request, response);
    });
    this.#server.on(
      "upgrade",
      (request: IncomingMessage, socket: Socket, head: Buffer) => {
        void this.#serveUpgrade(request, socket, head);
      }
    );
  }

  get origin() {
    return this.#origin;
  }

  async start(port = 0) {
    await new Promise<void>((resolve) => {
      this.#server.listen(port, "127.0.0.1", resolve);
    });
    const { port: bound } = z
      .object({ port: z.number() })
      .parse(this.#server.address());
    this.#origin = `http://127.0.0.1:${String(bound)}`;
    return this;
  }

  async stop() {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => {
      this.#server.close(() => {
        resolve();
      });
    });
  }

  /** An image the engine holds, as a pull or a build would have left it. */
  addImage(
    reference: string,
    options: {
      readonly user?: string;
      readonly env?: readonly string[];
      readonly home?: string;
    } = {}
  ) {
    const digest = /@(sha256:[0-9a-f]{64})$/u.exec(reference)?.[1];
    const image: FakeImage = {
      id: `sha256:${createHash("sha256").update(reference).digest("hex")}`,
      references: [reference, ...(digest ? [digest] : [])],
      user: options.user ?? "",
      env: options.env ?? ["PATH=/usr/local/bin:/usr/bin:/bin"],
      home: options.home ?? (options.user ? "/home/sandbox" : "/root"),
      files: new Map([
        ["/workspace", { kind: "dir", mode: 0o755, mtime: Date.now() }],
      ]),
    };
    for (const name of image.references) this.images.set(name, image);
    this.images.set(image.id, image);
    return image;
  }

  /** A responder for commands; the latest installed is asked first. */
  respond(responder: ExecResponder) {
    this.#responders.unshift(responder);
    return () => {
      const at = this.#responders.indexOf(responder);
      if (at !== -1) this.#responders.splice(at, 1);
    };
  }

  /** The next `times` requests to this endpoint fail the way the daemon would. */
  failNext(
    method: string,
    path: RegExp,
    status: number,
    message: string,
    times = 1
  ) {
    this.#failures.push({ method, path, status, message, times });
  }

  /** What the kernel would report about a container, for a check that reads `/stats`. */
  setStats(id: string, stats: Partial<FakeContainer["stats"]>) {
    const container = this.#container(id);
    if (container) Object.assign(container.stats, stats);
  }

  /**
   * The kernel ended one process in it for memory and the machine lives on, as gVisor under Podman
   * shows (XG12): the engine says nothing, and only the machine's cgroup counts it, which the
   * runner's oom reader (a helper with the host's cgroup tree mounted) reads.
   */
  oomKillInside(id: string) {
    const container = this.#container(id);
    if (!container) return;
    this.#cgroupOomKills.set(
      container.id,
      (this.#cgroupOomKills.get(container.id) ?? 0) + 1
    );
  }

  /** The kernel killed it for memory: what a real daemon reports afterwards. */
  oomKill(id: string) {
    const container = this.#container(id);
    if (!container) return;
    container.state = "exited";
    container.oomKilled = true;
    container.exitCode = 137;
    container.finishedAt = nowIso();
    this.#event("container", "oom", container);
    this.#event("container", "die", container, { exitCode: "137" });
  }

  /** The container that took this name, if one did. */
  byName(name: string) {
    return [...this.containers.values()].find(
      (container) => container.name === name.replace(/^\//u, "")
    );
  }

  /** Every create body the engine was sent, in order, as sent. */
  createBodies() {
    return this.requests
      .filter(
        (request) =>
          request.method === "POST" && request.path === "/containers/create"
      )
      .map((request) => jsonObjectSchema.parse(request.body));
  }

  #container(idOrName: string) {
    const exact = this.containers.get(idOrName) ?? this.byName(idOrName);
    if (exact) return exact;
    const matches = [...this.containers.values()].filter((container) =>
      container.id.startsWith(idOrName)
    );
    return idOrName.length >= 4 && matches.length === 1
      ? matches[0]
      : undefined;
  }

  #event(
    type: EngineEvent["Type"],
    action: string,
    container: FakeContainer,
    extra: Readonly<Record<string, string>> = {}
  ) {
    const now = Date.now();
    const event: EngineEvent = {
      Type: type,
      Action: action,
      Actor: {
        ID: container.id,
        Attributes: {
          name: container.name,
          image: container.image.references[0] ?? "",
          ...container.labels,
          ...extra,
        },
      },
      time: Math.floor(now / 1000),
      timeNano: now * 1_000_000,
    };
    this.events.push(event);
    for (const watcher of this.#eventWatchers) watcher(event);
  }

  #record(request: IncomingMessage, url: URL, body: Buffer) {
    const path = url.pathname.replace(/^\/v\d+\.\d+(?=\/)/u, "");
    const isJson = (request.headers["content-type"] ?? "").includes("json");
    const parsed =
      body.byteLength > 0 && isJson
        ? jsonFrom(body.toString("utf8"))
        : undefined;
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (value !== undefined && !Array.isArray(value)) headers[name] = value;
    }
    const json = parsed;
    this.requests.push({
      method: request.method ?? "GET",
      path,
      query: Object.fromEntries(url.searchParams),
      headers,
      body: json,
      bodyBytes: json === undefined ? body.byteLength : 0,
      at: Date.now(),
    });
    return { path, body: json };
  }

  #failure(method: string, path: string) {
    const failure = this.#failures.find(
      (item) => item.method === method && item.path.test(path) && item.times > 0
    );
    if (!failure) return undefined;
    failure.times -= 1;
    return failure;
  }

  async #serve(request: IncomingMessage, response: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(Buffer.from(z.instanceof(Uint8Array).parse(chunk)));
    }
    const raw = Buffer.concat(chunks);
    const url = new URL(request.url ?? "/", "http://engine");
    const { path, body } = this.#record(request, url, raw);
    const method = request.method ?? "GET";
    const headers = {
      "api-version": fakeEngineApiVersion,
      "docker-experimental": "false",
      ostype: "linux",
      server: "Docker/27.3.1 (linux)",
    };
    const reply: Reply = {
      json: (status, value) => {
        response.writeHead(status, {
          ...headers,
          "content-type": "application/json",
        });
        response.end(JSON.stringify(value));
      },
      empty: (status) => {
        response.writeHead(status, headers);
        response.end();
      },
      response,
      headers,
    };
    const failed = this.#failure(method, path);
    if (failed) {
      reply.json(failed.status, { message: failed.message });
      return;
    }
    try {
      await this.#route(method, path, url.searchParams, body, raw, reply);
    } catch (error) {
      reply.json(500, {
        message: error instanceof Error ? error.message : "unexpected",
      });
    }
  }

  async #route(
    method: string,
    path: string,
    query: URLSearchParams,
    body: JsonValue | undefined,
    raw: Buffer,
    reply: Reply
  ) {
    const { json, empty, response, headers } = reply;
    if (path === "/_ping") {
      response.writeHead(200, { ...headers, "content-type": "text/plain" });
      response.end(method === "HEAD" ? undefined : "OK");
      return;
    }
    if (method === "GET" && path === "/version") {
      json(200, {
        Version: "27.3.1",
        ApiVersion: fakeEngineApiVersion,
        MinAPIVersion: "1.24",
        Os: "linux",
        Arch: "amd64",
        KernelVersion: "6.8.0-fake",
      });
      return;
    }
    if (method === "GET" && path === "/info") {
      json(200, {
        ID: "fake-engine",
        Containers: this.containers.size,
        Driver: "overlay2",
        CgroupDriver: "systemd",
        CgroupVersion: "2",
        Runtimes: Object.fromEntries(
          [...this.runtimes].map(([name, at]) => [name, { path: at }])
        ),
        DefaultRuntime: this.defaultRuntime,
        SecurityOptions: ["name=seccomp,profile=builtin", "name=cgroupns"],
        OSType: "linux",
        Architecture: "x86_64",
        NCPU: 8,
        MemTotal: 32 * 1024 ** 3,
      });
      return;
    }
    if (method === "GET" && path === "/networks") {
      json(
        200,
        ["bridge", "host", "none"].map((name) => ({
          Name: name,
          Id: name,
          Driver: name === "none" ? "null" : name,
        }))
      );
      return;
    }
    const image = /^\/images\/(.+)\/json$/u.exec(path);
    if (method === "GET" && image) {
      const name = decodeURIComponent(image[1] ?? "");
      const found = this.images.get(name);
      if (!found) {
        json(404, { message: `No such image: ${name}` });
        return;
      }
      json(200, {
        Id: found.id,
        RepoTags: found.references.filter((ref) => !ref.includes("@")),
        RepoDigests: found.references.filter((ref) => ref.includes("@")),
        Config: {
          User: found.user,
          Env: [...found.env],
          WorkingDir: "/workspace",
        },
      });
      return;
    }
    if (method === "POST" && path === "/images/create") {
      json(404, {
        message: "the fake engine pulls nothing: add the image first",
      });
      return;
    }
    if (method === "POST" && path === "/commit") {
      this.#commit(query, json);
      return;
    }
    if (method === "POST" && path === "/containers/create") {
      this.#create(query, body, json);
      return;
    }
    if (method === "GET" && path === "/containers/json") {
      this.#list(query, json);
      return;
    }
    if (method === "GET" && path === "/events") {
      this.#streamEvents(query, response, headers);
      return;
    }
    const network = /^\/networks\/([^/]+)\/(connect|disconnect)$/u.exec(path);
    if (method === "POST" && network) {
      const parsed = z.looseObject({ Container: z.string() }).safeParse(body);
      const container = parsed.success
        ? this.#container(parsed.data.Container)
        : undefined;
      if (!container) {
        json(404, { message: "No such container" });
        return;
      }
      const name = decodeURIComponent(network[1] ?? "");
      if (network[2] === "connect") container.networks.add(name);
      else container.networks.delete(name);
      this.#event("network", network[2] ?? "connect", container);
      empty(200);
      return;
    }
    const exec = /^\/exec\/([0-9a-f]{64})\/(start|json|resize)$/u.exec(path);
    if (exec) {
      await this.#execRoute(method, exec[1] ?? "", exec[2] ?? "", body, reply);
      return;
    }
    const matched = /^\/containers\/([^/]+)(?:\/([a-z]+))?$/u.exec(path);
    if (!matched) {
      json(404, { message: `page not found: ${method} ${path}` });
      return;
    }
    const named = decodeURIComponent(matched[1] ?? "");
    const container = this.#container(named);
    if (!container) {
      json(404, { message: `No such container: ${named}` });
      return;
    }
    this.#containerRoute(
      method,
      matched[2] ?? "",
      container,
      query,
      body,
      raw,
      reply
    );
  }

  #commit(query: URLSearchParams, json: Reply["json"]) {
    const named = query.get("container") ?? "";
    const container = this.#container(named);
    if (!container) {
      json(404, { message: `No such container: ${named}` });
      return;
    }
    const reference = `${query.get("repo") ?? "committed"}:${query.get("tag") ?? "latest"}`;
    const made = this.addImage(reference, {
      user: container.image.user,
      home: container.image.home,
    });
    for (const [name, entry] of container.files) {
      if (
        name.startsWith("/workspace") ||
        name.startsWith(container.image.home)
      ) {
        made.files.set(name, { ...entry });
      }
    }
    json(201, { Id: made.id });
  }

  #create(
    query: URLSearchParams,
    body: JsonValue | undefined,
    json: Reply["json"]
  ) {
    const parsed = createBodySchema.safeParse(body);
    const raw = jsonObjectSchema.safeParse(body);
    if (!parsed.success || !raw.success) {
      json(400, { message: "invalid create body" });
      return;
    }
    const name = query.get("name") ?? `fake_${randomBytes(4).toString("hex")}`;
    if (!/^\/?[a-zA-Z0-9][a-zA-Z0-9_.-]+$/u.test(name)) {
      json(400, {
        message: `Invalid container name (${name}), only [a-zA-Z0-9][a-zA-Z0-9_.-] are allowed`,
      });
      return;
    }
    const existing = this.byName(name);
    if (existing) {
      json(409, {
        message: `Conflict. The container name "/${name.replace(/^\//u, "")}" is already in use by container "${existing.id}". You have to remove (or rename) that container to be able to reuse that name.`,
      });
      return;
    }
    const image = this.images.get(parsed.data.Image);
    if (!image) {
      json(404, { message: `No such image: ${parsed.data.Image}` });
      return;
    }
    const runtime = parsed.data.HostConfig?.Runtime;
    if (runtime !== undefined && !this.runtimes.has(runtime)) {
      json(400, { message: `unknown or invalid runtime name: ${runtime}` });
      return;
    }
    const now = Date.now();
    const files = new Map<string, Entry>();
    for (const [at, entry] of image.files) files.set(at, { ...entry });
    for (const directory of [
      "/",
      "/tmp",
      image.home,
      parsed.data.WorkingDir ?? "/workspace",
    ]) {
      files.set(directory, { kind: "dir", mode: 0o755, mtime: now });
    }
    const container: FakeContainer = {
      id: hex64(),
      name: name.replace(/^\//u, ""),
      image,
      createBody: raw.data,
      hostConfig: jsonObjectSchema.catch({}).parse(raw.data.HostConfig),
      labels: parsed.data.Labels ?? {},
      created: new Date(now).toISOString(),
      state: "created",
      startedAt: "0001-01-01T00:00:00Z",
      finishedAt: "0001-01-01T00:00:00Z",
      exitCode: 0,
      oomKilled: false,
      networks: new Set([parsed.data.HostConfig?.NetworkMode ?? "bridge"]),
      files,
      stats: {
        cpuTotalNanos: 0,
        systemNanos: 0,
        onlineCpus: 1,
        memoryBytes: 0,
        pids: 1,
      },
      running: new Set(),
      logs: "",
    };
    this.containers.set(container.id, container);
    this.#event("container", "create", container);
    json(201, { Id: container.id, Warnings: [] });
  }

  #list(query: URLSearchParams, json: Reply["json"]) {
    const all = query.get("all") === "1" || query.get("all") === "true";
    const filters = listFiltersSchema.parse(
      jsonFrom(query.get("filters") ?? "{}") ?? {}
    );
    const listed = (key: string) => {
      const value = filters[key];
      if (value === undefined) return [];
      return Array.isArray(value) ? value : Object.keys(value);
    };
    const rows = [...this.containers.values()].filter((container) => {
      if (!all && container.state !== "running") return false;
      return (
        listed("label").every((label) => {
          const [key = "", value] = label.split("=");
          return value === undefined
            ? key in container.labels
            : container.labels[key] === value;
        }) &&
        listed("name").every((name) =>
          container.name.includes(name.replace(/^\//u, ""))
        )
      );
    });
    json(
      200,
      rows.map((container) => ({
        Id: container.id,
        Names: [`/${container.name}`],
        Image: container.image.references[0] ?? "",
        ImageID: container.image.id,
        Labels: { ...container.labels },
        State: container.state,
        Status: container.state,
        Created: Math.floor(Date.parse(container.created) / 1000),
      }))
    );
  }

  #streamEvents(
    query: URLSearchParams,
    response: ServerResponse,
    headers: Readonly<Record<string, string>>
  ) {
    response.writeHead(200, { ...headers, "content-type": "application/json" });
    const since = Number(query.get("since") ?? "0");
    const until = query.get("until");
    for (const event of this.events) {
      if (
        event.time >= since &&
        (until === null || event.time <= Number(until))
      ) {
        response.write(`${JSON.stringify(event)}\n`);
      }
    }
    if (until !== null) {
      response.end();
      return;
    }
    const watcher = (event: EngineEvent) => {
      response.write(`${JSON.stringify(event)}\n`);
    };
    this.#eventWatchers.add(watcher);
    response.on("close", () => {
      this.#eventWatchers.delete(watcher);
    });
  }

  /** Whether a path may be written: anywhere, or under a writable mount when the root is read-only. */
  #writable(container: FakeContainer, path: string) {
    const host = hostConfigSchema.catch({}).parse(container.hostConfig);
    if (host.ReadonlyRootfs !== true) return true;
    const targets = [
      ...(host.Binds ?? [])
        .map((bind) => bind.split(":"))
        .filter((parts) => !(parts[2] ?? "").split(",").includes("ro"))
        .map((parts) => parts[1] ?? ""),
      ...(host.Mounts ?? [])
        .filter((mount) => mount.ReadOnly !== true)
        .map((mount) => mount.Target),
      ...Object.keys(host.Tmpfs ?? {}),
    ].filter((target) => target !== "");
    return targets.some(
      (target) =>
        path === target || path.startsWith(`${target.replace(/\/$/u, "")}/`)
    );
  }

  #ensureParents(container: FakeContainer, path: string) {
    let parent = posix.dirname(path);
    const made: string[] = [];
    while (!container.files.has(parent)) {
      made.push(parent);
      parent = posix.dirname(parent);
    }
    for (const directory of made.toReversed()) {
      container.files.set(directory, {
        kind: "dir",
        mode: 0o755,
        mtime: Date.now(),
      });
    }
  }

  #writeFile(container: FakeContainer, path: string, bytes: Uint8Array) {
    if (!this.#writable(container, path)) return "Read-only file system";
    if (container.files.get(path)?.kind === "dir") return "Is a directory";
    this.#ensureParents(container, path);
    container.files.set(path, {
      kind: "file",
      bytes,
      mode: 0o644,
      mtime: Date.now(),
    });
    return undefined;
  }

  #remove(
    container: FakeContainer,
    path: string,
    recursive: boolean,
    force: boolean
  ) {
    const entry = container.files.get(path);
    if (!entry) {
      return force
        ? undefined
        : `rm: cannot remove '${path}': No such file or directory`;
    }
    if (!this.#writable(container, path)) {
      return `rm: cannot remove '${path}': Read-only file system`;
    }
    if (entry.kind === "dir" && !recursive) {
      return `rm: cannot remove '${path}': Is a directory`;
    }
    const doomed = [...container.files.keys()].filter(
      (name) => name === path || name.startsWith(`${path}/`)
    );
    for (const name of doomed) container.files.delete(name);
    return undefined;
  }

  /** The plumbing a sandbox connection sends, or the command inside it for a responder. */
  #runExec(
    container: FakeContainer,
    body: ExecBody,
    stdin: Uint8Array
  ): ExecAnswer {
    const argv = body.Cmd;
    const [program = "", flag = "", script = ""] = argv;
    if (program === "rm") {
      const end = argv.indexOf("--");
      const options =
        end === -1
          ? argv.slice(1).filter((item) => item.startsWith("-"))
          : argv.slice(1, end);
      const flags = options.join("");
      const targets =
        end === -1
          ? argv.slice(1).filter((item) => !item.startsWith("-"))
          : argv.slice(end + 1);
      for (const target of targets) {
        const problem = this.#remove(
          container,
          posix.normalize(target),
          /[rR]/u.test(flags),
          flags.includes("f")
        );
        if (problem) return { exitCode: 1, stderr: problem };
      }
      return { exitCode: 0 };
    }
    const shell = shells.has(program) && (flag === "-c" || flag === "-lc");
    if (!shell || argv.length < 3) {
      return this.#ask(container, body, argv.join(" "), stdin);
    }
    if (argv[3] === "eve-kill-tree") return { exitCode: 0 };
    if (script.startsWith("set -e\nmkdir -p /workspace"))
      return { exitCode: 0 };
    const read = readScript.exec(script);
    if (read) {
      const path = unquote(read[1] ?? "");
      const entry =
        path === undefined
          ? undefined
          : container.files.get(posix.normalize(path));
      if (!entry) return { exitCode: 43 };
      return entry.kind === "dir"
        ? { exitCode: 1, stderr: `cat: ${path ?? ""}: Is a directory` }
        : { exitCode: 0, stdout: entry.bytes };
    }
    const write = writeScript.exec(script);
    if (write) {
      const path = unquote(write[2] ?? "");
      if (path === undefined) return { exitCode: 2, stderr: "unreadable path" };
      const problem = this.#writeFile(container, posix.normalize(path), stdin);
      return problem
        ? { exitCode: 1, stderr: `bash: ${path}: ${problem}` }
        : { exitCode: 0 };
    }
    const spawned = spawnScript.exec(script);
    const spawnedCommand = spawned ? unquote(spawned[2] ?? "") : script;
    const launched =
      spawnedCommand === undefined
        ? null
        : eveLauncherScript.exec(spawnedCommand);
    const command = launched ? unquote(launched[1] ?? "") : spawnedCommand;
    if (command !== undefined && homeLookups.has(command.trim())) {
      return { exitCode: 0, stdout: container.image.home };
    }
    return this.#ask(container, body, command ?? script, stdin);
  }

  #ask(
    container: FakeContainer,
    body: ExecBody,
    command: string,
    stdin: Uint8Array
  ): ExecAnswer {
    const call: ExecCall = {
      container,
      command,
      argv: body.Cmd,
      env: body.Env ?? [],
      workingDir: body.WorkingDir ?? "/workspace",
      user: body.User ?? container.image.user,
      stdin,
    };
    for (const responder of this.#responders) {
      const answer = responder(call);
      if (answer !== undefined) return answer;
    }
    return {
      exitCode: 127,
      stderr: `fake-docker-engine: this engine runs no code (${command.slice(0, 60)})\n`,
    };
  }

  async #answer(
    container: FakeContainer,
    record: ExecRecord,
    stdin: Uint8Array
  ) {
    record.running = true;
    container.running.add(record.id);
    const answer = this.#runExec(container, record.body, stdin);
    if (answer.delayMs !== undefined) {
      await new Promise((resolve) => {
        setTimeout(resolve, answer.delayMs);
      });
    }
    for (const [path, bytes] of Object.entries(answer.writes ?? {})) {
      this.#writeFile(container, posix.normalize(path), bytesOf(bytes));
    }
    // A stop or kill meanwhile has already ended it with 137, as the kernel would have.
    record.exitCode ??= answer.exitCode;
    record.running = false;
    container.running.delete(record.id);
    return answer;
  }

  async #execRoute(
    method: string,
    id: string,
    action: string,
    body: JsonValue | undefined,
    reply: Reply
  ) {
    const record = this.#execs.get(id);
    const container = record
      ? this.containers.get(record.containerId)
      : undefined;
    if (!record || !container) {
      reply.json(404, { message: `No such exec instance: ${id}` });
      return;
    }
    if (method === "GET" && action === "json") {
      reply.json(200, {
        ID: record.id,
        Running: record.running,
        ExitCode: record.exitCode,
        ContainerID: container.id,
        Pid: record.running ? 4242 : 0,
        ProcessConfig: {
          entrypoint: record.body.Cmd[0] ?? "",
          arguments: record.body.Cmd.slice(1),
        },
      });
      return;
    }
    if (method === "POST" && action === "resize") {
      reply.empty(200);
      return;
    }
    if (container.state !== "running") {
      reply.json(409, { message: `Container ${container.id} is not running` });
      return;
    }
    const tty =
      z.looseObject({ Tty: z.boolean().optional() }).catch({}).parse(body)
        .Tty === true;
    // With no upgrade there is no way to send stdin, so the command gets none.
    const answer = await this.#answer(container, record, new Uint8Array());
    reply.response.writeHead(200, {
      ...reply.headers,
      "content-type": tty
        ? "application/vnd.docker.raw-stream"
        : "application/vnd.docker.multiplexed-stream",
    });
    reply.response.end(framed(answer, tty));
  }

  /** `POST /exec/{id}/start` with `Upgrade: tcp`: the client writes stdin on the same connection. */
  async #serveUpgrade(request: IncomingMessage, socket: Socket, head: Buffer) {
    const url = new URL(request.url ?? "/", "http://engine");
    const path = url.pathname.replace(/^\/v\d+\.\d+(?=\/)/u, "");
    const exec = /^\/exec\/([0-9a-f]{64})\/start$/u.exec(path);
    // Everything after the request's own body is the command's stdin: what came in the same packet
    // (`head`), then whatever the client writes until it half-closes.
    const received: Buffer[] = [head];
    let arrived = head.byteLength;
    /** Called with how much has come so far, each time more does. */
    let onArrival: (() => void) | undefined;
    const ended = new Promise<void>((resolve) => {
      socket.on("end", resolve);
      socket.on("close", resolve);
    });
    socket.on("data", (chunk: Buffer) => {
      received.push(chunk);
      arrived += chunk.byteLength;
      onArrival?.();
    });
    // The body is the first `content-length` bytes, as the engine reads it, however they came:
    // Node 26 hands a body sent in the headers' packet to the request, and Node 24, which CI and
    // production run, leaves it at the front of `head`, where it read as stdin (the Linux run of
    // BG-3: `{"Detach":false,"Tty":false}` ahead of every file written through stdin).
    const bodyChunks: Buffer[] = [];
    for await (const chunk of request) {
      bodyChunks.push(Buffer.from(z.instanceof(Uint8Array).parse(chunk)));
    }
    const declared = Number(request.headers["content-length"] ?? 0);
    const owed = Math.max(0, declared - Buffer.concat(bodyChunks).byteLength);
    await Promise.race([
      new Promise<void>((resolve) => {
        onArrival = () => {
          if (arrived >= owed) resolve();
        };
        onArrival();
      }),
      ended,
    ]);
    onArrival = undefined;
    const front = Buffer.concat(received);
    received.splice(0, received.length, front.subarray(owed));
    const bodyBytes = Buffer.concat([...bodyChunks, front.subarray(0, owed)]);
    const { body } = this.#record(request, url, bodyBytes);
    const record = exec ? this.#execs.get(exec[1] ?? "") : undefined;
    const container = record
      ? this.containers.get(record.containerId)
      : undefined;
    if (!record || container?.state !== "running") {
      const status = record ? "409 Conflict" : "404 Not Found";
      const message = record
        ? "Container is not running"
        : "No such exec instance";
      socket.end(
        `HTTP/1.1 ${status}\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n${JSON.stringify({ message })}`
      );
      return;
    }
    const tty =
      z.looseObject({ Tty: z.boolean().optional() }).catch({}).parse(body)
        .Tty === true;
    const kind = tty
      ? "application/vnd.docker.raw-stream"
      : "application/vnd.docker.multiplexed-stream";
    socket.write(
      `HTTP/1.1 101 UPGRADED\r\ncontent-type: ${kind}\r\nconnection: Upgrade\r\nupgrade: tcp\r\napi-version: ${fakeEngineApiVersion}\r\n\r\n`
    );
    if (record.body.AttachStdin === true) await ended;
    const answer = await this.#answer(
      container,
      record,
      Buffer.concat(received)
    );
    socket.end(framed(answer, tty));
  }

  #containerRoute(
    method: string,
    action: string,
    container: FakeContainer,
    query: URLSearchParams,
    body: JsonValue | undefined,
    raw: Buffer,
    reply: Reply
  ) {
    const { json, empty } = reply;
    switch (`${method} ${action}`) {
      case "GET json": {
        json(200, this.#inspect(container));
        return;
      }
      case "POST start": {
        if (container.state === "running") {
          empty(304);
          return;
        }
        container.state = "running";
        container.startedAt = nowIso();
        container.oomKilled = false;
        this.#event("container", "start", container);
        this.#readCgroupIfReader(container);
        empty(204);
        return;
      }
      case "POST stop":
      case "POST kill": {
        this.#halt(container, action, query, reply);
        return;
      }
      case "POST pause":
      case "POST unpause": {
        const from = action === "pause" ? "running" : "paused";
        if (container.state !== from) {
          json(409, { message: `Container ${container.id} is not ${from}` });
          return;
        }
        container.state = action === "pause" ? "paused" : "running";
        this.#event("container", action, container);
        empty(204);
        return;
      }
      case "POST wait": {
        json(200, { StatusCode: container.exitCode, Error: null });
        return;
      }
      case "GET logs": {
        reply.response.writeHead(200, {
          ...reply.headers,
          "content-type": "application/vnd.docker.multiplexed-stream",
        });
        reply.response.end(
          query.get("stdout") === "true" || query.get("stdout") === "1"
            ? framed({ exitCode: 0, stdout: container.logs }, false)
            : Buffer.alloc(0)
        );
        return;
      }
      case "DELETE ": {
        const force =
          query.get("force") === "1" || query.get("force") === "true";
        const live =
          container.state === "running" || container.state === "paused";
        if (live && !force) {
          json(409, {
            message: `You cannot remove a running container ${container.id}. Stop the container before attempting removal or force remove`,
          });
          return;
        }
        this.containers.delete(container.id);
        this.#event("container", "destroy", container);
        empty(204);
        return;
      }
      case "POST exec": {
        const parsed = execBodySchema.safeParse(body);
        if (!parsed.success) {
          json(400, { message: "No exec command specified" });
          return;
        }
        if (container.state !== "running") {
          json(409, { message: `Container ${container.id} is not running` });
          return;
        }
        const id = hex64();
        this.#execs.set(id, {
          id,
          containerId: container.id,
          body: parsed.data,
          running: false,
          exitCode: null,
        });
        json(201, { Id: id });
        return;
      }
      case "POST update": {
        container.hostConfig = {
          ...container.hostConfig,
          ...jsonObjectSchema.catch({}).parse(body),
        };
        json(200, { Warnings: [] });
        return;
      }
      case "GET stats": {
        const { stats } = container;
        json(200, {
          read: nowIso(),
          pids_stats: { current: stats.pids },
          cpu_stats: {
            cpu_usage: { total_usage: stats.cpuTotalNanos },
            system_cpu_usage: stats.systemNanos,
            online_cpus: stats.onlineCpus,
          },
          memory_stats: { usage: stats.memoryBytes },
          name: `/${container.name}`,
          id: container.id,
        });
        return;
      }
      case "HEAD archive":
      case "GET archive": {
        this.#archiveOut(method, container, query, reply);
        return;
      }
      case "PUT archive": {
        this.#archiveIn(container, query, raw, reply);
        return;
      }
      default: {
        json(404, {
          message: `page not found: ${method} /containers/{id}/${action}`,
        });
      }
    }
  }

  /**
   * A helper with the host's cgroup tree mounted is the runner's oom reader: it prints the count of
   * the container its one argument names, as its script does, and ends; 3 for no such container.
   */
  #readCgroupIfReader(container: FakeContainer) {
    const binds = z
      .array(z.string())
      .catch([])
      .parse(container.hostConfig.Binds);
    if (!binds.some((bind) => bind.startsWith("/sys/fs/cgroup:"))) return;
    const target =
      z.array(z.string()).catch([]).parse(container.createBody.Cmd)[0] ?? "";
    const known = this.containers.get(target);
    container.state = "exited";
    container.finishedAt = nowIso();
    container.exitCode = known === undefined ? 3 : 0;
    container.logs =
      known === undefined
        ? ""
        : `${String(this.#cgroupOomKills.get(target) ?? 0)}\n`;
    this.#event("container", "die", container, {
      exitCode: String(container.exitCode),
    });
  }

  #inspect(container: FakeContainer): JsonObject {
    return {
      Id: container.id,
      Name: `/${container.name}`,
      Created: container.created,
      Image: container.image.id,
      State: {
        Status: container.state,
        Running: container.state === "running" || container.state === "paused",
        Paused: container.state === "paused",
        OOMKilled: container.oomKilled,
        Dead: container.state === "dead",
        ExitCode: container.exitCode,
        StartedAt: container.startedAt,
        FinishedAt: container.finishedAt,
      },
      Config: {
        Image: container.createBody.Image ?? null,
        User: container.createBody.User ?? container.image.user,
        Env: container.createBody.Env ?? [...container.image.env],
        Labels: { ...container.labels },
        WorkingDir: container.createBody.WorkingDir ?? "",
      },
      HostConfig: container.hostConfig,
      NetworkSettings: {
        Networks: Object.fromEntries(
          [...container.networks].map((name) => [name, { NetworkID: name }])
        ),
      },
    };
  }

  #halt(
    container: FakeContainer,
    action: string,
    query: URLSearchParams,
    reply: Reply
  ) {
    const live = container.state === "running" || container.state === "paused";
    if (!live) {
      if (action === "kill") {
        reply.json(409, {
          message: `Container ${container.id} is not running`,
        });
      } else {
        reply.empty(304);
      }
      return;
    }
    container.state = "exited";
    container.exitCode = 137;
    container.finishedAt = nowIso();
    for (const id of container.running) {
      const record = this.#execs.get(id);
      if (record) {
        record.running = false;
        record.exitCode = 137;
      }
    }
    container.running.clear();
    this.#event(
      "container",
      action,
      container,
      action === "kill" ? { signal: query.get("signal") ?? "SIGKILL" } : {}
    );
    this.#event("container", "die", container, { exitCode: "137" });
    reply.empty(204);
  }

  #archiveOut(
    method: string,
    container: FakeContainer,
    query: URLSearchParams,
    reply: Reply
  ) {
    const path = posix.normalize(query.get("path") ?? "");
    const entry = container.files.get(path);
    if (!entry) {
      reply.json(404, {
        message: `Could not find the file ${path} in container ${container.name}`,
      });
      return;
    }
    const stat = Buffer.from(
      JSON.stringify({
        name: posix.basename(path),
        size: entry.kind === "file" ? entry.bytes.byteLength : 4096,
        mode: entry.kind === "dir" ? 0x80_00_00_00 + entry.mode : entry.mode,
        mtime: new Date(entry.mtime).toISOString(),
        linkTarget: "",
      })
    ).toString("base64");
    if (method === "HEAD") {
      reply.response.writeHead(200, {
        ...reply.headers,
        "x-docker-container-path-stat": stat,
      });
      reply.response.end();
      return;
    }
    const base = posix.basename(path);
    const entries =
      entry.kind === "file"
        ? [
            {
              name: base,
              bytes: entry.bytes,
              mode: entry.mode,
              mtime: entry.mtime,
            },
          ]
        : [...container.files.entries()]
            .filter(([name]) => name === path || name.startsWith(`${path}/`))
            .map(([name, item]) => ({
              name: posix.join(base, posix.relative(path, name)),
              bytes: item.kind === "file" ? item.bytes : undefined,
              mode: item.mode,
              mtime: item.mtime,
              directory: item.kind === "dir",
            }));
    reply.response.writeHead(200, {
      ...reply.headers,
      "content-type": "application/x-tar",
      "x-docker-container-path-stat": stat,
    });
    reply.response.end(makeTar(entries));
  }

  #archiveIn(
    container: FakeContainer,
    query: URLSearchParams,
    raw: Buffer,
    reply: Reply
  ) {
    const path = posix.normalize(query.get("path") ?? "");
    if (container.files.get(path)?.kind !== "dir") {
      reply.json(404, {
        message: `Could not find the file ${path} in container ${container.name}`,
      });
      return;
    }
    if (!this.#writable(container, path)) {
      reply.json(403, { message: "container rootfs is marked read-only" });
      return;
    }
    for (const item of readTar(raw)) {
      const at = posix.join(path, item.name).replace(/\/$/u, "");
      if (item.directory) {
        this.#ensureParents(container, at);
        container.files.set(at, {
          kind: "dir",
          mode: item.mode,
          mtime: Date.now(),
        });
        continue;
      }
      const problem = this.#writeFile(container, at, item.bytes);
      if (problem) {
        reply.json(403, { message: problem });
        return;
      }
    }
    reply.empty(200);
  }
}

export async function startFakeDockerEngine(port = 0) {
  return await new FakeDockerEngine().start(port);
}
