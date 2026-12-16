/**
 * A code job, end to end, on the tunnelled host's own stack (decision AH29): `server.sh
 * code-proof` mounts this file at /app/deploy/au-host/code-proof.ts inside the stack's own image (which
 * holds no kit of its own) and runs it as a one-off `ctl` container with the stack's env and on its
 * network, so every call goes the way the agent's own go: the market's gated compute port
 * (`productionComposition.stackFor(market).compute`, the ledger's `compute` rows included), the
 * stack's compute service at COMPUTE_POD_URL, the runner's gVisor engine, the image COMPUTE_TEMPLATE
 * pins.
 *
 *   node_modules/.bin/tsx deploy/au-host/code-proof.ts [market]
 *
 * It runs as the stack's listed founder at `internal` (see `founder` below). It checks, and prints one line each and nothing anyone wrote (every file in it is made up here):
 *
 *   kernel    a machine sees gVisor from inside (`uname -r`), as the machine's user, not root
 *   job       the code agent's recipe path (`openRecipeMachine` and `runRecipeIn`, as a kept recipe
 *             runs): a script reads a CSV brought into /workspace/in and writes an .xlsx and a .csv
 *   opens     those two files, as they came off the machine, open: the .xlsx in openpyxl and the
 *             .csv in Python's csv, in a second machine, with the figures they should hold
 *   network   from inside: a TCP connect to 1.1.1.1:443, a name lookup, and a connect to the
 *             compute service's own address all fail
 *   timeout   a command past its own time limit is stopped by the runner (`timeout`), and a recipe
 *             past its wall time ends as `timeout`, its process gone
 *
 * Every machine it claims is destroyed before it exits, whatever happened. Exit 0 only when every
 * check passed.
 */
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { Ctl } from "@core/ports/common";
import { recipeSpecSchema } from "@core/compute/recipes";
import type { RecipeInput } from "@core/compute/recipes";
import { recipeMachine } from "../../agent/lib/compute/recipe-runs";
import { openRecipeMachine } from "../../agent/lib/compute/recipe-machine";
import type { RecipeMachine } from "../../agent/lib/compute/recipe-run";
import { runRecipeIn } from "../../agent/lib/compute/recipe-run";
import { processEnvironment } from "../../shared/environment/process";
import { productionComposition } from "../../compose/production";

const podUrl = processEnvironment().COMPUTE_POD_URL ?? "http://compute:3300";

const market = process.argv[2] ?? "in";
const results: {
  readonly check: string;
  readonly ok: boolean;
  readonly line: string;
}[] = [];
const note = (check: string, ok: boolean, line: string) => {
  results.push({ check, ok, line });
  console.log(`${ok ? "PASS" : "FAIL"} ${check}: ${line}`);
};

/**
 * At `internal` the gate serves the listed founders alone (`internalSubject`), and the agent's own
 * calls carry the asking founder's subject hash: so do these, the first listed one's, as that
 * founder's own code job would. Never printed. Its `compute` rows land in this host's database,
 * which the cut-over's restore drops and makes again (C7).
 */
const [founder] = productionComposition.internalSubjects().hashes;
if (founder === undefined) {
  console.log(
    "FAIL setup: no INTERNAL_SUBJECTS on this host, so no machine is served"
  );
  process.exit(1);
}
const ctlFor = (ms: number): Ctl => ({
  market,
  signal: AbortSignal.timeout(ms),
  correlationHash: founder,
});
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const sha = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex").slice(0, 16);
const runKey = () => `au-code-proof-${randomBytes(12).toString("hex")}`;

async function readAll(machine: RecipeMachine, path: string) {
  const stream = await machine.readFile({
    path,
    signal: AbortSignal.timeout(30_000),
  });
  if (stream === null) return undefined;
  const parts: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A stream is read chunk by chunk.
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
  }
  return Buffer.concat(parts);
}

const made = recipeMachine(market);
if (made === undefined) {
  console.log(
    "FAIL setup: COMPUTE_TEMPLATE names no pinned image, so no machine can start"
  );
  process.exit(1);
}
const { compute, template, limits } = made;
console.log(
  `market ${market}; template ${template.slice(0, 19)}...; runner ${podUrl}`
);
if (
  !(await compute.templateExists(template, ctlFor(30_000)).catch(() => false))
) {
  console.log(
    "FAIL setup: the runner does not hold the template (build and load the image first)"
  );
  process.exit(1);
}

