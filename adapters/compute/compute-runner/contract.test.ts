/**
 * The runner's engine adapter's contract, with the fake Docker Engine behind it: every request goes
 * to the engine's own address, and no correlation hash, trace, turn or other identity field crosses
 * the wire, whatever a machine is asked to do.
 */
import { afterAll, beforeAll } from "vitest";
import { defaultMachineLimits, machineSpecSchema } from "@core/ports/compute";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { startFakeDockerEngine } from "@tests/helpers/fake-docker-engine";
import type { FakeDockerEngine } from "@tests/helpers/fake-docker-engine";
import { computeRunnerDefinition } from "./definition";
import { boundaryProbeScript } from "./scripts";

const template = `registry.example/sandbox@sha256:${"c".repeat(64)}`;
let engine: FakeDockerEngine;
const port = 58_102;

beforeAll(async () => {
  engine = await startFakeDockerEngine(port);
  engine.addImage(template, { user: "1000:1000", home: "/home/sandbox" });
  engine.respond((call) =>
    call.command === boundaryProbeScript()
      ? {
          exitCode: 0,
          stdout: "kernel=4.19.0-gvisor\nuid=1000\nnet=lo \nbash=yes\n",
        }
      : call.command === "echo hi"
        ? { exitCode: 0, stdout: "hi\n" }
        : undefined
  );
});
afterAll(async () => {
  await engine.stop();
});

describeAdapterContract("compute-runner", {
  definition: computeRunnerDefinition,
  env: { COMPUTE_ENGINE_HOST: `tcp://127.0.0.1:${String(port)}` },
  market: "in",
  expectedHost: `127.0.0.1:${String(port)}`,
  // The engine is the fake one, over real HTTP: the contract's own capture sits in front of it.
  respond: (request) =>
    fetch(
      `${engine.origin}${new URL(request.url).pathname}${new URL(request.url).search}`,
      {
        method: request.method,
        headers: request.headers,
        body: ["GET", "HEAD"].includes(request.method)
          ? undefined
          : request.body,
      }
    ),
  exercise: async (compute, ctl) => {
    const machine = await compute.ensure(
      machineSpecSchema.parse({
        name: "f".repeat(32),
        template,
        limits: defaultMachineLimits,
        env: { AI_AGENT: "eve" },
      }),
      ctl
    );
    await compute.write(
      machine.id,
      [
        {
          path: "/workspace/in/notes.txt",
          content: new TextEncoder().encode("plain words"),
        },
      ],
      ctl
    );
    const bytes = await compute.read(
      machine.id,
      "/workspace/in/notes.txt",
      ctl
    );
    // Read to the end, so the whole exchange is on the wire.
    await Array.fromAsync(bytes ?? []);
    const running = await compute.exec(
      machine.id,
      { command: "echo hi", workingDirectory: "/workspace", env: {} },
      ctl
    );
    await Promise.all([
      Array.fromAsync(running.stdout),
      Array.fromAsync(running.stderr),
      running.wait(),
    ]);
    await compute.list(ctl);
    await compute.destroy(machine.id, ctl);
  },
});
