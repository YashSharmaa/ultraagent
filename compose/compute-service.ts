/**
 * A runner's own service (decisions HX30, HX33 to HX36): the runner's engine (`compute-runner`),
 * served to the agent copies by the `compute-pod` adapter's service, on the browser service's
 * pattern. It runs on the runner itself, a droplet in the cell or the founders' local VM, and is the
 * one process that holds the engine's socket, which is root on that host. It holds no app-database
 * credential and no personal data (SR12): what it knows of each machine is the engine's own labels.
 *
 * It answers only `/internal/compute/*` with the shared secret and logs no request. On SIGTERM it
 * stops listening and leaves every machine as it is: each ends by itself at its deadline, and the
 * next service's dead-man round (HX33) stops the idle ones, so a deploy never kills a running job.
 *
 * The same code reaches Docker on a droplet, Podman's compatible API in a local VM, or the fake
 * engine in a test, with nothing changed but `COMPUTE_ENGINE_HOST`.
 */
import { mkdirSync } from "node:fs";
import { request as httpRequest } from "node:http";
import type { IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { z } from "zod";
import type { ComputePort, ProjectVault } from "@core/ports/compute";
import { computePodDefinition } from "@adapters/compute/compute-pod/definition";
import {
  runnerTagOf,
  runnersFrom,
} from "@adapters/compute/compute-pod/placement";
import { serveComputeRunner } from "@adapters/compute/compute-pod/service";
import type { ComputeService } from "@adapters/compute/compute-pod/service";
import { s3CompatibleDefinition } from "@adapters/blob/s3-compatible/definition";
import { computeRunnerDefinition } from "@adapters/compute/compute-runner/definition";
import { EngineError } from "@adapters/compute/compute-runner/engine";
import type { EngineUpgrade } from "@adapters/compute/compute-runner/engine";
import { createRunnerPort } from "@adapters/compute/compute-runner/port";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { blobSealedObjects, createProjectVault } from "./project-vault";

const noBody: ReadonlySet<number> = new Set([204, 205, 304]);
const sendableBody = z.union([z.string(), z.instanceof(Uint8Array)]);

/** What a runner holds at once when the deployment does not say: the founders' 8 GiB local VM. */
const defaultMemoryMb = 6144;
const defaultMachines = 4;

/**
 * `fetch` over an engine's own socket (`unix:///run/docker.sock`), on Node's own client: the
 * engine's address in a URL is only ever `http://engine`. A TCP engine gets the process's `fetch`.
 */
function engineFetchFor(host: string): typeof fetch {
  if (!host.startsWith("unix://")) return fetch;
  const socketPath = host.slice("unix://".length);
  return (input, init) =>
    new Promise((resolve, reject) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const outgoing = httpRequest(
        {
          socketPath,
          method: init?.method ?? "GET",
          path: `${url.pathname}${url.search}`,
          headers: {
            ...Object.fromEntries(new Headers(init?.headers)),
            host: "engine",
          },
          signal: init?.signal ?? undefined,
        },
        (incoming) => {
          const status = incoming.statusCode ?? 502;
          const headers = new Headers();
          for (const [name, value] of Object.entries(incoming.headers)) {
            for (const item of [value ?? []].flat()) headers.append(name, item);
          }
          // SAFETY: Node's web stream and the global one are the same class at runtime.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Two lib types for one class.
          const body = Readable.toWeb(incoming) as ReadableStream;
          resolve(
            new Response(noBody.has(status) ? null : body, { status, headers })
          );
        }
      );
      outgoing.on("error", reject);
      const body = sendableBody.safeParse(init?.body);
      if (body.success) {
        outgoing.end(body.data);
        return;
      }
      outgoing.end();
    });
}