// One machine, straight through the gated port, for what a recipe's drained streams cannot show.
const direct = await compute.ensure(
  {
    name: randomBytes(16).toString("hex"),
    template,
    egress: "deny-all",
    limits: { ...limits, wallMs: 10 * 60_000, idleMs: 5 * 60_000 },
    env: {},
  },
  ctlFor(120_000)
);
/** A command in the direct machine, under its own time limit, and what it printed. */
async function run(command: string, timeoutMs = 170_000) {
  const started = Date.now();
  const running = await compute.exec(
    direct.id,
    {
      command,
      workingDirectory: "/workspace",
      env: {},
      timeoutMs,
    },
    ctlFor(180_000)
  );
  const out: Uint8Array[] = [];
  await Promise.all([
    (async () => {
      for await (const part of running.stdout) out.push(part);
    })(),
    // Drained, nothing kept but a count, so the child never blocks on a full pipe.
    (async () => {
      let bytes = 0;
      for await (const part of running.stderr) bytes += part.byteLength;
      return bytes;
    })(),
  ]);
  const ended = await running.wait();
  return {
    ...ended,
    stdout: Buffer.concat(out).toString("utf8"),
    tookMs: Date.now() - started,
  };
}

try {
  // 1. The kernel the machine sees, and who it runs as.
  const kernel = await run(
    "uname -r; uname -v; id -u; dmesg 2>/dev/null | head -n 1 || true"
  );
  const [release = "", version = "", uid = "", first = ""] =
    kernel.stdout.split("\n");
  note(
    "kernel",
    kernel.exitCode === 0 && release.includes("gvisor") && uid === "1000",
    `uname -r "${release}", uname -v "${version}", uid ${uid}${first ? `, dmesg "${first}"` : ""}`
  );

  // 2. The network from inside: nothing answers, not even the compute service's own address.
  const pod = new URL(podUrl);
  const net = await run(
    `python3 -E -s -B - <<'EOF'
import socket
def tcp(host, port):
    try:
        socket.create_connection((host, port), timeout=5).close()
        return "connected"
    except OSError as e:
        return type(e).__name__ + ":" + str(e.errno)
def name(host):
    try:
        socket.getaddrinfo(host, 443)
        return "resolved"
    except OSError as e:
        return type(e).__name__
print("tcp 1.1.1.1:443", tcp("1.1.1.1", 443))
print("dns example.com", name("example.com"))
print("tcp ${pod.hostname}:${pod.port || "80"}", tcp("${pod.hostname}", ${pod.port || "80"}))
print("interfaces", " ".join(sorted(n for _, n in socket.if_nameindex())))
EOF`
  );
  const netLines = net.stdout.trim().split("\n");
  note(
    "network",
    net.exitCode === 0 &&
      netLines.length === 4 &&
      !net.stdout.includes("connected") &&
      !net.stdout.includes("resolved"),
    netLines.join("; ")
  );

  // 3. A command past its own limit: the runner stops it.
  const slow = await run("sleep 120; echo should-not-print", 5000);
  note(
    "timeout (command)",
    slow.outcome === "timeout" &&
      !slow.stdout.includes("should-not-print") &&
      slow.tookMs < 30_000,
    `sleep 120 with a 5 s limit: outcome ${slow.outcome}, exit ${String(slow.exitCode)}, ended after ${String(slow.tookMs)} ms`
  );
  // `[s]leep`: the pattern matches the command, never the shell that greps for it.
  const after = await run(
    "sleep 2; ps -eo pid,ppid,stat,args | grep '[s]leep 120' || true"
  );
  const leftLines = after.stdout.trim().split("\n").filter(Boolean);
  note(
    "timeout (left behind)",
    leftLines.length === 0,
    `processes of that command left in the machine 2 s later: ${String(leftLines.length)}${leftLines.length > 0 ? ` (${leftLines.join("; ")})` : ""}`
  );
} finally {
  await compute.destroy(direct.id, ctlFor(60_000)).catch(() => undefined);
}

// 4. The code agent's recipe path: a CSV in, an .xlsx and a .csv out.
const csvIn =
  "region,month,amount\nNSW,2026-10,1200.50\nVIC,2026-10,980.25\nNSW,2026-11,1500.00\nQLD,2026-11,410.75\n";
