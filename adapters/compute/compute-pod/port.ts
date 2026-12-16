/**
 * The agents' side of the machine runners (decisions HX30, HX35, HX36). Every port call is one
 * authenticated HTTP call to a runner's service, which owns its engine, so any agent copy can drive
 * a machine another copy claimed. With several runners named, each machine lives on the runner its
 * name ranks first (rendezvous hashing), and its id carries that runner's tag.
 *
 * Each answer about a machine says what it held since its last report, and that goes to the cost
 * ledger as a row of kind `compute`; a call that reached a runner and lost its answer is a row the
 * ledger cannot price, which counts against a ceiling and is never free. The secret goes in a header
 * and nowhere else, and nothing that identifies a person is sent.
 */
import { z } from "zod";
import type { AdapterDeps, Ctl, PortError } from "@core/ports/common";
import {
  ByteQueue,
  ComputeUnreachableError,
  MachineGoneError,
  machineEndings,
  machineStates,
} from "@core/ports/compute";
import type {
  ComputeCapabilities,
  ComputeHealth,
  ComputePort,
  ExecProcess,
  ExecResult,
  JobState,
  Machine,
  MachineEnding,
  MachineState,
  MachineSummary,
  SavedProject,
} from "@core/ports/compute";
import { placementOrder, runnersFrom } from "./placement";
import type { RunnerAddress } from "./placement";
import {
  FrameReader,
  controlSchema,
  errorFromWire,
  execPath,
  frameControl,
  frameStderr,
  frameStdout,
  maxBatchBytes,
  readPath,
  rpcAnswerSchema,
  rpcPath,
  secretHeader,
  writePath,
} from "./wire";
import type { RpcMethod, WireUsage } from "./wire";

// What a runner hands back is its engine's own reading, made by the port's own code, over an
// authenticated link inside the cell. Each is checked for its outline here and taken as the port's
// type, so this client keeps no second copy of each shape to drift from the first.
const machineSchema = z.custom<Machine>(
  (value) =>
    z
      .object({
        id: z.string(),
        name: z.string(),
        state: z.enum(machineStates),
        createdAt: z.number(),
        deadlineAt: z.number(),
        fresh: z.boolean(),
        boundary: z.literal("gvisor"),
      })
      .safeParse(value).success
);
const summarySchema = z.custom<MachineSummary>(
  (value) =>
    z
      .object({
        id: z.string(),
        name: z.string(),
        state: z.enum(machineStates),
      })
      .safeParse(value).success
);
const capabilitiesSchema = z.custom<ComputeCapabilities>(
  (value) =>
    z
      .object({ boundary: z.literal("gvisor"), egress: z.array(z.string()) })
      .safeParse(value).success
);
const healthSchema = z.custom<ComputeHealth>(
  (value) =>
    z
      .object({
        machines: z.record(z.string(), z.number()),
        slots: z.object({ total: z.number(), free: z.number() }),
        queued: z.number(),
        ended: z.record(z.string(), z.number()),
        diskUnmeasured: z.boolean().optional(),
      })
      .safeParse(value).success
);
const jobSchema = z.custom<JobState>(
  (value) =>
    z
      .object({ id: z.string(), state: z.string(), directory: z.string() })
      .safeParse(value).success
);
const savedSchema = z.custom<SavedProject>(
  (value) =>
    z
      .object({
        generation: z.number(),
        snapshot: z.string(),
        bytes: z.number(),
      })
      .safeParse(value).success
);

const separator = ".";

function unreachable(cause?: unknown) {
  return new ComputeUnreachableError(cause);
}

/** Every chunk of a response's body, as it arrives. */
async function* chunksOf(response: Response): AsyncGenerator<Uint8Array> {
  if (!response.body) return;
  for await (const chunk of response.body) yield chunk;
}

/** Frames as they come, each a kind and its bytes. */
async function* framesOf(response: Response) {
  const reader = new FrameReader();
  for await (const chunk of chunksOf(response)) {
    yield* reader.push(chunk);
  }
}

/** What a machine held, onto the ledger as a priced row of kind `compute` (HX36). */
function account(ctl: Ctl, usage: WireUsage | undefined) {
  if (!usage) return;
  if (usage.cpuSeconds === 0 && usage.memoryGbSeconds === 0) return;
  ctl.account?.({
    kind: "compute",
    cpuSeconds: usage.cpuSeconds,
    memoryGbSeconds: usage.memoryGbSeconds,
    // One use of a machine, so the row is not read as nothing billed.
    calls: 1,
    state: "finished",
    startedAt: usage.startedAt,
    endedAt: usage.endedAt,
  });
}

