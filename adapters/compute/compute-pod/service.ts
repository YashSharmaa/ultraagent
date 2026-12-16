/**
 * A runner's own service (decisions HX30, HX33 to HX36), on the browser service's pattern: one
 * process on each runner owns its engine, and every agent copy reaches it through the `compute-pod`
 * adapter. It serves a `ComputeRunner` it is handed, built by the runner's composition root
 * (`compose/compute-service.ts`), so this adapter never imports another.
 *
 * What it adds to the engine:
 * - **Admission at every status** (HX34, SR2): machines are admitted by the runner's memory and
 *   machine count, and past them a claim waits with a place in line instead of being refused.
 * - **Placement** (HX35): with a fleet named, it refuses a machine whose name ranks it below second.
 * - **The dead-man switch's clock** (HX33): the engine's round on a timer, which stops idle machines
 *   and removes overdue and orphaned ones, with nobody else needing to be there.
 * - **The project's data path** (SR9): a copy restored host-side into a new machine, and a frozen
 *   copy sealed and stored, both through the vault it is handed; with none, projects are refused.
 * - **Accounting** (HX36): every answer about a machine says what it held since the last report.
 *
 * Only `/internal/compute/*`, and only with the shared secret, compared in constant time and never
 * logged. Nothing here logs a request, a command, a path or a byte of output.
 */
import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import {
  MachineFileTooLargeError,
  MachineGoneError,
  MachineQueuedError,
  MachineRefusedError,
  ProjectGenerationError,
  ProjectUnavailableError,
  execRequestSchema,
  isMachineName,
  isPinnedTemplate,
  jobIdSchema,
  jobRequestSchema,
  machinePathSchema,
  machineSpecSchema,
} from "@core/ports/compute";
import type {
  ComputeRunner,
  ExecProcess,
  Machine,
  MachineHolding,
  MachineRank,
  MachineSpec,
  ProjectVault,
  RunnerSweep,
} from "@core/ports/compute";
import { placedOn } from "./placement";
import {
  controlFrame,
  drainPath,
  errorToWire,
  batchSchema,
  execCallSchema,
  execPath,
  frameStderr,
  frameStdout,
  healthPath,
  maxCallBytes,
  maxExecCallBytes,
  maxFileBytes,
  packFrame,
  readCallSchema,
  readPath,
  rpcPath,
  rpcRequestSchema,
  secretHeader,
  writePath,
} from "./wire";
import type { Control, RpcMethod, RpcRequest, WireUsage } from "./wire";

const callMs = 120_000;
const mib = 1024 * 1024;

export interface ComputeServiceOptions {
  readonly runner: ComputeRunner;
  readonly secret: string;
  readonly host?: string | undefined;
  readonly listenPort?: number | undefined;
  /** What this runner holds at once (HX34): memory for machines, and how many. */
  readonly capacity: { readonly memoryMb: number; readonly machines: number };
  /** How long a claim waits for a slot inside one call before it is told its place. */
  readonly admissionWaitMs?: number | undefined;
  /** How long a place in line is kept for a claim that asks again. */
  readonly holdPlaceMs?: number | undefined;
  /** How often the dead-man switch's round runs. */
  readonly superviseEveryMs?: number | undefined;
  /** This runner's tag and the fleet's, so a claim that is not its own is refused (HX35). */
  readonly placement?:
    | { readonly self: string; readonly fleet: readonly string[] }
    | undefined;
  /** Seals and stores projects. Without one, a project is refused rather than kept unsealed. */
  readonly vault?: ProjectVault | undefined;
  /** The runner's node type, which `decideMachine` sizes machines for (`gp-8-32`, `dev-vm`). */
  readonly node?: string | undefined;
  readonly now?: (() => number) | undefined;
}

export interface ComputeService {
  readonly url: string;
  /** Take no new machine, and leave every one there is alone. */
  drain(): void;
  close(): Promise<void>;
  /** One round of the dead-man switch, now. */
  supervise(): Promise<RunnerSweep>;
}

