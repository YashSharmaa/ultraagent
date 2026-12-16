/**
 * The local code runner (docs/deployment.md, "The local runner"): the Podman machine
 * `ultra-runner`, with gVisor's `runsc` as its engine's default runtime, reached through its Docker
 * API socket, with the runner's own service (`scripts/compute-service.ts`) in front of it, exactly
 * as a droplet runs it. A server reaches it through the real compute adapter, admission, placement
 * and the gVisor check inside every machine, so what runs there runs for real (decision HX180).
 *
 * The stand-in engine (`stand-in-runner.ts`) stays for unit tests and the lanes that have not moved
 * yet; a harness that says it runs on the real runner refuses to start without one, and never falls
 * back to the stand-in.
 *
 * A harness also gets the service's own client, as a second agent copy would have it: with it a
 * scripted run puts the files its scripted code "made" into the job's own machine, through the
 * port's `write`, instead of through a model's tool call, so what reaches the model stays small.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { builtCodeMachineTemplate } from "../../../agent/lib/compute/template.ts";
import { computePodClient } from "../../../compose/compute-service.ts";
import type {
  ComputePort,
  MachineSummary,
} from "../../../core/ports/compute.ts";

/** The local runner's Podman machine (`deploy/sandbox-runner/local-podman.sh` makes it). */
const localRunnerMachine = "ultra-runner";

/**
 * The engine's address: `--engine`, then `COMPUTE_ENGINE_HOST`, then the Podman machine's own
 * socket, started first when the machine is stopped. Undefined when there is no runner here.
 */
export function localEngineHost(
  given: string | undefined,
  environment: NodeJS.ProcessEnv,
  log: (line: string) => void = console.log
): string | undefined {
  const named = given ?? environment.COMPUTE_ENGINE_HOST;
  if (named !== undefined && named !== "") return named;
  const inspect = () =>
    spawnSync(
      "podman",
      [
        "machine",
        "inspect",
        localRunnerMachine,
        "--format",
        "{{.State}} {{.ConnectionInfo.PodmanSocket.Path}}",
      ],
      { encoding: "utf8", env: environment }
    );
  let found = inspect();
  if (found.status !== 0) return undefined;
  if (found.stdout.trim().startsWith("stopped")) {
    log(
      `starting the local runner: podman machine start ${localRunnerMachine}`
    );
    const started = spawnSync(
      "podman",
      ["machine", "start", localRunnerMachine],
      { encoding: "utf8", env: environment, timeout: 180_000 }
    );
    if (started.status !== 0) return undefined;
    found = inspect();
  }
  const [state = "", path = ""] = found.stdout.trim().split(/\s+/u);
  return state === "running" && path !== "" && existsSync(path)
    ? `unix://${path}`
    : undefined;
}

export interface LocalRunner {
  /** What a server needs to reach it: the service's address and secret, and the image when not the built one. */
  readonly serverEnv: Readonly<Record<string, string>>;
  /** The image every machine starts from, as the runner holds it. */
  readonly template: string;
  /** The service's own client, as an agent copy has it. */
  readonly client: ComputePort;
  /**
   * The one machine made since `since` whose `/tmp/e2e-job` holds `nonce`: a harness's own
   * mark, written by its scripted command, so another builder's machine on the same runner is
   * never taken for this run's.
   */
  machineMarked(
    nonce: string,
    since: number
  ): Promise<MachineSummary | undefined>;
  /** A command in a machine through the port's own exec, and what it printed. */
  run(machine: string, command: string): Promise<string>;
  /** Files into a machine through the port's own write, as its code would have made them. */
  put(
    machine: string,
    files: readonly { readonly path: string; readonly content: Uint8Array }[]
  ): Promise<void>;
  stop(): Promise<void>;
}

const ctlOf = (ms: number) => ({
  market: "in",
  signal: AbortSignal.timeout(ms),
});