const job = recipeSpecSchema.parse({
  name: "au host code proof",
  runtime: "python",
  entry: "main.py",
  inputs: [
    {
      kind: "same_file",
      as: "sales.csv",
      sha256: createHash("sha256").update(csvIn).digest("hex"),
      label: "made-up sales",
    },
  ],
  made: [
    { path: "out/totals.xlsx", title: "Totals by region" },
    { path: "out/totals.csv", title: "Totals by region (CSV)" },
  ],
  wallSeconds: 120,
});
const mainPy = `import csv, os
from collections import defaultdict
from openpyxl import Workbook
totals = defaultdict(float)
with open(os.path.join(os.environ["RECIPE_IN"], "sales.csv"), newline="") as f:
    for row in csv.DictReader(f):
        totals[row["region"]] += float(row["amount"])
rows = sorted(totals.items())
out = os.environ["RECIPE_OUT"]
with open(os.path.join(out, "totals.csv"), "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["region", "total"])
    for region, total in rows:
        w.writerow([region, f"{total:.2f}"])
wb = Workbook()
ws = wb.active
ws.title = "Totals"
ws.append(["region", "total"])
for region, total in rows:
    ws.append([region, round(total, 2)])
ws.append(["all", f"=SUM(B2:B{len(rows) + 1})"])
wb.save(os.path.join(out, "totals.xlsx"))
`;
const bring = async (each: RecipeInput) =>
  each.as === "sales.csv"
    ? { outcome: "brought" as const, bytes: encoder.encode(csvIn) }
    : { outcome: "missing" as const };

let madeFiles: { name: string; bytes: Uint8Array }[] = [];
{
  const opened = await openRecipeMachine({
    compute,
    template,
    limits,
    runKey: runKey(),
    ctl: ctlFor(10 * 60_000),
  });
  if (opened.outcome !== "open") {
    note("job", false, `no machine: ${opened.outcome}`);
  } else {
    try {
      const ran = await runRecipeIn({
        machine: opened.machine,
        spec: job,
        files: [{ path: "main.py", text: mainPy }],
        bring,
        signal: AbortSignal.timeout(5 * 60_000),
      });
      if (ran.outcome === "done") {
        madeFiles = ran.made.map((each) => ({
          name: each.name,
          bytes: each.bytes,
        }));
        note(
          "job",
          ran.made.length === 2,
          `done in ${String(ran.ms)} ms; made ${ran.made.map((each) => `${each.name} (${String(each.bytes.byteLength)} bytes, sha256 ${sha(each.bytes)}...)`).join(", ")}`
        );
      } else {
        note("job", false, `failed: ${ran.failure} after ${String(ran.ms)} ms`);
      }
    } finally {
      await opened.close();
    }
  }
}

