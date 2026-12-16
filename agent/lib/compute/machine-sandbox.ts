/**
 * The code agent's sandbox: a real Linux machine on a gVisor runner in the cell, through the gated
 * `compute` port (decisions AD11, HX30, HX32). Written from eve's own Docker binding, with the
 * port in place of the `docker` CLI: a command is a `bash -lc` script whose tree can be killed, a
 * read that finds nothing is `null`, and a session's machine is created if absent under a name
 * nobody can work out from the session's id.
 *
 * Where it differs from that binding, on purpose:
 * - `stop()` and `close()` leave every process alone (HX32). eve stops every connection a server
 *   holds as it shuts down, and the binding answers with `docker stop -t 0`, which would kill a
 *   detached job on every deploy. Idle compute is the runner's to end (its dead-man switch, HX33).
 * - `resume()` never wakes or makes a machine: it only asks whether this session's is still there,
 *   so no turn start and no model call ever wakes one.
 * - A template is the image pinned by digest (HX-C) plus the agent's workspace and skill files,
 *   captured at build and written into each new machine, since no runner exists at build time.
 * - Every call passes the gate on the market it is made in, with `codeExecution` on there, so a
 *   kill reaches the next command; what a machine holds lands on the cost ledger (HX36).
 * - Its caps are `decideMachine`'s (HX-D, HX21) for the market and the runner's node; its project
 *   is the conversation's (HX-D's `projectForJob`), put back on the runner and saved through the
 *   compare-and-swap when its session ends; and the app's record of it, which the reaper
 *   reconciles, is written as it is claimed and as it ends.
 *
 * Only `agent/subagents/code-agent/sandbox.ts` opens one (HX1). Every other agent keeps the blob
 * store's sandbox, which has no shell.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import {
  SANDBOX_AGENT_ENV,
  SandboxSessionGoneError,
  SandboxTemplateNotProvisionedError,
  defineSandboxProvider,
} from "eve/sandbox/provider";
import type {
  SandboxConnection,
  SandboxSessionContext,
} from "eve/sandbox/provider";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import {
  codeJobCeilingMs,
  computeThrottlesOn,
  decideMachine,
} from "@core/control-plane/compute-limits";
import type { MachineSize } from "@core/control-plane/compute-limits";
import { ownEntry } from "@core/control-plane/decide";
import { EmptyChainError, PortDeniedError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import {
  MachineGoneError,
  TemplateMissingError,
  isPinnedTemplate,
  machineHome,
  machineSpecSchema,
  machineWorkspace,
} from "@core/ports/compute";
import type {
  ComputePort,
  MachineLimits,
  MachineProject,
} from "@core/ports/compute";
import { db } from "@db";
import {
  noteMachineClaimed,
  noteMachineEnded,
} from "@db/services/compute-projects";
import { readTask } from "@db/services/tasks";
import { recordProjectSave } from "@agent/lib/compute/snapshot";
import type { JobProject } from "@agent/lib/compute/snapshot";
import {
  markMachineStart,
  resumeLostJobs,
  saveProjectAtLatest,
} from "@agent/lib/compute/workspace/watch";
import { currentTrace, logFailure } from "@agent/lib/messaging/trace";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { placeJobStep } from "@agent/lib/orchestration/status";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { subjectHash } from "@shared/identity/subject-hash";

const providerName = "compute-machine";

/**
 * A claim that puts a project's copy back and has not answered in this long is waiting on the
 * store: their card says so, in our own words, rather than nothing (S18, decision PO5).
 */
const storageWaitAfterMs = 4000;
const storageWaitLine = "Waiting on storage to bring your files back.";

/** The most a template's own files may hold: anything bigger belongs in the image (HX-C). */
const maxSeedBytes = 8 * 1024 * 1024;

/** Where a machine says which template's files it holds, so a machine made but never seeded is. */
const seedMarker = `${machineHome}/.compute-seeded`;

/** The command eve sends to find `$HOME` while it seeds skill files. */
const homeProbe = String.raw`printf '%s\n' "$HOME"`;

/** The most a command's stdin may hold: it is read whole before the command starts. */
const maxStdinBytes = 8 * 1024 * 1024;

type SessionAuth = SandboxSessionContext["session"]["auth"];