function secretMatches(given: string | string[] | undefined, secret: Buffer) {
  const parsed = z.string().safeParse(given);
  if (!parsed.success) return false;
  const bytes = Buffer.from(parsed.data);
  return bytes.length === secret.length && timingSafeEqual(bytes, secret);
}

async function bodyOf(request: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = z.instanceof(Buffer).parse(chunk);
    size += buffer.length;
    if (size > limit) throw new MachineFileTooLargeError();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function ctlOf(
  market: string,
  deadlineAt: number | undefined,
  signal: AbortSignal = AbortSignal.timeout(callMs)
): Ctl {
  return { market, signal, deadlineAt };
}

/** Writes and waits when the far end is behind, so a slow reader never fills this process. */
async function send(response: ServerResponse, bytes: Uint8Array) {
  if (response.destroyed) return;
  if (!response.write(bytes)) {
    await new Promise<void>((resolve) => {
      response.once("drain", resolve);
      response.once("close", resolve);
    });
  }
}

function answer(response: ServerResponse, status: number, body: string) {
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  response.end(body);
}

async function collect(source: AsyncIterable<Uint8Array>, limit: number) {
  const parts: Uint8Array[] = [];
  let total = 0;
  for await (const part of source) {
    total += part.byteLength;
    if (total > limit) return undefined;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** One machine's held time, as reported so far. */
interface Billing {
  billedUntil: number;
  stoppedAt: number | undefined;
  readonly cpus: number;
  readonly memoryGb: number;
}

/** A claim waiting for a slot. Its place holds while it keeps asking. */
interface Waiter {
  readonly name: string;
  readonly memoryMb: number;
  /** A scheduled claim waits behind every interactive one (F75). */
  readonly rank: MachineRank;
  readonly firstAt: number;
  lastAt: number;
}

const removeOptionsSchema = z.strictObject({
  force: z.boolean().optional(),
  recursive: z.boolean().optional(),
});
const saveOptionsSchema = z.strictObject({
  expectGeneration: z.number().int().min(0),
});
const machineIdSchema = z.string().min(1).max(200);

/** The calls whose first argument is a machine's id. */
const aboutAMachine: ReadonlySet<RpcMethod> = new Set([
  "remove",
  "suspend",
  "destroy",
  "saveProject",
  "submit",
  "job",
  "cancel",
  "write",
]);

export async function serveComputeRunner(
  options: ComputeServiceOptions
): Promise<ComputeService> {
  const secret = Buffer.from(options.secret);
  if (secret.length < 32) {
    throw new PortError(
      "compute.pod_secret_short",
      "The machine service's secret has to be at least 32 characters."
    );
  }
  const { runner, vault } = options;
  const now = options.now ?? Date.now;
  const admissionWaitMs = options.admissionWaitMs ?? 20_000;
  const holdPlaceMs = options.holdPlaceMs ?? 60_000;
  let draining = false;

  const billing = new Map<string, Billing>();
  const generations = new Map<string, number>();
  const processes = new Map<string, ExecProcess>();
  const line: Waiter[] = [];
  const reserved = new Map<string, number>();
  let wakeWaiters: (() => void)[] = [];
  let holdingsCache:
    | { readonly at: number; readonly rows: readonly MachineHolding[] }
    | undefined;

  const wake = () => {
    const waiting = wakeWaiters;
    wakeWaiters = [];
    for (const resolve of waiting) resolve();
  };

  const holdings = async (ctl: Ctl) => {
    if (holdingsCache && now() - holdingsCache.at < 1000)
      return holdingsCache.rows;
    const rows = await runner.holdings(ctl);
    holdingsCache = { at: now(), rows };
    return rows;
  };

  // Accounting ----------------------------------------------------------------------------

  const startBilling = (
    machine: Pick<Machine, "id" | "limits" | "fresh" | "createdAt">
  ) => {
    if (billing.has(machine.id)) return;
    billing.set(machine.id, {
      // A machine first seen here bills from now: what it held before was not this service's to say.
      billedUntil: machine.fresh ? machine.createdAt : now(),
      stoppedAt: undefined,
      cpus: machine.limits.cpus,
      memoryGb: machine.limits.memoryMb / 1024,
    });
  };

  /** What a machine held since its last report, closed at a stop the dead-man switch made. */
  const usageOf = (id: string): WireUsage | undefined => {
    const entry = billing.get(id);
    if (!entry) return undefined;
    const end = entry.stoppedAt ?? now();
    const startedAt = entry.billedUntil;
    const seconds = Math.max(0, end - startedAt) / 1000;
    entry.billedUntil = now();
    entry.stoppedAt = undefined;
    return {
      cpuSeconds: entry.cpus * seconds,
      memoryGbSeconds: entry.memoryGb * seconds,
      startedAt,
      endedAt: end,
    };
  };

  /** The billing of a machine this process has not met yet, from the engine's own labels. */
  const knowBilling = async (id: string, ctl: Ctl) => {
    if (billing.has(id)) return;
    const row = (await holdings(ctl)).find((item) => item.id === id);
    if (!row) return;
    startBilling({
      id,
      limits: row.limits,
      fresh: false,
      createdAt: row.createdAt,
    });
  };

  // Admission -----------------------------------------------------------------------------

  const fits = async (memoryMb: number, ctl: Ctl) => {
    const rows = (await holdings(ctl)).filter(
      (row) => row.state === "running" || row.state === "paused"
    );
    const heldMb =
      rows.reduce((sum, row) => sum + row.limits.memoryMb, 0) +
      [...reserved.values()].reduce((sum, value) => sum + value, 0);
    const heldCount = rows.length + reserved.size;
    return (
      heldMb + memoryMb <= options.capacity.memoryMb &&
      heldCount + 1 <= options.capacity.machines
    );
  };

  const prune = () => {
    for (let index = line.length - 1; index >= 0; index -= 1) {
      const waiter = line[index];
      if (waiter && now() - waiter.lastAt > holdPlaceMs) line.splice(index, 1);
    }
  };

  /** Waits its turn and a slot, and says how long that took, or throws its place in line. */
  const admit = async (
    name: string,
    memoryMb: number,
    ctl: Ctl,
    rank: MachineRank = "interactive"
  ) => {
    // A claim the whole runner could never hold is refused, never put in a line it cannot leave,
    // where it would also hold up every claim behind it.
    if (memoryMb > options.capacity.memoryMb || options.capacity.machines < 1) {
      throw new MachineRefusedError("limits_too_high");
    }
    prune();
    let waiter = line.find((item) => item.name === name);
    if (!waiter) {
      waiter = { name, memoryMb, rank, firstAt: now(), lastAt: now() };
      // Two lines in one: an interactive claim goes in after the last interactive one, ahead of
      // every scheduled claim, and a scheduled one at the end (F75, SR17).
      const behind =
        rank === "scheduled"
          ? line.length
          : line.findIndex((item) => item.rank === "scheduled");
      line.splice(behind === -1 ? line.length : behind, 0, waiter);
    }
    // Waiting is on the wall clock, whatever clock the bills are kept on.
    const until = Math.min(
      Date.now() + admissionWaitMs,
      ctl.deadlineAt ?? Number.POSITIVE_INFINITY
    );
    /* oxlint-disable eslint/no-await-in-loop -- A claim in line looks again only after its last look. */
    for (;;) {
      waiter.lastAt = now();
      if (line[0] === waiter && (await fits(memoryMb, ctl))) {
        line.shift();
        reserved.set(name, memoryMb);
        holdingsCache = undefined;
        return now() - waiter.firstAt;
      }
      if (Date.now() >= until || ctl.signal.aborted) {
        throw new MachineQueuedError(
          Math.max(1, line.indexOf(waiter) + 1),
          now() - waiter.firstAt
        );
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(
          resolve,
          Math.min(500, Math.max(1, until - Date.now()))
        );
        wakeWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
      holdingsCache = undefined;
    }
    /* oxlint-enable eslint/no-await-in-loop */
  };

  // The calls ----------------------------------------------------------------------------

  const ensure = async (spec: MachineSpec, ctl: Ctl): Promise<Machine> => {
    if (draining) throw new MachineRefusedError("draining");
    if (
      options.placement &&
      !placedOn(spec.name, options.placement.self, options.placement.fleet)
    ) {
      throw new MachineRefusedError("misplaced");
    }
    // One that exists comes back as it is, holding the slot it has (HX22).
    const existing = await runner.find(spec.name, ctl);
    if (existing) {
      startBilling(existing);
      return existing;
    }
    const project = spec.project;
    if (
      project?.snapshot !== undefined &&
      (vault === undefined || project.openWith === undefined)
    ) {
      throw new ProjectUnavailableError(vault ? "unopened" : "no_store");
    }
    const queuedMs = await admit(
      spec.name,
      spec.limits.memoryMb,
      ctl,
      spec.rank
    );
    try {
      // What opens a copy never reaches the engine, its labels or anything it keeps.
      const machine = await runner.ensure(
        {
          ...spec,
          project: project && {
            id: project.id,
            generation: project.generation,
            sealTo: project.sealTo,
          },
        },
        ctl
      );
      startBilling(machine);
      if (!machine.fresh || !project) return { ...machine, queuedMs };
      let restoreMs: number | undefined;
      if (
        project.snapshot !== undefined &&
        vault &&
        project.openWith !== undefined
      ) {
        const startedAt = now();
        try {
          const plain = await vault.open({
            project: project.id,
            snapshot: project.snapshot,
            openWith: project.openWith,
            sha256: project.snapshotSha256,
            signal: ctl.signal,
          });
          const tar = await collect(plain, spec.limits.diskMb * mib);
          if (!tar) throw new ProjectUnavailableError("no_copy");
          await runner.importWorkspace(machine.id, tar, ctl);
          restoreMs = now() - startedAt;
        } catch (cause) {
          // A machine that could not take its project back never starts empty in its place.
          await runner.destroy(machine.id, ctl).catch(() => undefined);
          billing.delete(machine.id);
          throw cause instanceof PortError
            ? cause
            : new ProjectUnavailableError("unopened");
        }
      }
      return {
        ...machine,
        queuedMs,
        project: {
          id: project.id,
          generation: project.generation,
          restored: restoreMs !== undefined,
          restoreMs,
        },
      };
    } finally {
      reserved.delete(spec.name);
      holdingsCache = undefined;
      wake();
    }
  };

  const saveProject = async (
    machine: string,
    expectGeneration: number,
    ctl: Ctl
  ) => {
    if (!vault) throw new ProjectUnavailableError("no_store");
    holdingsCache = undefined;
    const row = (await holdings(ctl)).find((item) => item.id === machine);
    if (!row) throw new MachineGoneError();
    if (row.project === undefined || row.sealTo === undefined) {
      throw new ProjectUnavailableError("no_project");
    }
    const current = generations.get(machine) ?? row.generation ?? 0;
    if (expectGeneration !== current) {
      throw new ProjectGenerationError(expectGeneration, current);
    }
    // A quiet copy: the machine is frozen while it is read, so no file is caught half-written (S1).
    let froze = false;
    if (row.state === "running") {
      froze = await runner
        .suspend(machine, ctl)
        .then(() => true)
        .catch(() => false);
    }
    try {
      const sealed = await vault.seal({
        project: row.project,
        generation: current + 1,
        sealTo: row.sealTo,
        tar: await runner.exportWorkspace(machine, ctl),
        signal: ctl.signal,
      });
      generations.set(machine, current + 1);
      return {
        generation: current + 1,
        snapshot: sealed.snapshot,
        bytes: sealed.bytes,
        sha256: sealed.sha256,
      };
    } finally {
      if (froze) await runner.wake(machine, ctl).catch(() => undefined);
    }
  };

  /** The call, and the machine it is about, so its answer can carry that machine's usage. */
  const call = async (
    request: RpcRequest,
    ctl: Ctl
  ): Promise<{
    readonly value: unknown;
    readonly machine?: string | undefined;
  }> => {
    const [first, second] = request.args;
    switch (request.method) {
      case "capabilities": {
        const capabilities = await runner.capabilities(ctl);
        return {
          value: {
            ...capabilities,
            projects: vault !== undefined,
            node: options.node,
          },
        };
      }
      case "ensure": {
        const spec = machineSpecSchema.safeParse(first);
        if (!spec.success) throw new MachineRefusedError("spec_invalid");
        const machine = await ensure(spec.data, ctl);
        return { value: machine, machine: machine.id };
      }
      case "find": {
        const name = z.string().parse(first);
        if (!isMachineName(name)) return { value: null };
        const machine = await runner.find(name, ctl);
        if (machine) startBilling(machine);
        return { value: machine ?? null, machine: machine?.id };
      }
      case "remove": {
        const machine = machineIdSchema.parse(first);
        const path = machinePathSchema.parse(second);
        await runner.remove(
          machine,
          path,
          removeOptionsSchema.parse(request.args[2] ?? {}),
          ctl
        );
        return { value: null, machine };
      }
      case "suspend": {
        const machine = machineIdSchema.parse(first);
        await runner.suspend(machine, ctl);
        return { value: null, machine };
      }
      case "destroy": {
        const machine = machineIdSchema.parse(first);
        await runner.destroy(machine, ctl);
        holdingsCache = undefined;
        wake();
        return { value: null, machine };
      }
      case "templateExists": {
        const template = z.string().parse(first);
        return {
          value:
            isPinnedTemplate(template) &&
            (await runner.templateExists(template, ctl)),
        };
      }
      case "saveProject": {
        const machine = machineIdSchema.parse(first);
        const { expectGeneration } = saveOptionsSchema.parse(second);
        return {
          value: await saveProject(machine, expectGeneration, ctl),
          machine,
        };
      }
      case "submit": {
        const machine = machineIdSchema.parse(first);
        return {
          value: await runner.submit(
            machine,
            jobRequestSchema.parse(second),
            ctl
          ),
          machine,
        };
      }
      case "job": {
        const machine = machineIdSchema.parse(first);
        return {
          value: await runner.job(machine, jobIdSchema.parse(second), ctl),
          machine,
        };
      }
      case "cancel": {
        const machine = machineIdSchema.parse(first);
        return {
          value: await runner.cancel(machine, jobIdSchema.parse(second), ctl),
          machine,
        };
      }
      case "list":
        return { value: await runner.list(ctl) };
      case "health": {
        const health = await runner.health(ctl);
        const rows = (await holdings(ctl)).filter(
          (row) => row.state === "running" || row.state === "paused"
        );
        return {
          value: {
            ...health,
            slots: {
              total: options.capacity.machines,
              free: Math.max(
                0,
                options.capacity.machines - rows.length - reserved.size
              ),
            },
            queued: line.length,
          },
        };
      }
      case "kill": {
        await processes.get(z.string().parse(first))?.kill();
        return { value: null };
      }
      case "write": {
        const machine = machineIdSchema.parse(first);
        const files = batchSchema.parse(second).map((file) => ({
          path: machinePathSchema.parse(file.path),
          content: new Uint8Array(Buffer.from(file.data, "base64")),
        }));
        await runner.write(machine, files, ctl);
        return { value: null, machine };
      }
    }
    throw new PortError("compute.pod_unknown", "No such call.");
  };

  const streamExec = async (raw: Buffer, response: ServerResponse) => {
    const parsed = execCallSchema.parse(JSON.parse(raw.toString("utf8")));
    const request = execRequestSchema.parse({
      ...parsed.request,
      stdin:
        parsed.request.stdin === undefined
          ? undefined
          : new Uint8Array(Buffer.from(parsed.request.stdin, "base64")),
    });
    // A command lives by its own timeout, not by this connection: an agent copy going away
    // mid-command does not kill it, and only a kill does.
    const ctl = ctlOf(
      parsed.market,
      parsed.deadlineAt,
      new AbortController().signal
    );
    await knowBilling(parsed.machine, ctl);
    response.writeHead(200, {
      "content-type": "application/octet-stream",
      "cache-control": "no-store",
    });
    const end = async (control: Control) => {
      await send(response, controlFrame(control));
      response.end();
    };
    let running: ExecProcess;
    try {
      running = await runner.exec(parsed.machine, request, ctl);
    } catch (error) {
      await end({
        type: "failed",
        error: errorToWire(error),
        usage: usageOf(parsed.machine),
      });
      return;
    }
    processes.set(running.id, running);
    try {
      await send(response, controlFrame({ type: "started", id: running.id }));
      const pump = async (source: AsyncIterable<Uint8Array>, kind: number) => {
        // Each frame waits for the far end to take the one before it.
        for await (const bytes of source) {
          await send(response, packFrame(kind, bytes));
        }
      };
      await Promise.all([
        pump(running.stdout, frameStdout),
        pump(running.stderr, frameStderr),
      ]);
      const result = await running.wait();
      await end({ type: "ended", result, usage: usageOf(parsed.machine) });
    } catch (error) {
      await end({
        type: "failed",
        error: errorToWire(error),
        usage: usageOf(parsed.machine),
      });
    } finally {
      processes.delete(running.id);
    }
  };

  const streamRead = async (raw: Buffer, response: ServerResponse) => {
    const parsed = readCallSchema.parse(JSON.parse(raw.toString("utf8")));
    const path = machinePathSchema.parse(parsed.path);
    const ctl = ctlOf(parsed.market, parsed.deadlineAt);
    await knowBilling(parsed.machine, ctl);
    response.writeHead(200, {
      "content-type": "application/octet-stream",
      "cache-control": "no-store",
    });
    const end = async (control: Control) => {
      await send(response, controlFrame(control));
      response.end();
    };
    try {
      const bytes = await runner.read(parsed.machine, path, ctl);
      if (bytes === null) {
        await end({ type: "missing", usage: usageOf(parsed.machine) });
        return;
      }
      for await (const chunk of bytes)
        await send(response, packFrame(frameStdout, chunk));
      await end({ type: "done", usage: usageOf(parsed.machine) });
    } catch (error) {
      await end({
        type: "failed",
        error: errorToWire(error),
        usage: usageOf(parsed.machine),
      });
    }
  };

  const writeFile = async (url: URL, request: IncomingMessage) => {
    const machine = machineIdSchema.parse(url.searchParams.get("machine"));
    const path = machinePathSchema.parse(url.searchParams.get("path"));
    const market = z
      .string()
      .min(1)
      .max(64)
      .parse(url.searchParams.get("market"));
    const ctl = ctlOf(market, undefined);
    await knowBilling(machine, ctl);
    try {
      const content = await bodyOf(request, maxFileBytes);
      await runner.write(
        machine,
        [{ path, content: new Uint8Array(content) }],
        ctl
      );
      return { ok: true as const, value: null, usage: usageOf(machine) };
    } catch (error) {
      return {
        ok: false as const,
        error: errorToWire(error),
        usage: usageOf(machine),
      };
    }
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://compute");
    const path = url.pathname;
    // Anything not ours, and anything without the secret, gets the same 404 as the network gives.
    if (
      !path.startsWith("/internal/compute/") ||
      !secretMatches(request.headers[secretHeader], secret)
    ) {
      answer(response, 404, JSON.stringify({ ok: false }));
      return;
    }
    if (path === healthPath && request.method === "GET") {
      const ctl = ctlOf("none", undefined);
      try {
        const { value } = await call(
          { method: "health", args: [], market: "none" },
          ctl
        );
        answer(response, 200, JSON.stringify({ ok: true, draining, value }));
      } catch (error) {
        answer(
          response,
          200,
          JSON.stringify({ ok: false, error: errorToWire(error) })
        );
      }
      return;
    }
    if (path === drainPath && request.method === "POST") {
      service.drain();
      answer(response, 200, JSON.stringify({ ok: true, value: null }));
      return;
    }
    if (path === execPath && request.method === "POST") {
      await streamExec(await bodyOf(request, maxExecCallBytes), response);
      return;
    }
    if (path === readPath && request.method === "POST") {
      await streamRead(await bodyOf(request, maxCallBytes), response);
      return;
    }
    if (path === writePath && request.method === "POST") {
      answer(response, 200, JSON.stringify(await writeFile(url, request)));
      return;
    }
    if (path === rpcPath && request.method === "POST") {
      let machine: string | undefined;
      try {
        const parsed = rpcRequestSchema.parse(
          JSON.parse((await bodyOf(request, maxExecCallBytes)).toString("utf8"))
        );
        const ctl = ctlOf(parsed.market, parsed.deadlineAt);
        // The calls whose first argument is a machine, so their answer says what it held.
        const named = machineIdSchema.safeParse(parsed.args[0]);
        if (named.success && aboutAMachine.has(parsed.method)) {
          machine = named.data;
          await knowBilling(named.data, ctl);
        }
        const result = await call(parsed, ctl);
        machine = result.machine ?? machine;
        answer(
          response,
          200,
          JSON.stringify({
            ok: true,
            value: result.value,
            usage: machine === undefined ? undefined : usageOf(machine),
          })
        );
        if (parsed.method === "destroy" && machine !== undefined)
          billing.delete(machine);
      } catch (error) {
        const usage = machine === undefined ? undefined : usageOf(machine);
        if (error instanceof MachineGoneError && machine !== undefined)
          billing.delete(machine);
        answer(
          response,
          200,
          JSON.stringify({ ok: false, error: errorToWire(error), usage })
        );
      }
      return;
    }
    answer(response, 404, JSON.stringify({ ok: false }));
  };

  const server: Server = createServer((request, response) => {
    void handle(request, response).catch((cause: unknown) => {
      if (response.headersSent) response.end();
      else
        answer(
          response,
          200,
          JSON.stringify({ ok: false, error: errorToWire(cause) })
        );
    });
  });
  server.keepAliveTimeout = 65_000;
  // A command can run for as long as its machine lives, so a quiet stream is not a dead one.
  server.requestTimeout = 0;
  await new Promise<void>((resolve) => {
    server.listen(
      options.listenPort ?? 0,
      options.host ?? "127.0.0.1",
      resolve
    );
  });
  const listening = z.object({ port: z.number() }).parse(server.address()).port;

  /** One round: the engine's dead-man switch, and the bills of what it stopped closed at the stop. */
  const supervise = async () => {
    const sweep = await runner.supervise(ctlOf("none", undefined));
    for (const ended of sweep.ended) {
      const entry = billing.get(ended.id);
      if (entry) entry.stoppedAt = ended.at;
    }
    if (sweep.ended.length > 0) {
      holdingsCache = undefined;
      wake();
    }
    return sweep;
  };
  let supervising = false;
  const timer = setInterval(() => {
    if (supervising) return;
    supervising = true;
    void supervise()
      .catch(() => undefined)
      .finally(() => {
        supervising = false;
      });
  }, options.superviseEveryMs ?? 15_000);
  timer.unref();

  const service: ComputeService = {
    url: `http://${options.host ?? "127.0.0.1"}:${String(listening)}`,
    drain() {
      draining = true;
    },
    async close() {
      clearInterval(timer);
      draining = true;
      wake();
      // Machines are left as they are: their deadline and the next service's round keep them honest.
      await new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      });
    },
    supervise,
  };
  return service;
}