export async function startLocalRunner(input: {
  /** The tree whose `scripts/compute-service.ts` runs as the runner's service. */
  readonly tree: string;
  readonly engineHost: string;
  readonly runnerPort: number;
  /** What the service sees: a path, a home and a temp folder, and nothing of the caller's. */
  readonly environment: NodeJS.ProcessEnv;
  /** Another build of the image the runner holds, pinned by digest. Left out, the built one. */
  readonly template?: string | undefined;
  /**
   * The service to run instead of `scripts/compute-service.ts`, with its own arguments, for
   * example one that keeps a project store.
   */
  readonly service?:
    | { readonly script: string; readonly args: readonly string[] }
    | undefined;
  /**
   * How often the service's dead-man round runs, 24 h by default. A run that lasts longer than
   * that (a replay that keeps its chat alive a day and a half) passes more, so the
   * round, which ends the machines of every service on the shared engine, never fires in it.
   */
  readonly superviseEveryMs?: number | undefined;
  readonly log?: ((chunk: string) => void) | undefined;
}): Promise<LocalRunner> {
  const podSecret = randomBytes(24).toString("hex");
  const service = spawn(
    join(input.tree, "node_modules", ".bin", "tsx"),
    // No dead-man round of its own on the shared engine: it would end the machines of every other
    // service there (a battery's, another lane's) as idle, as one did W02's hour-long job (XH10).
    [
      input.service?.script ?? "scripts/compute-service.ts",
      ...(input.service?.args ?? []),
      "--supervise-every-ms",
      String(input.superviseEveryMs ?? 24 * 60 * 60 * 1000),
    ],
    {
      cwd: input.tree,
      env: {
        ...input.environment,
        COMPUTE_POD_SECRET: podSecret,
        COMPUTE_ENGINE_HOST: input.engineHost,
        COMPUTE_SERVICE_HOST: "127.0.0.1",
        COMPUTE_SERVICE_PORT: String(input.runnerPort),
        // The local VM: 4 CPUs and 8 GiB, so machines are sized for it (`dev-vm`). Its
        // admission counts every machine on the engine, other builders' too, so it takes the whole
        // VM's memory: each machine's cap is a ceiling, and these jobs use a fraction of it.
        COMPUTE_RUNNER_NODE: "dev-vm",
        COMPUTE_RUNNER_MEMORY_MB: "8192",
        COMPUTE_RUNNER_MACHINES: "6",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  await new Promise<void>((done, fail) => {
    service.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      input.log?.(text);
      if (text.includes("listening")) done();
    });
    service.stderr.on("data", (chunk: Buffer) => {
      input.log?.(chunk.toString("utf8"));
    });
    service.once("exit", () => {
      fail(new Error("The runner service exited."));
    });
  });
  const url = `http://127.0.0.1:${String(input.runnerPort)}`;
  const client = computePodClient(url, podSecret);
  const template = input.template ?? builtCodeMachineTemplate;
  // A runner never pulls an image: one it does not hold refuses every job.
  if (!(await client.templateExists(template, ctlOf(30_000)))) {
    service.kill("SIGTERM");
    throw new Error(
      `The local runner does not hold ${template}: build it with deploy/sandbox-image/build.sh on the runner.`
    );
  }
  const serverEnv = new Map([
    ["COMPUTE_POD_URL", url],
    ["COMPUTE_POD_SECRET", podSecret],
  ]);
  if (input.template !== undefined)
    serverEnv.set("COMPUTE_TEMPLATE", input.template);
  const readText = async (machine: string, path: string) => {
    const stream = await client
      .read(machine, path, ctlOf(20_000))
      .catch(() => null);
    if (stream === null) return undefined;
    const parts: Uint8Array[] = [];
    for await (const part of stream) parts.push(part);
    return Buffer.concat(parts).toString("utf8");
  };
  return {
    serverEnv: Object.fromEntries(serverEnv),
    template,
    client,
    async machineMarked(nonce, since) {
      const machines = await client.list(ctlOf(20_000));
      const recent = machines
        .filter((machine) => machine.createdAt >= since - 5000)
        .toSorted((a, b) => b.createdAt - a.createdAt);
      for (const machine of recent) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Newest first, and almost always the first.
        const mark = await readText(machine.id, "/tmp/e2e-job");
        if (mark?.trim() === nonce) return machine;
      }
      return undefined;
    },
    async run(machine, command) {
      const running = await client.exec(
        machine,
        { command, workingDirectory: "/workspace", env: {} },
        ctlOf(60_000)
      );
      const parts: Uint8Array[] = [];
      const errors: Uint8Array[] = [];
      // Both taken as they come, so the command can finish.
      await Promise.all([
        (async () => {
          for await (const part of running.stdout) parts.push(part);
        })(),
        (async () => {
          for await (const part of running.stderr) errors.push(part);
        })(),
      ]);
      await running.wait();
      return Buffer.concat(parts).toString("utf8");
    },
    async put(machine, files) {
      await client.write(machine, files, ctlOf(120_000));
    },
    async stop() {
      service.kill("SIGTERM");
      await new Promise((done) => setTimeout(done, 200));
    },
  };
}