export interface MachineSandboxOptions {
  /** The machine's image, pinned by digest (HX-C), as it is prepared at build. */
  readonly template: string;
  /**
   * The image a machine starts from, read when it starts, where a runner holds another build than
   * the one prepared (`COMPUTE_TEMPLATE`). Left out, the prepared one.
   */
  readonly templateAtStart?: (() => string) | undefined;
  /** The size `decideMachine` is asked for. Left out, the smallest, 1 CPU and 2 GiB. */
  readonly size?: MachineSize | undefined;
  /**
   * The project this session's machine starts from (HX-D's `projectForJob`, HX-B's
   * `projectOfJob`). Handed back whole, as a `JobProject`, it is also saved when the session ends;
   * as its spec alone, it is only put back. Left out, a machine has only the template's files.
   */
  readonly project?:
    | ((input: {
        readonly sessionId: string;
        readonly auth: SessionAuth;
        readonly market: string;
      }) => Promise<MachineProject | JobProject | undefined>)
    | undefined;
}

function isJobProject(value: MachineProject | JobProject): value is JobProject {
  return "spec" in value;
}

const seedSchema = z.array(
  z.strictObject({ path: z.string(), data: z.base64() })
);

const artifactSchema = z.strictObject({
  version: z.literal(1),
  template: z.string().refine(isPinnedTemplate),
  /** A stable key for the template and its files. */
  key: z.string().min(1),
  /** The workspace and skill files, as gzipped JSON in base64, or none. */
  seed: z.string().nullable(),
});
type MachineArtifact = z.infer<typeof artifactSchema>;

const stateSchema = z.strictObject({
  version: z.literal(1),
  machine: z.string().min(1),
  name: z.string().regex(/^[0-9a-f]{32}$/u),
  market: z.string().min(1),
  taskId: z.string().optional(),
  /** What its save is offered against, when its project can be saved (HX-D's compare-and-swap). */
  project: z
    .strictObject({
      projectId: z.string(),
      /** The project's keyed name and public key, as the machine's spec had them. */
      ref: z.string(),
      sealTo: z.string(),
      baseSnapshotId: z.string().nullable(),
      generation: z.number().int().min(0),
      restored: z.boolean(),
    })
    .optional(),
});
type MachineState = z.infer<typeof stateSchema>;

/**
 * A session's machine name: a keyed hash of its id, so nobody can work one out from the other. Its
 * own purpose, so a machine's name and its project's never match.
 */
export function machineNameOf(sessionId: string) {
  return subjectHash("compute-machine", sessionId);
}

/** Why a machine is refused before any runner is asked: a code, and nothing about the person. */
function refusedClaim(code: string, detail: string) {
  return new PortDeniedError([{ step: "toggle", code, detail }]);
}

/**
 * A machine's caps (HX21, HX-D's `decideMachine`), for the market as it stands and the runner's
 * node. A person's own throttles hold everywhere a market has opened, and their use is not read
 * here yet, so a claim there is refused rather than let through on a guess.
 */
async function capsFor(input: {
  readonly compute: ComputePort;
  readonly ctl: Ctl;
  readonly size: MachineSize | undefined;
  readonly deadlineAt: number | undefined;
  /** When a code job began: it can go on leg after leg up to its status's ceiling (XH2). */
  readonly jobBegan?: number | undefined;
}): Promise<MachineLimits> {
  const world = await productionComposition.world();
  const market = ownEntry(world.plane.markets, input.ctl.market);
  if (!market) {
    throw refusedClaim("compute.market_unknown", "No such market.");
  }
  if (computeThrottlesOn(market)) {
    throw refusedClaim(
      "compute.usage_unread",
      "A person's machine use is not read yet, so a machine opens only where their throttles are off."
    );
  }
  const { node } = await input.compute.capabilities(input.ctl);
  const decision = decideMachine({
    market,
    size: input.size,
    node: node ?? "",
    // Throttles are off here (checked above), so their use decides nothing.
    usage: { machinesOpen: 0, minutesToday: 0 },
    now: Date.now(),
    // A code job's machine is sized for its ceiling, never past the envelope's own wall clock:
    // past it the machine is replaced and the job picked up from its last copy (XH2, HX165).
    deadlineAt:
      input.deadlineAt === undefined
        ? undefined
        : Math.max(
            input.deadlineAt,
            input.jobBegan === undefined
              ? 0
              : input.jobBegan + (codeJobCeilingMs(market.status) ?? 0)
          ),
  });
  if (!decision.allowed) {
    throw refusedClaim(
      `compute.${decision.reason}`,
      "This machine cannot be had here."
    );
  }
  return decision.limits;
}