// 5. The two files open, read in a machine of their own from the bytes that came off the first.
if (madeFiles.length === 2) {
  const xlsx =
    madeFiles.find((each) => each.name === "totals.xlsx")?.bytes ??
    new Uint8Array();
  const zipMagic = xlsx[0] === 0x50 && xlsx[1] === 0x4b;
  const checkPy = `import csv, json, os, zipfile
from openpyxl import load_workbook
inn, out = os.environ["RECIPE_IN"], os.environ["RECIPE_OUT"]
z = zipfile.ZipFile(os.path.join(inn, "totals.xlsx"))
wb = load_workbook(os.path.join(inn, "totals.xlsx"))
ws = wb["Totals"]
cells = [[c.value for c in row] for row in ws.iter_rows()]
with open(os.path.join(inn, "totals.csv"), newline="") as f:
    rows = list(csv.reader(f))
json.dump({"zipOk": z.testzip() is None, "sheets": wb.sheetnames, "cells": cells, "csv": rows}, open(os.path.join(out, "read.json"), "w"))
`;
  const checkSpec = recipeSpecSchema.parse({
    name: "au host code proof read",
    runtime: "python",
    entry: "check.py",
    inputs: madeFiles.map((each) => ({
      kind: "same_file",
      as: each.name,
      sha256: createHash("sha256").update(each.bytes).digest("hex"),
      label: each.name,
    })),
    made: [{ path: "out/read.json", title: "What the files hold" }],
    wallSeconds: 60,
  });
  const opened = await openRecipeMachine({
    compute,
    template,
    limits,
    runKey: runKey(),
    ctl: ctlFor(5 * 60_000),
  });
  if (opened.outcome !== "open") {
    note("opens", false, `no machine: ${opened.outcome}`);
  } else {
    try {
      const ran = await runRecipeIn({
        machine: opened.machine,
        spec: checkSpec,
        files: [{ path: "check.py", text: checkPy }],
        bring: async (each) => {
          const file = madeFiles.find((f) => f.name === each.as);
          return file
            ? { outcome: "brought" as const, bytes: file.bytes }
            : { outcome: "missing" as const };
        },
        signal: AbortSignal.timeout(3 * 60_000),
      });
      if (ran.outcome !== "done") {
        note("opens", false, `the read failed: ${ran.failure}`);
      } else {
        const read = z
          .object({
            zipOk: z.boolean(),
            sheets: z.array(z.string()),
            cells: z.array(z.array(z.unknown())),
            csv: z.array(z.array(z.string())),
          })
          .parse(
            JSON.parse(decoder.decode(ran.made[0]?.bytes ?? new Uint8Array()))
          );
        const want = [
          ["region", "total"],
          ["NSW", 2700.5],
          ["QLD", 410.75],
          ["VIC", 980.25],
          ["all", "=SUM(B2:B4)"],
        ];
        const wantCsv = [
          ["region", "total"],
          ["NSW", "2700.50"],
          ["QLD", "410.75"],
          ["VIC", "980.25"],
        ];
        note(
          "opens",
          zipMagic &&
            read.zipOk &&
            JSON.stringify(read.cells) === JSON.stringify(want) &&
            JSON.stringify(read.csv) === JSON.stringify(wantCsv),
          `totals.xlsx: a zip (PK), every member's CRC good, sheets ${JSON.stringify(read.sheets)}, cells ${JSON.stringify(read.cells)}; totals.csv: ${JSON.stringify(read.csv)}`
        );
      }
    } finally {
      await opened.close();
    }
  }
}

// 6. A recipe past its wall time ends as `timeout`, and its process does not outlive it.
{
  const slowSpec = recipeSpecSchema.parse({
    name: "au host code proof slow",
    runtime: "python",
    entry: "slow.py",
    made: [{ path: "out/never.txt", title: "never" }],
    wallSeconds: 5,
  });
  const opened = await openRecipeMachine({
    compute,
    template,
    limits,
    runKey: runKey(),
    ctl: ctlFor(5 * 60_000),
  });
  if (opened.outcome !== "open") {
    note("timeout (recipe)", false, `no machine: ${opened.outcome}`);
  } else {
    try {
      const ran = await runRecipeIn({
        machine: opened.machine,
        spec: slowSpec,
        files: [
          {
            path: "slow.py",
            text: "import time\ntime.sleep(300)\nopen('/workspace/out/never.txt', 'w').write('x')\n",
          },
        ],
        bring: async () => ({ outcome: "missing" as const }),
        signal: AbortSignal.timeout(3 * 60_000),
      });
      // What is still running in that machine, written to a file and read back (a run's streams are dropped).
      await opened.machine.run({
        command:
          "sleep 2; ps -eo args | grep -c '[p]ython3 -E -s -B slow.py' > /workspace/out/left.txt || true",
        workingDirectory: "/workspace",
        signal: AbortSignal.timeout(30_000),
      });
      const left = (await readAll(opened.machine, "/workspace/out/left.txt"))
        ?.toString("utf8")
        .trim();
      note(
        "timeout (recipe)",
        ran.outcome === "failed" &&
          ran.failure === "timeout" &&
          ran.ms < 30_000 &&
          left === "0",
        `a 300 s script with a 5 s wall: ${ran.outcome === "failed" ? ran.failure : ran.outcome} after ${String(ran.ms)} ms; slow.py processes left: ${left ?? "unread"}`
      );
    } finally {
      await opened.close();
    }
  }
}

const failed = results.filter((each) => !each.ok);
console.log(
  failed.length === 0
    ? `ALL ${String(results.length)} PASSED`
    : `${String(failed.length)} of ${String(results.length)} FAILED`
);
process.exit(failed.length === 0 ? 0 : 1);
