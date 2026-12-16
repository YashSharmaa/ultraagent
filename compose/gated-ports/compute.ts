/**
 * The compute port, gated (decisions HX30, HX36). Every call is decided again on the market it is
 * made in, with `codeExecution` on there, so a kill (`pnpm ctl set adapters.compute-pod.enabled
 * false`, or the feature turned off) reaches a running job's next command. Only closing a machine
 * is let through whatever the market now allows, because closing only takes away.
 *
 * A machine belongs to the adapter that made it, so its public id carries that adapter, and every
 * later call is pinned there and re-checked: a forged id can only reach an adapter the market
 * allows. Egress other than `deny-all` is refused here, before any adapter sees the spec (HX15).
 *
 * Telemetry from day one (observability plan 6.4): each claim, wait, restore, command and saved
 * copy is a `compute.*` point, each command a `compute.exec` span, with labels from closed lists
 * only. No path, file name, command, package or host is ever put on one.
 */
import { rootSpanIdOf } from "@core/telemetry/trace";
import {
  MachineGoneError,
  MachineRefusedError,
  machineSpecSchema,
  machineStates,
} from "@core/ports/compute";
import type {
  ComputeHealth,
  ComputePort,
  ExecOutcome,
  ExecProcess,
  Machine,
  MachineEnding,
  MachineLimits,
  MachineSummary,
} from "@core/ports/compute";
import { PortDeniedError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { ComputeErrorTag, ComputeKillKind } from "@core/ports/telemetry";
import type { GateAction, PortGate } from "../gate";
import type { TelemetryHub } from "../telemetry";

const separator = "~";

/** What every call but a close needs: the market's own `codeExecution` (HX30). */
const action: GateAction = { features: ["codeExecution"], span: "none" };

/** An image's digest alone, `sha256:<hex>`, as a code: its registry's name is not on the record. */
function digestOf(template: string) {
  return template.slice(template.indexOf("sha256:"));
}

/** A machine's caps as one code: CPUs, memory and disk in MiB, processes, wall and idle in seconds. */
function capsCode(limits: MachineLimits) {
  return [
    `cpu${String(limits.cpus)}`,
    `mem${String(limits.memoryMb)}`,
    `disk${String(limits.diskMb)}`,
    `pids${String(limits.pids)}`,
    `wall${String(Math.round(limits.wallMs / 1000))}`,
    `idle${String(Math.round(limits.idleMs / 1000))}`,
  ].join(".");
}

function publicId(adapter: string, id: string) {
  return `${adapter}${separator}${id}`;
}

function parseMachineId(id: string) {
  const index = id.indexOf(separator);
  if (index <= 0 || index === id.length - 1) throw new MachineGoneError();
  return { adapter: id.slice(0, index), machine: id.slice(index + 1) };
}

function publicMachine(adapter: string, machine: Machine): Machine {
  return { ...machine, id: publicId(adapter, machine.id) };
}

/** `outcome` on `compute.exec_ms` and on its span: a closed list, never what the code said (6.4). */
type ComputeOutcome = "ok" | "failed" | "killed";

/** A command's ending, as the closed lists of the `compute.*` names have it (6.4). */
const outcomes = {
  ok: { outcome: "ok", errorTag: undefined },
  exit_nonzero: { outcome: "failed", errorTag: "exit_nonzero" },
  timeout: { outcome: "killed", errorTag: "timeout" },
  oom: { outcome: "killed", errorTag: "oom" },
  killed: { outcome: "killed", errorTag: "killed" },
} as const satisfies Readonly<
  Record<
    ExecOutcome,
    {
      readonly outcome: ComputeOutcome;
      readonly errorTag: ComputeErrorTag | undefined;
    }
  >
>;

/**
 * Why a runner ended a machine, as `compute.kill`'s kinds (6.4): a code from this table only. A
 * machine its session destroyed was not killed, so it has none.
 */
const killKinds = [
  ["deadline", "timeout"],
  ["idle", "deadman"],
  ["orphan", "deadman"],
  ["oom", "oom"],
  ["disk", "disk"],
  ["boundary", "boundary"],
] as const satisfies readonly (readonly [MachineEnding, ComputeKillKind])[];

/**
 * The clocked series a runner's health makes (6.4): machines by state, and kills since the last
 * sample. One per composition, since a count of kills means something only against the one before;
 * the composition's resource sampler hands it a health reading every 15 seconds.
 */
export function createComputeSampler(telemetry: TelemetryHub) {
  let lastEnded: ComputeHealth["ended"] | undefined;
  return {
    record(health: ComputeHealth) {
      for (const state of machineStates) {
        telemetry.metric("compute.machines", health.machines[state], { state });
      }
      // 1 while a runner refuses new machines for want of a disk measurement (cold audit 147),
      // which AL10 pages on (B2V22). A runner too old to say writes nothing.
      if (health.diskUnmeasured !== undefined) {
        telemetry.metric(
          "compute.disk_unmeasured",
          health.diskUnmeasured ? 1 : 0
        );
      }
      const previous = lastEnded;
      lastEnded = health.ended;
      // The first sample only sets the base: a runner's count since it started is not this minute's.
      if (!previous) return;
      for (const [ending, kind] of killKinds) {
        const grew = health.ended[ending] - previous[ending];
        // A runner that restarted counts from nought again, so only growth is a kill.
        if (grew > 0) telemetry.metric("compute.kill", grew, { kind });
      }
    },
  };
}

export function gatedComputePort(
  gate: PortGate,
  telemetry: TelemetryHub
): ComputePort {
  /**
   * The pinned adapter, decided on this call with the accounting seam on its control, so what the
   * machine held lands on the cost ledger. Refused when the market no longer allows it.
   */
  const seated = async (adapter: string, ctl: Ctl) => {
    const seat = (await gate.seats("compute", action, ctl)).find(
      (candidate) => candidate.adapter === adapter
    );
    if (!seat) {
      throw new PortDeniedError([
        {
          step: "toggle",
          code: "compute.adapter_not_allowed",
          detail: "This market no longer allows the machine's runner.",
        },
      ]);
    }
    seat.used();
    return { seat, port: seat.port(), metered: seat.metered(ctl) };
  };

  const pinned = async <T>(
    id: string,
    ctl: Ctl,
    work: (port: ComputePort, machine: string, metered: Ctl) => Promise<T>
  ): Promise<T> => {
    const { adapter, machine } = parseMachineId(id);
    const { seat, port, metered } = await seated(adapter, ctl);
    try {
      return await work(port, machine, metered);
    } catch (error) {
      seat.failed(error);
      throw error;
    }
  };

  const traced = (
    ctl: Ctl,
    adapter: string,
    process: ExecProcess,
    startedAt: number
  ): ExecProcess => {
    const spanId = telemetry.newSpanId();
    const settle = (
      outcome: ComputeOutcome,
      errorTag: ComputeErrorTag | undefined
    ) => {
      const durationMs = gate.now() - startedAt;
      telemetry.metric("compute.exec_ms", durationMs, {
        market: ctl.market,
        outcome,
      });
      const trace = ctl.trace;
      if (!trace) return;
      telemetry.span({
        traceId: trace.traceId,
        spanId,
        parentSpanId: trace.parentSpanId ?? rootSpanIdOf(trace.traceId),
        name: "compute.exec",
        startedAt,
        durationMs,
        outcome: outcome === "ok" ? "ok" : "failed",
        errorTag,
        attributes: {
          market: ctl.market,
          port: "compute",
          adapter,
          outcome,
          turn_key: trace.turnKey,
          tool_call_id: trace.toolCallId,
        },
      });
    };
    const ended = process.wait().then(
      (result) => {
        const { outcome, errorTag } = outcomes[result.outcome];
        settle(outcome, errorTag);
        return result;
      },
      (cause: unknown) => {
        settle("failed", "runner_unavailable");
        throw cause;
      }
    );
    ended.catch(() => undefined);
    return { ...process, wait: () => ended };
  };

  const port: ComputePort = {
    capabilities: (ctl) =>
      gate.call("compute", action, ctl, (instance, _adapter, watched) =>
        instance.capabilities(watched)
      ),

    async ensure(input, ctl) {
      const spec = machineSpecSchema.parse(input);
      // Only `deny-all` until the presets' proxy exists, whatever a backend would say (HX15).
      if (spec.egress !== "deny-all") {
        throw new MachineRefusedError("egress_unenforceable");
      }
      const startedAt = gate.now();
      const machine = await gate.call(
        "compute",
        action,
        ctl,
        async (instance, adapter, watched) =>
          publicMachine(adapter, await instance.ensure(spec, watched))
      );
      telemetry.metric("compute.claim_ms", gate.now() - startedAt, {
        market: ctl.market,
      });
      if (machine.fresh) {
        // One machine opened for a job (HX43), as codes: its runner, its image by digest, its
        // egress and its caps. Never a command, a path, a file or what it printed.
        const { adapter } = parseMachineId(machine.id);
        await gate.ledger.record({
          type: "compute.machine_opened",
          actor: { kind: "worker" },
          subject: ctl.correlationHash,
          market: ctl.market,
          adapter,
          target: { kind: "machine", id: machine.name },
          reasonCode: digestOf(spec.template),
          decision: spec.egress,
          // The event has no field of its own for caps, so their code rides on `rule`.
          rule: capsCode(spec.limits),
          traceId: ctl.trace?.traceId,
          policyVersion: await gate.policyVersion(),
        });
      }
      telemetry.metric("compute.queue_wait_ms", machine.queuedMs, {
        market: ctl.market,
      });
      if (machine.project?.restoreMs !== undefined) {
        telemetry.metric("compute.restore_ms", machine.project.restoreMs, {
          market: ctl.market,
        });
      }
      return machine;
    },

    find: (name, ctl) =>
      gate.call("compute", action, ctl, async (instance, adapter, watched) => {
        const found = await instance.find(name, watched);
        return found && publicMachine(adapter, found);
      }),

    exec: (id, request, ctl) =>
      pinned(id, ctl, async (instance, machine, metered) => {
        const startedAt = gate.now();
        const process = await instance.exec(machine, request, metered);
        return traced(ctl, parseMachineId(id).adapter, process, startedAt);
      }),

    read: (id, path, ctl) =>
      pinned(id, ctl, (instance, machine, metered) =>
        instance.read(machine, path, metered)
      ),
    write: (id, files, ctl) =>
      pinned(id, ctl, (instance, machine, metered) =>
        instance.write(machine, files, metered)
      ),
    remove: (id, path, options, ctl) =>
      pinned(id, ctl, (instance, machine, metered) =>
        instance.remove(machine, path, options, metered)
      ),
    suspend: (id, ctl) =>
      pinned(id, ctl, (instance, machine, metered) =>
        instance.suspend(machine, metered)
      ),

    // Closing only takes away, so it reaches the runner whatever the market now allows. Where the
    // market still allows it, what the machine held to its end is on the ledger too.
    async destroy(id, ctl) {
      const { adapter, machine } = parseMachineId(id);
      const seat = (
        await gate.seats("compute", action, ctl).catch(() => [])
      ).find((candidate) => candidate.adapter === adapter);
      if (seat) {
        await seat.port().destroy(machine, seat.metered(ctl));
        return;
      }
      await gate.release("compute", adapter, ctl, (instance) =>
        instance.destroy(machine, ctl)
      );
    },

    templateExists: (template, ctl) =>
      gate.call("compute", action, ctl, (instance, _adapter, watched) =>
        instance.templateExists(template, watched)
      ),

    saveProject: (id, options, ctl) =>
      pinned(id, ctl, async (instance, machine, metered) => {
        const saved = await instance.saveProject(machine, options, metered);
        telemetry.metric("compute.snapshot_bytes", saved.bytes, {
          market: ctl.market,
        });
        return saved;
      }),

    submit: (id, job, ctl) =>
      pinned(id, ctl, (instance, machine, metered) =>
        instance.submit(machine, job, metered)
      ),
    job: (id, jobId, ctl) =>
      pinned(id, ctl, (instance, machine, metered) =>
        instance.job(machine, jobId, metered)
      ),
    cancel: (id, jobId, ctl) =>
      pinned(id, ctl, (instance, machine, metered) =>
        instance.cancel(machine, jobId, metered)
      ),

    list: (ctl) =>
      gate.call("compute", action, ctl, async (instance, adapter, watched) =>
        (await instance.list(watched)).map((summary): MachineSummary => ({
          id: publicId(adapter, summary.id),
          name: summary.name,
          state: summary.state,
          createdAt: summary.createdAt,
          deadlineAt: summary.deadlineAt,
          lastUsedAt: summary.lastUsedAt,
          project: summary.project,
        }))
      ),

    health: (ctl) =>
      gate.call("compute", action, ctl, (instance, _adapter, watched) =>
        instance.health(watched)
      ),
  };
  return port;
}