function streamOf(
  source: AsyncIterable<Uint8Array>
): ReadableStream<Uint8Array> {
  const iterator = source[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await iterator.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

/** A stream that reads from one yet to come, so a process can be handed back before it starts. */
function laterStream(
  source: Promise<AsyncIterable<Uint8Array>>
): ReadableStream<Uint8Array> {
  let iterator: AsyncIterator<Uint8Array> | undefined;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      iterator ??= (await source)[Symbol.asyncIterator]();
      const next = await iterator.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel() {
      await iterator?.return?.();
    },
  });
}

function bytesStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (bytes.byteLength > 0) controller.enqueue(bytes);
      controller.close();
    },
  });
}

/** How a call is made: the session's market, its person for the ledger, and its trace. */
async function controlFor(auth: SessionAuth, signal?: AbortSignal) {
  const routing = await resolveTurnRouting(auth);
  const traceId = routing.traceId ?? currentTrace()?.traceId;
  const ctl: Ctl = {
    market: routing.market,
    signal: signal ?? new AbortController().signal,
    correlationHash: routing.correlationHash,
    trace:
      traceId === undefined
        ? undefined
        : {
            traceId,
            turnKey: routing.turnKey,
            work: routing.work,
            population: routing.population,
            personRef: routing.personRef,
          },
  };
  return ctl;
}

function computeOf(market: string): ComputePort {
  return productionComposition.stackFor(market, { asDeployment: true }).compute;
}

/**
 * What `populate` writes, kept instead of written: there is no machine at build time. It answers
 * eve's one question about the machine, where `$HOME` is, and refuses any other command, which
 * belongs in the image.
 */
function captureConnection(files: Map<string, Uint8Array>): SandboxConnection {
  return {
    workspaceRoot: machineWorkspace,
    spawn: ({ command }) => {
      if (command.trim() !== homeProbe) {
        return Promise.reject(
          new Error(
            "A machine's template holds files only: a command to prepare it belongs in its image."
          )
        );
      }
      return Promise.resolve({
        stdout: bytesStream(new TextEncoder().encode(`${machineHome}\n`)),
        stderr: bytesStream(new Uint8Array(0)),
        wait: () => Promise.resolve({ exitCode: 0 }),
        kill: () => Promise.resolve(),
      });
    },
    readFile: () => Promise.resolve(null),
    writeFiles: ({ files: written }) => {
      for (const file of written) files.set(file.path, file.content);
      return Promise.resolve();
    },
    removePath: ({ path }) => {
      for (const key of files.keys()) {
        if (key === path || key.startsWith(`${path}/`)) files.delete(key);
      }
      return Promise.resolve();
    },
    stop: () => Promise.resolve(),
  };
}

function seedOf(artifact: MachineArtifact) {
  if (artifact.seed === null) return [];
  return seedSchema
    .parse(
      JSON.parse(
        gunzipSync(Buffer.from(artifact.seed, "base64")).toString("utf8")
      )
    )
    .map((file) => ({
      path: file.path,
      content: new Uint8Array(Buffer.from(file.data, "base64")),
    }));
}

/** The template's files into a machine that does not hold them yet, and the mark that it does. */
async function seed(
  compute: ComputePort,
  machine: string,
  artifact: MachineArtifact,
  fresh: boolean,
  ctl: Ctl
) {
  if (!fresh) {
    const marker = await compute.read(machine, seedMarker, ctl);
    if (marker !== null) {
      const parts: Uint8Array[] = [];
      for await (const part of marker) parts.push(part);
      if (Buffer.concat(parts).toString("utf8").trim() === artifact.key) return;
    }
  }
  await skillsWritable(compute, machine, ctl);
  await compute.write(
    machine,
    [
      ...seedOf(artifact),
      { path: seedMarker, content: new TextEncoder().encode(artifact.key) },
    ],
    ctl
  );
}

/**
 * The image bakes its own copy of the skills into `$HOME/.agents`, owned by root, and a machine's
 * home volume starts as that copy, so no skill file of the template could be written over it and
 * no code job ever started on a real runner (found on the founders' runner, HX184). The machine's
 * user owns its home, so it moves the image's copy aside, keeps it, and starts a folder of its own
 * from it; the template's files then go over that. Nothing here is the person's.
 */
async function skillsWritable(compute: ComputePort, machine: string, ctl: Ctl) {
  const home = `${machineHome}/.agents`;
  const running = await compute.exec(
    machine,
    {
      command: `if [ -d ${home} ] && [ ! -w ${home} ]; then mv ${home} ${home}-image && mkdir -p ${home} && cp -R ${home}-image/. ${home}/; fi`,
      workingDirectory: machineWorkspace,
      env: {},
    },
    ctl
  );
  await Promise.all([drained(running.stdout), drained(running.stderr)]);
  await running.wait();
}

