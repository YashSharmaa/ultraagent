/**
 * A project's copy across an engine that cannot copy a running machine's files (decision HX170):
 * Podman under gVisor answers 404 for every path out of a machine and 500 for every copy into one,
 * so the runner reads the workspace as a tar from inside, with every other process of the machine
 * stopped while it does and continued however it ends, and puts a copy back by `tar` from stdin.
 * The engine here runs nothing; the same path ran on a Podman runner under `runsc`
 * (W01).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import {
  ProjectUnavailableError,
  defaultMachineLimits,
  machineSpecSchema,
} from "@core/ports/compute";
import {
  makeTar,
  readTar,
  startFakeDockerEngine,
} from "@tests/helpers/fake-docker-engine";
import type {
  ExecCall,
  FakeDockerEngine,
} from "@tests/helpers/fake-docker-engine";
import { engineUpgradeFor } from "@compose/compute-service";
import { createRunnerPort } from "@adapters/compute/compute-runner/port";
import { boundaryProbeScript } from "@adapters/compute/compute-runner/scripts";

const template = `registry.example/sandbox@sha256:${"c".repeat(64)}`;
const ctl: Ctl = { market: "in", signal: new AbortController().signal };
let engine: FakeDockerEngine;
let names = 0;
let tarExit = 0;
const seen: string[] = [];

/** The workspace's files as the tar inside the machine would write them, named from `./`. */
function workspaceTar(call: ExecCall) {
  const entries = [...call.container.files.entries()]
    .filter(
      ([path]) =>
        path.startsWith("/workspace/") && !path.startsWith("/workspace/.cache")
    )
    .map(([path, entry]) => ({
      name: `./${path.slice("/workspace/".length)}`,
      bytes: entry.kind === "file" ? entry.bytes : undefined,
      mode: entry.mode,
      directory: entry.kind === "dir",
    }));
  return makeTar(entries);
}

beforeAll(async () => {
  engine = await startFakeDockerEngine();
  engine.addImage(template, { user: "1000:1000", home: "/home/sandbox" });
  engine.respond((call) => {
    if (call.command === boundaryProbeScript()) {
      return {
        exitCode: 0,
        stdout:
          "kernel=4.19.0-gvisor\nuid=1000\nboot=[ 0.000000] Starting gVisor...\nnet=\nbash=yes\n",
      };
    }
    if (call.command.includes("tar --create")) {
      seen.push("tar-out");
      return { exitCode: tarExit, stdout: workspaceTar(call) };
    }
    if (call.command.includes("kill -CONT -1")) {
      seen.push("continue");
      return { exitCode: 0 };
    }
    if (call.command.includes("tar --extract")) {
      seen.push("tar-in");
      const writes = Object.fromEntries(
        readTar(call.stdin)
          .filter((entry) => !entry.directory)
          .map((entry) => [
            `/workspace/${entry.name.replace(/^\.\//u, "")}`,
            entry.bytes,
          ])
      );
      return { exitCode: 0, writes };
    }
    return undefined;
  });
});
afterAll(async () => {
  await engine.stop();
});

function runner() {
  const host = engine.origin.replace("http://", "tcp://");
  return createRunnerPort(
    { env: { COMPUTE_ENGINE_HOST: host }, fetch, now: Date.now },
    // A command's stdin goes over the engine's upgraded connection, as a write from inside needs.
    { upgrade: engineUpgradeFor(host) }
  );
}

function spec() {
  names += 1;
  return machineSpecSchema.parse({
    name: names.toString(16).padStart(32, "0"),
    template,
    limits: defaultMachineLimits,
    env: {},
  });
}

/** As Podman answers a gVisor machine: nothing found out of it, and no copy into it. */
function likePodman(times: number) {
  engine.failNext("GET", /\/archive/u, 404, "no such file or directory", times);
  engine.failNext(
    "PUT",
    /\/archive/u,
    500,
    "copier: put: mkdir /workspace: read-only file system",
    times
  );
}

async function collect(stream: AsyncIterable<Uint8Array>) {
  const parts: Uint8Array[] = [];
  for await (const part of stream) parts.push(part);
  return Buffer.concat(parts);
}

const encode = (text: string) => new TextEncoder().encode(text);

describe("a project's copy through an engine that cannot copy a running machine", () => {
  it("reads the workspace from inside, every other process stopped and then continued, and puts it back from stdin", async () => {
    const port = runner();
    likePodman(4);
    const from = await port.ensure(spec(), ctl);
    await port.write(
      from.id,
      [
        {
          path: "/workspace/data/march.csv",
          content: encode("date,amount\n2026-03-01,12.50\n"),
        },
        {
          path: "/workspace/projects/bank-abc123/report.py",
          content: encode("print('ok')\n"),
        },
        { path: "/workspace/.cache/pip/junk", content: encode("left behind") },
      ],
      ctl
    );
    seen.length = 0;
    const copy = await collect(await port.exportWorkspace(from.id, ctl));
    expect(seen).toEqual(["tar-out", "continue"]);
    const entries = readTar(copy).filter((entry) => !entry.directory);
    expect(entries.map((entry) => entry.name).toSorted()).toEqual([
      "data/march.csv",
      "projects/bank-abc123/report.py",
    ]);
    const to = await port.ensure(spec(), ctl);
    seen.length = 0;
    await port.importWorkspace(to.id, copy, ctl);
    expect(seen).toEqual(["tar-in"]);
    const back = await port.read(to.id, "/workspace/data/march.csv", ctl);
    expect(back === null ? "" : (await collect(back)).toString("utf8")).toBe(
      "date,amount\n2026-03-01,12.50\n"
    );
  });

  it("thaws a frozen machine to read it, and fails the copy rather than tear it", async () => {
    const port = runner();
    likePodman(4);
    const machine = await port.ensure(spec(), ctl);
    await port.write(
      machine.id,
      [{ path: "/workspace/a.txt", content: encode("a") }],
      ctl
    );
    await port.suspend(machine.id, ctl);
    const copy = await collect(await port.exportWorkspace(machine.id, ctl));
    expect(readTar(copy).map((entry) => entry.name)).toContain("a.txt");
    tarExit = 1;
    seen.length = 0;
    await expect(
      collect(await port.exportWorkspace(machine.id, ctl))
    ).rejects.toBeInstanceOf(ProjectUnavailableError);
    // Whatever the copy did, every process of the machine was continued.
    expect(seen).toEqual(["tar-out", "continue"]);
    tarExit = 0;
  });
});