/** A call that reached a runner and lost its answer: unknown, never free. */
function accountUnknown(ctl: Ctl) {
  ctl.account?.({
    kind: "compute",
    state: "abandoned",
    reason: "usage_not_reported",
  });
}

/** A control message from its frame's bytes. */
function decode(payload: Uint8Array) {
  return controlSchema.parse(JSON.parse(new TextDecoder().decode(payload)));
}

export function createComputePodPort(deps: AdapterDeps): ComputePort {
  const runners = runnersFrom(deps.env.COMPUTE_POD_URL ?? "");
  const secret = deps.env.COMPUTE_POD_SECRET ?? "";
  const byTag = new Map(runners.map((runner) => [runner.tag, runner]));
  const headers = {
    "content-type": "application/json",
    [secretHeader]: secret,
  };

  const placed = (runner: RunnerAddress, id: string) =>
    `${runner.tag}${separator}${id}`;

  /** The runner a machine id names, and the id it has there. A forged one reaches nothing. */
  const locate = (machine: string) => {
    const at = machine.indexOf(separator);
    const runner = at > 0 ? byTag.get(machine.slice(0, at)) : undefined;
    const inner = machine.slice(at + 1);
    if (!runner || inner === "") throw new MachineGoneError();
    return { runner, inner };
  };

  const post = async (url: string, body: BodyInit, ctl: Ctl, type?: string) => {
    let response: Response;
    try {
      response = await deps.fetch(url, {
        method: "POST",
        headers:
          type === undefined ? headers : { ...headers, "content-type": type },
        body,
        signal: ctl.signal,
      });
    } catch (cause) {
      if (ctl.signal.aborted) throw cause;
      throw unreachable(cause);
    }
    if (!response.ok) {
      await response.arrayBuffer().catch(() => undefined);
      throw unreachable(response.status);
    }
    return response;
  };

  const rpc = async <T>(
    runner: RunnerAddress,
    method: RpcMethod,
    args: readonly unknown[],
    ctl: Ctl,
    schema: z.ZodType<T>
  ): Promise<T> => {
    const response = await post(
      `${runner.url}${rpcPath}`,
      JSON.stringify({
        method,
        args,
        market: ctl.market,
        deadlineAt: ctl.deadlineAt,
      }),
      ctl
    );
    let parsed: z.infer<typeof rpcAnswerSchema>;
    try {
      parsed = rpcAnswerSchema.parse(await response.json());
    } catch (cause) {
      accountUnknown(ctl);
      throw unreachable(cause);
    }
    account(ctl, parsed.usage);
    if (!parsed.ok) throw errorFromWire(parsed.error);
    return schema.parse(parsed.value);
  };

  const onMachine = <T>(
    machine: string,
    method: RpcMethod,
    rest: readonly unknown[],
    ctl: Ctl,
    schema: z.ZodType<T>
  ) => {
    const { runner, inner } = locate(machine);
    return rpc(runner, method, [inner, ...rest], ctl, schema);
  };

  const exposed = (runner: RunnerAddress, machine: Machine): Machine => ({
    ...machine,
    id: placed(runner, machine.id),
  });

  /** Each runner's answer, or the error that the one it could not reach gave. */
  const everyRunner = async <T>(work: (runner: RunnerAddress) => Promise<T>) =>
    Promise.all(runners.map((runner) => work(runner)));

  const port: ComputePort = {
    async capabilities(ctl) {
      let last: PortError = unreachable();
      /* oxlint-disable eslint/no-await-in-loop -- The next runner is asked only when one did not answer. */
      for (const runner of runners) {
        try {
          return await rpc(runner, "capabilities", [], ctl, capabilitiesSchema);
        } catch (error) {
          if (!(error instanceof ComputeUnreachableError)) throw error;
          last = error;
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      throw last;
    },

    async ensure(spec, ctl) {
      // Its first runner, or while that one does not answer its second, never further (HX35).
      const order = placementOrder(spec.name, runners).slice(0, 2);
      let last: PortError = unreachable();
      /* oxlint-disable eslint/no-await-in-loop -- The second runner is asked only when the first did not answer. */
      for (const runner of order) {
        try {
          return exposed(
            runner,
            await rpc(runner, "ensure", [spec], ctl, machineSchema)
          );
        } catch (error) {
          if (!(error instanceof ComputeUnreachableError)) throw error;
          last = error;
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      throw last;
    },

    async find(name, ctl) {
      let missed: PortError | undefined;
      /* oxlint-disable eslint/no-await-in-loop -- Runners are asked best first, and the first that has it ends the look. */
      for (const runner of placementOrder(name, runners)) {
        try {
          const found = await rpc(
            runner,
            "find",
            [name],
            ctl,
            machineSchema.nullable()
          );
          if (found) return exposed(runner, found);
        } catch (error) {
          if (!(error instanceof ComputeUnreachableError)) throw error;
          missed = error;
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      // A runner that did not answer may hold it: that is an outage, not a machine gone.
      if (missed !== undefined) throw missed;
      return undefined;
    },

    async exec(machine, request, ctl): Promise<ExecProcess> {
      const { runner, inner } = locate(machine);
      const response = await post(
        `${runner.url}${execPath}`,
        JSON.stringify({
          machine: inner,
          request: {
            command: request.command,
            workingDirectory: request.workingDirectory,
            env: request.env,
            timeoutMs: request.timeoutMs,
            stdin:
              request.stdin === undefined
                ? undefined
                : Buffer.from(request.stdin).toString("base64"),
          },
          market: ctl.market,
          deadlineAt: ctl.deadlineAt,
        }),
        ctl
      );
      const stdout = new ByteQueue();
      const stderr = new ByteQueue();
      const frames = framesOf(response);
      const {
        promise: done,
        resolve: finish,
        reject: fail,
      } = Promise.withResolvers<ExecResult>();
      done.catch(() => undefined);
      // The first frame says it started, or why it did not.
      const opening = await frames.next().catch((cause: unknown) => {
        accountUnknown(ctl);
        throw unreachable(cause);
      });
      if (opening.done) {
        accountUnknown(ctl);
        throw unreachable();
      }
      const first = controlSchema.safeParse(
        opening.value.kind === frameControl
          ? JSON.parse(new TextDecoder().decode(opening.value.payload))
          : undefined
      );
      if (!first.success) {
        accountUnknown(ctl);
        throw unreachable();
      }
      if (first.data.type === "failed") {
        account(ctl, first.data.usage);
        throw errorFromWire(first.data.error);
      }
      if (first.data.type !== "started") throw unreachable();
      const execId = first.data.id;
      void (async () => {
        let settled = false;
        try {
          for await (const { kind, payload } of frames) {
            if (kind === frameStdout) stdout.push(payload);
            else if (kind === frameStderr) stderr.push(payload);
            else if (kind === frameControl) {
              const control = controlSchema.parse(
                JSON.parse(new TextDecoder().decode(payload))
              );
              if (control.type === "ended") {
                account(ctl, control.usage);
                settled = true;
                finish(control.result);
              } else if (control.type === "failed") {
                account(ctl, control.usage);
                settled = true;
                fail(errorFromWire(control.error));
              }
            }
          }
        } catch (cause) {
          if (!settled) {
            settled = true;
            fail(unreachable(cause));
          }
        } finally {
          if (!settled) {
            accountUnknown(ctl);
            fail(unreachable());
          }
          stdout.end();
          stderr.end();
        }
      })();
      return {
        id: execId,
        stdout,
        stderr,
        wait: () => done,
        kill: async () => {
          await rpc(
            runner,
            "kill",
            [execId],
            { ...ctl, signal: AbortSignal.timeout(15_000) },
            z.null()
          );
        },
      };
    },

    async read(machine, path, ctl) {
      const { runner, inner } = locate(machine);
      const response = await post(
        `${runner.url}${readPath}`,
        JSON.stringify({
          machine: inner,
          path,
          market: ctl.market,
          deadlineAt: ctl.deadlineAt,
        }),
        ctl
      );
      const frames = framesOf(response);
      const first = await frames.next().catch((cause: unknown) => {
        accountUnknown(ctl);
        throw unreachable(cause);
      });
      if (first.done) {
        accountUnknown(ctl);
        throw unreachable();
      }
      if (first.value.kind === frameControl) {
        const control = decode(first.value.payload);
        if (control.type === "missing") {
          account(ctl, control.usage);
          return null;
        }
        if (control.type === "failed") {
          account(ctl, control.usage);
          throw errorFromWire(control.error);
        }
        if (control.type === "done") {
          account(ctl, control.usage);
          return (async function* () {
            yield* [];
          })();
        }
        throw unreachable();
      }
      const opening = first.value.payload;
      return (async function* () {
        yield opening;
        for await (const { kind, payload } of frames) {
          if (kind === frameStdout) {
            yield payload;
            continue;
          }
          const control = decode(payload);
          account(ctl, "usage" in control ? control.usage : undefined);
          if (control.type === "failed") throw errorFromWire(control.error);
          return;
        }
        // The stream ended with no word on how: what it held is unknown, never free.
        accountUnknown(ctl);
        throw unreachable();
      })();
    },

    async write(machine, files, ctl) {
      const { runner, inner } = locate(machine);
      const total = files.reduce(
        (sum, file) => sum + file.content.byteLength,
        0
      );
      if (files.length > 1 && files.length <= 512 && total <= maxBatchBytes) {
        await rpc(
          runner,
          "write",
          [
            inner,
            files.map((file) => ({
              path: file.path,
              data: Buffer.from(file.content).toString("base64"),
            })),
          ],
          ctl,
          z.null()
        );
        return;
      }
      /* oxlint-disable eslint/no-await-in-loop -- A big file at a time, so a batch is never held whole. */
      for (const file of files) {
        const query = new URLSearchParams({
          machine: inner,
          path: file.path,
          market: ctl.market,
        });
        const response = await post(
          `${runner.url}${writePath}?${query.toString()}`,
          Buffer.from(file.content),
          ctl,
          "application/octet-stream"
        );
        let parsed: z.infer<typeof rpcAnswerSchema>;
        try {
          parsed = rpcAnswerSchema.parse(await response.json());
        } catch (cause) {
          accountUnknown(ctl);
          throw unreachable(cause);
        }
        account(ctl, parsed.usage);
        if (!parsed.ok) throw errorFromWire(parsed.error);
      }
      /* oxlint-enable eslint/no-await-in-loop */
    },

    remove: async (machine, path, options, ctl) => {
      await onMachine(machine, "remove", [path, options], ctl, z.null());
    },
    suspend: async (machine, ctl) => {
      await onMachine(machine, "suspend", [], ctl, z.null());
    },
    destroy: async (machine, ctl) => {
      await onMachine(machine, "destroy", [], ctl, z.null()).catch(
        (cause: unknown) => {
          // Destroying what is already gone is what was wanted.
          if (!(cause instanceof MachineGoneError)) throw cause;
        }
      );
    },

    async templateExists(template, ctl) {
      const answers = await everyRunner((runner) =>
        rpc(runner, "templateExists", [template], ctl, z.boolean())
      );
      return answers.length > 0 && answers.every(Boolean);
    },

    saveProject: (machine, options, ctl) =>
      onMachine(machine, "saveProject", [options], ctl, savedSchema),
    submit: (machine, job, ctl) =>
      onMachine(machine, "submit", [job], ctl, jobSchema),
    job: (machine, id, ctl) => onMachine(machine, "job", [id], ctl, jobSchema),
    cancel: (machine, id, ctl) =>
      onMachine(machine, "cancel", [id], ctl, jobSchema),

    async list(ctl) {
      // A runner that did not answer may hold machines, so a partial list is never handed back:
      // the reaper would read every machine it missed as gone.
      const lists = await everyRunner(async (runner) =>
        (await rpc(runner, "list", [], ctl, z.array(summarySchema))).map(
          (summary): MachineSummary => ({
            id: placed(runner, summary.id),
            name: summary.name,
            state: summary.state,
            createdAt: summary.createdAt,
            deadlineAt: summary.deadlineAt,
            lastUsedAt: summary.lastUsedAt,
            project: summary.project,
          })
        )
      );
      return lists.flat();
    },

    async health(ctl) {
      const samples = await everyRunner((runner) =>
        rpc(runner, "health", [], ctl, healthSchema)
      );
      const machines: Record<MachineState, number> = {
        running: 0,
        paused: 0,
        stopped: 0,
      };
      const ended: Record<MachineEnding, number> = {
        deadline: 0,
        idle: 0,
        orphan: 0,
        oom: 0,
        disk: 0,
        boundary: 0,
        destroyed: 0,
      };
      for (const sample of samples) {
        for (const state of machineStates)
          machines[state] += sample.machines[state];
        for (const ending of machineEndings)
          ended[ending] += sample.ended[ending];
      }
      return {
        machines,
        slots: {
          total: samples.reduce((sum, sample) => sum + sample.slots.total, 0),
          free: samples.reduce((sum, sample) => sum + sample.slots.free, 0),
        },
        queued: samples.reduce((sum, sample) => sum + sample.queued, 0),
        ended,
        // Any runner refusing for want of a disk measurement is one to page on; with none that
        // says (all older than B2V22), it is not known.
        diskUnmeasured: samples.some((sample) => sample.diskUnmeasured === true)
          ? true
          : samples.some((sample) => sample.diskUnmeasured === false)
            ? false
            : undefined,
      };
    },
  };
  return port;
}