/** A command's output read to its end, as it has to be taken for the command to finish. */
async function drained(stream: AsyncIterable<Uint8Array>) {
  let bytes = 0;
  for await (const part of stream) bytes += part.byteLength;
  return bytes;
}

/** A session's last copy of its project, offered to the project through its compare-and-swap. */
async function saveAtEnd(
  compute: ComputePort,
  machine: string,
  state: MachineState,
  ctl: Ctl
) {
  const project = state.project;
  if (!project) return;
  // A long job's checkpoints may have moved the copy on while it ran (HX165): the same machine
  // saves at the generation it is at, and the compare-and-swap still decides.
  const saved = await saveProjectAtLatest(
    compute,
    machine,
    project.generation,
    ctl
  );
  await recordProjectSave({
    job: {
      spec: {
        id: project.ref,
        generation: project.generation,
        sealTo: project.sealTo,
      },
      projectId: project.projectId,
      baseSnapshotId: project.baseSnapshotId,
      baseSha256: undefined,
    },
    saved,
    restored: project.restored,
    market: state.market,
    taskId: state.taskId,
  });
}

function connect(
  machine: string,
  market: string,
  auth: SessionAuth
): SandboxConnection {
  const ctlOf = (signal?: AbortSignal) => controlFor(auth, signal);

  /**
   * A command that reads stdin, as eve's tools use one: written, then closed. What was written goes
   * to the runner whole when it closes, over the engine's own connection and never into a file, so
   * a password piped this way is on no disk, command line or environment (HX45). Nothing reads its
   * output before then, and a kill before then runs nothing.
   */
  const spawnWithStdin = (call: {
    readonly command: string;
    readonly env: Readonly<Record<string, string>>;
    readonly workingDirectory: string;
    readonly signal?: AbortSignal | undefined;
  }) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let killed = false;
    const { promise: inputClosed, resolve: closeInput } =
      Promise.withResolvers<undefined>();
    const input = new WritableStream<Uint8Array>({
      write(chunk) {
        size += chunk.byteLength;
        if (size > maxStdinBytes)
          throw new Error("That is more stdin than a command takes.");
        chunks.push(chunk);
      },
      close() {
        closeInput(undefined);
      },
      abort() {
        killed = true;
        closeInput(undefined);
      },
    });
    const started = inputClosed.then(async () => {
      if (killed) return undefined;
      return computeOf(market).exec(
        machine,
        {
          command: call.command,
          env: { ...call.env },
          workingDirectory: call.workingDirectory,
          stdin: new Uint8Array(Buffer.concat(chunks)),
        },
        await ctlOf(call.signal)
      );
    });
    started.catch(() => undefined);
    const nothing: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.resolve({ value: undefined, done: true as const }),
      }),
    };
    call.signal?.addEventListener(
      "abort",
      () => {
        killed = true;
        closeInput(undefined);
        void started.then((running) => running?.kill()).catch(() => undefined);
      },
      { once: true }
    );
    return Promise.resolve({
      stdin: input,
      stdout: laterStream(
        started.then((running) => running?.stdout ?? nothing)
      ),
      stderr: laterStream(
        started.then((running) => running?.stderr ?? nothing)
      ),
      wait: async () => {
        const running = await started;
        // Killed before it started: it never ran, which reads as a kill.
        return { exitCode: running ? (await running.wait()).exitCode : 137 };
      },
      kill: async () => {
        killed = true;
        closeInput(undefined);
        await (await started)?.kill();
      },
    });
  };

  return {
    workspaceRoot: machineWorkspace,

    async spawn({ command, env, workingDirectory, stdin, signal }) {
      if (stdin === true) {
        return spawnWithStdin({ command, env, workingDirectory, signal });
      }
      const ctl = await ctlOf(signal);
      const running = await computeOf(market).exec(
        machine,
        { command, env: { ...env }, workingDirectory },
        ctl
      );
      // Aborting kills the process tree, as the contract asks; nothing else does.
      signal?.addEventListener(
        "abort",
        () => {
          void running.kill().catch((cause: unknown) => {
            logFailure("compute kill", cause);
          });
        },
        { once: true }
      );
      return {
        stdout: streamOf(running.stdout),
        stderr: streamOf(running.stderr),
        wait: async () => ({ exitCode: (await running.wait()).exitCode }),
        kill: () => running.kill(),
      };
    },

    async readFile({ path, signal }) {
      const bytes = await computeOf(market).read(
        machine,
        path,
        await ctlOf(signal)
      );
      return bytes === null ? null : streamOf(bytes);
    },

    async writeFiles({ files, signal }) {
      await computeOf(market).write(
        machine,
        files.map((file) => ({ path: file.path, content: file.content })),
        await ctlOf(signal)
      );
    },

    async removePath({ path, force, recursive, signal }) {
      await computeOf(market).remove(
        machine,
        path,
        { force, recursive },
        await ctlOf(signal)
      );
    },

    // Leaves every process alone (HX32): a detached job outlives a deploy, and the runner's
    // dead-man switch ends a machine nobody uses.
    stop: () => Promise.resolve(),
    // Defined, so eve lets go of the connection when its step ends, and a server shutting down
    // between steps stops nothing. This process holds nothing of the machine's to release.
    close: () => Promise.resolve(),
  };
}

