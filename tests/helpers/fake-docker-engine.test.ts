/**
 * The fake engine speaks the Engine API the way a daemon does, so a check that passes against it
 * says something about what a real runner would be asked. Each case here is a behaviour of the
 * real daemon's API (v1.47) or of eve's own Docker binding's plumbing, which `MachineSandbox` is
 * written from: read with `exit 43` when absent, write through `cat >` from stdin, `rm --`.
 */
import { connect } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import {
  makeTar,
  readDockerFrames,
  readTar,
  startFakeDockerEngine,
} from "./fake-docker-engine";
import type { FakeDockerEngine } from "./fake-docker-engine";

const image = `registry.example/sandbox@sha256:${"a".repeat(64)}`;
let engine: FakeDockerEngine;

beforeAll(async () => {
  engine = await startFakeDockerEngine();
  engine.addImage(image, { user: "1000:1000", home: "/home/sandbox" });
});
afterAll(async () => {
  await engine.stop();
});

const call = async (method: string, path: string, body?: JsonValue) => {
  const response = await fetch(`${engine.origin}/v1.47${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text === "" ? {} : jsonObjectSchema.catch({}).parse(JSON.parse(text)),
    list: text.startsWith("[") ? text : "",
  };
};

/** `POST /exec/{id}/start` over an upgraded connection, writing stdin and half-closing, as `docker exec -i` does. */
function startWithStdin(id: string, stdin: Uint8Array) {
  const { port } = new URL(engine.origin);
  return new Promise<{ status: string; frames: Buffer }>((resolve, reject) => {
    const socket = connect(Number(port), "127.0.0.1", () => {
      const body = JSON.stringify({ Detach: false, Tty: false });
      socket.write(
        `POST /v1.47/exec/${id}/start HTTP/1.1\r\nHost: docker\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Type: application/json\r\nContent-Length: ${String(body.length)}\r\n\r\n${body}`
      );
      socket.write(stdin);
      socket.end();
    });
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("error", reject);
    socket.on("close", () => {
      const all = Buffer.concat(chunks);
      const split = all.indexOf("\r\n\r\n");
      resolve({
        status: all.subarray(0, all.indexOf("\r\n")).toString("utf8"),
        frames: all.subarray(split + 4),
      });
    });
  });
}

async function running(
  name: string,
  hostConfig: Record<string, JsonValue> = {}
) {
  const created = await call("POST", `/containers/create?name=${name}`, {
    Image: image,
    User: "1000:1000",
    WorkingDir: "/workspace",
    HostConfig: { Runtime: "runsc", NetworkMode: "none", ...hostConfig },
  });
  const id = z.string().parse(created.body.Id);
  await call("POST", `/containers/${id}/start`);
  return id;
}

/** One command, with stdin over an upgraded connection when there is any; the upgrade's status rides along. */
async function exec(id: string, cmd: readonly string[], stdin?: Uint8Array) {
  const made = await call("POST", `/containers/${id}/exec`, {
    Cmd: [...cmd],
    AttachStdin: stdin !== undefined,
    AttachStdout: true,
    AttachStderr: true,
  });
  const execId = z.string().parse(made.body.Id);
  const started =
    stdin === undefined
      ? await fetch(`${engine.origin}/v1.47/exec/${execId}/start`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ Detach: false, Tty: false }),
        }).then(async (response) => ({
          status: `HTTP/1.1 ${String(response.status)}`,
          kind: response.headers.get("content-type") ?? "",
          frames: Buffer.from(await response.arrayBuffer()),
        }))
      : {
          ...(await startWithStdin(execId, stdin)),
          kind: "application/vnd.docker.multiplexed-stream",
        };
  const inspected = await call("GET", `/exec/${execId}/json`);
  return {
    ...readDockerFrames(started.frames),
    status: started.status,
    kind: started.kind,
    exitCode: inspected.body.ExitCode,
  };
}

const quote = (value: string) => `'${value.replaceAll("'", String.raw`'\''`)}'`;
const readOf = (path: string) => [
  "bash",
  "-lc",
  `if [ -e ${quote(path)} ]; then exec cat ${quote(path)}; else exit 43; fi`,
];
const writeOf = (path: string) => [
  "bash",
  "-lc",
  `mkdir -p ${quote(path.slice(0, path.lastIndexOf("/")))} && cat > ${quote(path)}`,
];
const wrapped = (command: string) => [
  "bash",
  "-c",
  `echo "$$" > ${quote("/tmp/.eve-sbx-spawn-1.pid")}; bash -lc ${quote(command)}; status=$?; rm -f ${quote("/tmp/.eve-sbx-spawn-1.pid")}; exit $status`,
];

describe("the fake Docker engine", () => {
  it("says what a daemon says about itself, with gVisor's runtime as its default", async () => {
    const ping = await fetch(`${engine.origin}/_ping`);
    expect(await ping.text()).toBe("OK");
    expect(ping.headers.get("api-version")).toBe("1.47");
    const info = await call("GET", "/info");
    expect(info.body.DefaultRuntime).toBe("runsc");
    expect(Object.keys(jsonObjectSchema.parse(info.body.Runtimes))).toContain(
      "runsc"
    );
  });

  it("records the create body exactly as it came, and refuses a name in use with the daemon's words", async () => {
    await running("machine-a", { CapDrop: ["ALL"], ReadonlyRootfs: true });
    expect(engine.createBodies().at(-1)?.HostConfig).toMatchObject({
      Runtime: "runsc",
      CapDrop: ["ALL"],
      ReadonlyRootfs: true,
    });
    const again = await call("POST", "/containers/create?name=machine-a", {
      Image: image,
    });
    expect(again.status).toBe(409);
    expect(z.string().parse(again.body.message)).toMatch(/is already in use/u);
  });

  it("refuses an image it does not hold and a runtime it does not have", async () => {
    const noImage = await call("POST", "/containers/create?name=b1", {
      Image: "unknown:latest",
    });
    const noRuntime = await call("POST", "/containers/create?name=b2", {
      Image: image,
      HostConfig: { Runtime: "kata" },
    });
    expect([noImage.status, noRuntime.status]).toEqual([404, 400]);
  });

  it("moves bytes with eve's own plumbing: write from stdin, read back, 43 when absent, rm", async () => {
    const id = await running("machine-c");
    const path = "/workspace/in/it's here.csv";
    const wrote = await exec(
      id,
      writeOf(path),
      new TextEncoder().encode("a,b\n1,2\n")
    );
    expect([wrote.status, wrote.exitCode]).toEqual([
      "HTTP/1.1 101 UPGRADED",
      0,
    ]);
    const read = await exec(id, readOf(path));
    expect(read.kind).toBe("application/vnd.docker.multiplexed-stream");
    expect(read.stdout.toString("utf8")).toBe("a,b\n1,2\n");
    expect((await exec(id, readOf("/workspace/none"))).exitCode).toBe(43);
    expect(
      (await exec(id, ["rm", "-rf", "--", "/workspace/in"])).exitCode
    ).toBe(0);
    expect((await exec(id, ["rm", "--", "/workspace/in"])).exitCode).toBe(1);
  });

  it("runs no code: a command nobody answers is 127 and says so, and a responder answers the rest", async () => {
    const id = await running("machine-d");
    const refused = await exec(id, wrapped("python3 -c 'print(1)'"));
    expect(refused.exitCode).toBe(127);
    expect(refused.stderr.toString("utf8")).toMatch(/runs no code/u);
    const stop = engine.respond((seen) =>
      seen.command.startsWith("python3 summarise.py")
        ? {
            exitCode: 0,
            stdout: "rows 1500\n",
            writes: { "/workspace/out/summary.xlsx": "made" },
          }
        : undefined
    );
    const answered = await exec(id, wrapped("python3 summarise.py in.csv"));
    stop();
    expect(answered.stdout.toString("utf8")).toBe("rows 1500\n");
    expect(
      engine.containers.get(id)?.files.has("/workspace/out/summary.xlsx")
    ).toBe(true);
    expect(
      (await exec(id, wrapped('printf %s "$HOME"'))).stdout.toString("utf8")
    ).toBe("/home/sandbox");
  });

  it("answers a command eve's bash tool runs through its launcher as the command itself", async () => {
    const id = await running("machine-launcher");
    const command = "workspace-job WS-13 'a quoted part'";
    // eve's own launcher (rc.4 on): it can leave a command running past its yield, and relays
    // the command's output and exit code when it ends.
    const launched = [
      String.raw`if command -v bash >/dev/null 2>&1 && kill -0 "$$" 2>/dev/null; then`,
      `  set -- ${quote("/tmp/.eve/jobs/ab12cd34")} ${quote(command)}`,
      `  eval ${quote('d=$1\nmkdir -p "$d" 2>/dev/null || { eval "$2"; exit; }')}`,
      "fi",
      `eval ${quote(command)}`,
    ].join("\n");
    const heard: string[] = [];
    const stop = engine.respond((seen) => {
      heard.push(seen.command);
      return seen.command === command
        ? { exitCode: 0, stdout: "made 1 file\n" }
        : undefined;
    });
    const answered = await exec(id, wrapped(launched));
    stop();
    expect(heard).toEqual([command]);
    expect(answered.exitCode).toBe(0);
    expect(answered.stdout.toString("utf8")).toBe("made 1 file\n");
  });

  it("keeps a read-only root read-only, and lets the workspace mount be written", async () => {
    const id = await running("machine-e", {
      ReadonlyRootfs: true,
      Mounts: [{ Type: "bind", Source: "/srv/slots/7", Target: "/workspace" }],
      Tmpfs: { "/tmp": "size=64m,noexec" },
    });
    const outside = await exec(
      id,
      writeOf("/usr/local/bin/tool"),
      new Uint8Array([1])
    );
    const inside = await exec(
      id,
      writeOf("/workspace/ok.bin"),
      new Uint8Array([1])
    );
    expect([outside.exitCode, inside.exitCode]).toEqual([1, 0]);
    const put = await fetch(
      `${engine.origin}/containers/${id}/archive?path=/`,
      {
        method: "PUT",
        headers: { "content-type": "application/x-tar" },
        body: makeTar([{ name: "etc-passwd", bytes: new Uint8Array([1]) }]),
      }
    );
    expect(put.status).toBe(403);
  });

  it("round-trips a tar through the archive endpoints with the path's stat in a header", async () => {
    const id = await running("machine-f");
    const long = `${"deep/".repeat(30)}file.txt`;
    const put = await fetch(
      `${engine.origin}/containers/${id}/archive?path=/workspace`,
      {
        method: "PUT",
        headers: { "content-type": "application/x-tar" },
        body: makeTar([
          { name: "out", directory: true },
          { name: "out/a.txt", bytes: new TextEncoder().encode("alpha") },
          { name: long, bytes: new TextEncoder().encode("beta") },
        ]),
      }
    );
    expect(put.status).toBe(200);
    const got = await fetch(
      `${engine.origin}/containers/${id}/archive?path=/workspace/out`
    );
    const stat = z
      .object({ name: z.string(), mode: z.number() })
      .parse(
        JSON.parse(
          Buffer.from(
            got.headers.get("x-docker-container-path-stat") ?? "",
            "base64"
          ).toString("utf8")
        )
      );
    expect(stat.name).toBe("out");
    expect(stat.mode).toBeGreaterThanOrEqual(0x80_00_00_00);
    const entries = readTar(new Uint8Array(await got.arrayBuffer()));
    expect(entries.find((entry) => entry.name === "out/a.txt")?.bytes).toEqual(
      new TextEncoder().encode("alpha")
    );
    const deep = await fetch(
      `${engine.origin}/containers/${id}/archive?path=/workspace/${long}`
    );
    expect(readTar(new Uint8Array(await deep.arrayBuffer()))[0]?.bytes).toEqual(
      new TextEncoder().encode("beta")
    );
    const missing = await fetch(
      `${engine.origin}/containers/${id}/archive?path=/workspace/none`
    );
    expect(missing.status).toBe(404);
  });

  it("lists by label, reports an OOM kill, and removes only with force while running", async () => {
    const created = await call("POST", "/containers/create?name=machine-g", {
      Image: image,
      Labels: { "oi.compute": "1", "oi.machine": "g" },
    });
    const id = z.string().parse(created.body.Id);
    await call("POST", `/containers/${id}/start`);
    const filters = encodeURIComponent(
      JSON.stringify({ label: ["oi.compute=1"] })
    );
    const listed = await call("GET", `/containers/json?filters=${filters}`);
    expect(listed.list).toContain("/machine-g");
    expect((await call("DELETE", `/containers/${id}`)).status).toBe(409);
    engine.oomKill(id);
    const inspected = await call("GET", `/containers/${id}/json`);
    expect(inspected.body.State).toMatchObject({
      OOMKilled: true,
      ExitCode: 137,
      Running: false,
    });
    expect(
      engine.events.some(
        (event) => event.Action === "oom" && event.Actor.ID === id
      )
    ).toBe(true);
    expect((await call("DELETE", `/containers/${id}?force=1`)).status).toBe(
      204
    );
    expect((await call("GET", `/containers/${id}/json`)).status).toBe(404);
  });

  it("fails an endpoint on request, the way a daemon under trouble would", async () => {
    engine.failNext(
      "POST",
      /^\/containers\/create$/u,
      500,
      "Error response from daemon: no space left on device"
    );
    const created = await call("POST", "/containers/create?name=machine-h", {
      Image: image,
    });
    expect(created.status).toBe(500);
    expect(z.string().parse(created.body.message)).toMatch(/no space left/u);
  });
});