/** Where an engine listens: its socket, or a loopback host and port. */
function addressOf(host: string) {
  if (host.startsWith("unix://"))
    return { socketPath: host.slice("unix://".length) };
  const url = new URL(host.replace(/^tcp:\/\//u, "http://"));
  return { host: url.hostname, port: Number(url.port) };
}

/** A socket's bytes as they come, from what came with the upgrade's answer to its end. */
async function* socketBytes(
  head: Buffer,
  socket: Socket
): AsyncGenerator<Uint8Array> {
  if (head.byteLength > 0) yield new Uint8Array(head);
  for await (const chunk of socket) {
    yield new Uint8Array(z.instanceof(Buffer).parse(chunk));
  }
}

/** A body's bytes as they come, for an engine that answers an upgrade without upgrading. */
async function* messageBytes(
  message: IncomingMessage
): AsyncGenerator<Uint8Array> {
  for await (const chunk of message) {
    yield new Uint8Array(z.instanceof(Buffer).parse(chunk));
  }
}

/**
 * An exec start upgraded to a raw connection, as `docker exec -i` makes one: the request, then the
 * command's stdin on the same connection, half-closed so the command reads its end, then its
 * output until the engine closes. Only a command with stdin comes this way.
 */
export function engineUpgradeFor(host: string): EngineUpgrade {
  return ({ path, body, stdin, signal }) =>
    new Promise((resolve, reject) => {
      const outgoing = httpRequest({
        ...addressOf(host),
        method: "POST",
        path,
        headers: {
          host: "engine",
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(body)),
          connection: "Upgrade",
          upgrade: "tcp",
        },
        signal,
      });
      outgoing.on("upgrade", (_answer, socket: Socket, head: Buffer) => {
        socket.end(stdin);
        resolve(socketBytes(head, socket));
      });
      outgoing.on("response", (answer) => {
        // An engine that streams without upgrading is still a start; anything else refused it.
        if (answer.statusCode === 200) {
          resolve(messageBytes(answer));
          return;
        }
        answer.resume();
        reject(new EngineError(answer.statusCode ?? 502, "a command's start"));
      });
      outgoing.on("error", reject);
      outgoing.end(body);
    });
}

function numberFrom(name: string, fallback: number) {
  const value = Number(readEnvironmentVariable(name) ?? fallback);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** The most one sealed copy may be while the bucket is read whole (HX-D's streaming store replaces it). */
const maxSealedBytes = 512 * 1024 * 1024;

/**
 * The runner's own vault for projects (HX24, HX-D's `createProjectVault`), when it is given a
 * bucket of its own: `COMPUTE_SNAPSHOT_S3_*`, never the app's, so a runner can write sealed copies
 * and read nothing of anyone's attachments (SR10, SR12, SR26). Without one, projects are refused.
 */
function vaultFromEnvironment() {
  const env = Object.fromEntries(
    s3CompatibleDefinition.requiredEnv.map((name) => [
      name,
      readEnvironmentVariable(
        name.replace(/^BLOB_S3_/u, "COMPUTE_SNAPSHOT_S3_")
      ),
    ])
  );
  if (!s3CompatibleDefinition.availability(env).available) return undefined;
  const store = s3CompatibleDefinition.create({
    env,
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "none" }),
  });
  const spoolDir =
    readEnvironmentVariable("COMPUTE_SPOOL_DIR") ??
    join(tmpdir(), "compute-spool");
  mkdirSync(spoolDir, { recursive: true, mode: 0o700 });
  return createProjectVault({
    objects: blobSealedObjects(
      store,
      (signal) => ({ market: "none", signal }),
      maxSealedBytes
    ),
    spoolDir,
    now: Date.now,
  });
}

/** An agent copy's way to a runner, for a script that stands in for one. */
export function computePodClient(url: string, secret: string): ComputePort {
  return computePodDefinition.create({
    env: { COMPUTE_POD_URL: url, COMPUTE_POD_SECRET: secret },
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "none" }),
  });
}

export async function startComputeService(
  options: {
    /** Seals and stores projects (HX24, HX-D). Without one, every project is refused. */
    readonly vault?: ProjectVault | undefined;
    /**
     * How often its dead-man round runs. One runner has one service; a test or a lane that starts
     * a service of its own beside others on one shared engine (the founders' local runner) sets it
     * past its own run, since each service sees only its own use and would end the others' machines
     * as idle.
     */
    readonly superviseEveryMs?: number | undefined;
  } = {}
): Promise<{
  readonly service: ComputeService;
  readonly stop: () => Promise<void>;
}> {
  const secret = readEnvironmentVariable("COMPUTE_POD_SECRET");
  const engineHost = readEnvironmentVariable("COMPUTE_ENGINE_HOST");
  if (!secret || !engineHost) {
    throw new Error(
      "The machine service needs COMPUTE_POD_SECRET and COMPUTE_ENGINE_HOST."
    );
  }
  const env = {
    COMPUTE_ENGINE_HOST: engineHost,
    COMPUTE_RUNNER_RUNTIME: readEnvironmentVariable("COMPUTE_RUNNER_RUNTIME"),
  };
  const usable = computeRunnerDefinition.availability(env);
  if (!usable.available) {
    throw new Error(
      `The machine service cannot use ${usable.missingEnv.join(", ")}: an engine is its own socket or a loopback port.`
    );
  }
  const runner = createRunnerPort(
    { env, fetch: engineFetchFor(engineHost), now: Date.now },
    { upgrade: engineUpgradeFor(engineHost) }
  );
  // A fleet (HX35): the runners' addresses as the agents have them, and this one's own.
  const fleet = runnersFrom(readEnvironmentVariable("COMPUTE_FLEET") ?? "");
  const self = readEnvironmentVariable("COMPUTE_SELF_URL");
  const service = await serveComputeRunner({
    runner,
    secret,
    vault: options.vault ?? vaultFromEnvironment(),
    node: readEnvironmentVariable("COMPUTE_RUNNER_NODE"),
    capacity: {
      memoryMb: numberFrom("COMPUTE_RUNNER_MEMORY_MB", defaultMemoryMb),
      machines: numberFrom("COMPUTE_RUNNER_MACHINES", defaultMachines),
    },
    placement:
      fleet.length > 0 && self
        ? { self: runnerTagOf(self), fleet: fleet.map((member) => member.tag) }
        : undefined,
    host: readEnvironmentVariable("COMPUTE_SERVICE_HOST") ?? "0.0.0.0",
    listenPort: numberFrom("COMPUTE_SERVICE_PORT", 3300),
    superviseEveryMs: options.superviseEveryMs,
  });
  return {
    service,
    stop: async () => {
      service.drain();
      await service.close();
    },
  };
}