export const MachineSandbox = defineSandboxProvider({
  name: providerName,
  stateProtocolVersion: 1,
  environment(options: MachineSandboxOptions) {
    return {
      async prepare(context): Promise<MachineArtifact> {
        if (!isPinnedTemplate(options.template)) {
          throw new Error("A machine's template is an image pinned by digest.");
        }
        const files = new Map<string, Uint8Array>();
        if (!context.isEmpty) {
          context.log(
            "capturing the workspace and skill files for each new machine"
          );
          await context.populate(captureConnection(files));
        }
        const total = [...files.values()].reduce(
          (sum, bytes) => sum + bytes.byteLength,
          0
        );
        if (total > maxSeedBytes) {
          throw new Error(
            "A machine's template files come to more than 8 MiB: put them in its image instead."
          );
        }
        const seedJson =
          files.size === 0
            ? null
            : gzipSync(
                JSON.stringify(
                  [...files].map(([path, bytes]) => ({
                    path,
                    data: Buffer.from(bytes).toString("base64"),
                  }))
                )
              ).toString("base64");
        return {
          version: 1,
          template: options.template,
          key: context
            .templateKey({ template: options.template, version: 1 })
            .slice(0, 32),
          seed: seedJson,
        };
      },

      async start(context, _open: undefined, rawArtifact) {
        const artifact = artifactSchema.parse(rawArtifact);
        const ctl = await controlFor(context.session.auth);
        const compute = computeOf(ctl.market);
        const name = machineNameOf(context.session.id);
        const worker = taskWorkerIdentity(context.session.auth);
        const task = worker ? await readTask(db, worker.taskId) : undefined;
        const limits = await capsFor({
          compute,
          ctl,
          size: options.size,
          deadlineAt: task?.deadlineAt.getTime(),
          jobBegan:
            task?.kind === "code" ? task.createdAt.getTime() : undefined,
        });
        const asked = await options.project?.({
          sessionId: context.session.id,
          auth: context.session.auth,
          market: ctl.market,
        });
        const job = asked && isJobProject(asked) ? asked : undefined;
        const project =
          asked === undefined
            ? undefined
            : job
              ? { ...job.spec, snapshotSha256: job.baseSha256 }
              : asked;
        const template = options.templateAtStart?.() ?? artifact.template;
        const spec = machineSpecSchema.parse({
          name,
          template,
          egress: "deny-all",
          limits,
          project,
          env: { ...SANDBOX_AGENT_ENV },
        });
        // A copy put back from a slow store: the card says it is waiting, never silence (S18).
        const waiting =
          spec.project?.snapshot !== undefined && task !== undefined
            ? setTimeout(() => {
                void placeJobStep(task.id, storageWaitLine).catch(
                  (cause: unknown) => {
                    logFailure("compute storage wait", cause);
                  }
                );
              }, storageWaitAfterMs)
            : undefined;
        let machine;
        try {
          machine = await compute.ensure(spec, ctl);
        } catch (cause) {
          if (cause instanceof TemplateMissingError) {
            throw new SandboxTemplateNotProvisionedError({
              providerName,
              reason:
                "The runner holds no image with that digest, and a runner never pulls one.",
              templateKey: template,
            });
          }
          throw cause;
        } finally {
          clearTimeout(waiting);
        }
        try {
          // The app's own record, which the reaper reconciles: a machine with none is an orphan.
          await noteMachineClaimed(db, {
            name,
            adapter: machine.id.slice(0, machine.id.indexOf("~")),
            market: ctl.market,
            conversationId: task?.conversationId,
            projectId: job?.projectId,
            taskId: task?.id,
            deadlineAt: machine.deadlineAt,
            at: Date.now(),
          });
          await seed(compute, machine.id, artifact, machine.fresh, ctl);
        } catch (cause) {
          await compute.destroy(machine.id, ctl).catch(() => undefined);
          throw cause;
        }
        if (machine.fresh && job !== undefined) {
          // How this machine started, in its own home: only one that holds its job's copy, or had
          // none to hold, is ever saved while its job runs (HX165, HX62). Without the mark nothing
          // is checkpointed, which is the safe way to fail.
          await markMachineStart(
            compute,
            machine.id,
            {
              start:
                machine.project?.restored === true
                  ? "restored"
                  : job.baseSnapshotId === null
                    ? "empty"
                    : "unrestored",
              generation: job.spec.generation,
            },
            ctl
          ).catch((cause: unknown) => {
            logFailure("compute machine mark", cause);
          });
        }
        if (machine.project?.restored === true && task !== undefined) {
          // A machine in place of a lost one: its task's long jobs go on from their own files.
          await resumeLostJobs({
            compute,
            machine: machine.id,
            store: productionComposition.stackFor(ctl.market, {
              asDeployment: true,
            }).blob,
            conversationId: task.conversationId,
            taskId: task.id,
            ctl,
            place: async (taskId, line) => {
              await placeJobStep(taskId, line);
            },
          });
        }
        // eve keeps a session's state only as plain JSON (null, booleans, numbers, strings, arrays
        // and objects of them): a field left undefined makes the whole state refused, and with it
        // every call on the machine. So a field is set only when there is something in it.
        const state: MachineState = {
          version: 1,
          machine: machine.id,
          name,
          market: ctl.market,
        };
        if (task !== undefined) state.taskId = task.id;
        if (job !== undefined) {
          state.project = {
            projectId: job.projectId,
            ref: job.spec.id,
            sealTo: job.spec.sealTo,
            baseSnapshotId: job.baseSnapshotId,
            generation: job.spec.generation,
            restored: machine.project?.restored ?? false,
          };
        }
        return {
          connection: connect(machine.id, ctl.market, context.session.auth),
          state,
        };
      },

      async resume(context, _artifact, rawState) {
        const state = stateSchema.parse(rawState);
        const ctl = await controlFor(context.session.auth);
        // Only a look: a turn starting never wakes a machine, and never makes one.
        const found = await computeOf(state.market).find(state.name, {
          ...ctl,
          market: state.market,
        });
        if (found?.id !== state.machine) {
          throw new SandboxSessionGoneError(
            "This session's machine is gone; a new one starts from the project's last copy."
          );
        }
        return connect(state.machine, state.market, context.session.auth);
      },

      async onSessionEnd(context, rawState, { signal, reason }) {
        const state =
          rawState === null ? undefined : stateSchema.safeParse(rawState).data;
        const ctl = await controlFor(context.session.auth, signal);
        const market = state?.market ?? ctl.market;
        const compute = computeOf(market);
        const name = state?.name ?? machineNameOf(context.session.id);
        try {
          const machine =
            state?.machine ??
            (await compute.find(name, { ...ctl, market }))?.id;
          if (machine === undefined) return;
          // Its session is over, so nothing runs there: a quiet point to save the project at, as
          // an offer the compare-and-swap decides (HX-D). A delete means nothing is kept.
          if (state?.project && reason !== "deleted") {
            await saveAtEnd(compute, machine, state, { ...ctl, market }).catch(
              (cause: unknown) => {
                // Already gone, as on eve's retry of an end: there is nothing left to save.
                if (!(cause instanceof MachineGoneError)) {
                  logFailure("compute project save", cause);
                }
              }
            );
          }
          await compute.destroy(machine, { ...ctl, market });
        } catch (cause) {
          // Nothing there, or a market that no longer allows a look: the runner's own dead-man
          // switch ends the machine within its idle time, so this never holds a session up.
          if (
            !(cause instanceof MachineGoneError) &&
            !(cause instanceof EmptyChainError) &&
            !(cause instanceof PortDeniedError)
          ) {
            throw cause;
          }
        }
        await noteMachineEnded(db, {
          name,
          reason: "session_ended",
          at: Date.now(),
        }).catch((cause: unknown) => {
          logFailure("compute machine ended", cause);
        });
      },
    };
  },
});
