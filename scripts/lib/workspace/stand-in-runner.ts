/**
 * The real runner, stood in for on this machine, as `scripts/e2e-workspace.ts` starts it: the
 * stand-in Docker Engine (`tests/helpers/fake-docker-engine.ts`), which runs nothing, behind the
 * runner's own service (`scripts/compute-service.ts`), so a server reaches it through the real
 * compute adapter, admission and placement. The gVisor probe is answered here, so a machine starts;
 * a scenario installs a responder for its own command. What a real kernel would decide waits on the
 * real runner.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { startFakeDockerEngine } from "../../../tests/helpers/fake-docker-engine.ts";
import type {
  ExecCall,
  ExecResponder,
} from "../../../tests/helpers/fake-docker-engine.ts";

/** What a gVisor kernel prints for each key of the runner's probe. It says nothing of a real kernel. */
const standInKernel = new Map([
  ["kernel", "4.4.0"],
  ["uid", "1000"],
  ["boot", "[    0.000000] Starting gVisor..."],
  ["net", ""],
]);

export async function startStandInRunner(input: {
  /** The tree whose `scripts/compute-service.ts` runs as the runner's service. */
  readonly tree: string;
  readonly enginePort: number;
  readonly runnerPort: number;
  /** What the service sees: a path, a home and a temp folder, and nothing of the caller's. */
  readonly environment: NodeJS.ProcessEnv;
  readonly log?: ((chunk: string) => void) | undefined;
}) {
  const engine = await startFakeDockerEngine(input.enginePort);
  const template = `registry.example/sandbox@sha256:${"e".repeat(64)}`;
  engine.addImage(template, { user: "1000:1000", home: "/home/sandbox" });
  engine.respond((call: ExecCall) => {
    if (!call.command.includes("printf 'kernel=%s")) return undefined;
    const keys = [...call.command.matchAll(/printf '([a-z_]+)=%s/gu)].map(
      ([, key]) => key ?? ""
    );
    return {
      exitCode: 0,
      stdout: `${keys.map((key) => `${key}=${standInKernel.get(key) ?? ""}`).join("\n")}\nbash=yes\n`,
    };
  });
  const podSecret = randomBytes(24).toString("hex");
  const service = spawn(
    join(input.tree, "node_modules", ".bin", "tsx"),
    ["scripts/compute-service.ts"],
    {
      cwd: input.tree,
      env: {
        ...input.environment,
        COMPUTE_POD_SECRET: podSecret,
        COMPUTE_ENGINE_HOST: `tcp://127.0.0.1:${String(input.enginePort)}`,
        COMPUTE_SERVICE_HOST: "127.0.0.1",
        COMPUTE_SERVICE_PORT: String(input.runnerPort),
        // The founders' first runner (plan 10.5): with no node named, no machine is ever placed.
        COMPUTE_RUNNER_NODE: "gp-8-32",
        COMPUTE_RUNNER_MEMORY_MB: "32768",
        COMPUTE_RUNNER_MACHINES: "16",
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
  return {
    engine,
    template,
    /** What a server needs to reach it: its address, its secret and the image's digest. */
    serverEnv: {
      COMPUTE_POD_URL: `http://127.0.0.1:${String(input.runnerPort)}`,
      COMPUTE_POD_SECRET: podSecret,
      COMPUTE_TEMPLATE: template,
    },
    respond: (responder: ExecResponder) => engine.respond(responder),
    async stop() {
      service.kill("SIGTERM");
      await engine.stop();
    },
  };
}
