/**
 * B4's runner lane (plan 4, B4): the office and picture scripts run in the code machine's own
 * image, under the runner's default runtime (gVisor) with the network off, against fixtures made at
 * run time. The workbook comes from the real document adapter, so IronCalc recomputes exactly the
 * file a person would get; everything else `checks.py` makes inside the machine. It spends nothing.
 *
 * `officePicturesScenario` is self-contained: the integrator calls it from `e2e-workspace` with
 * the image the round builds; `run.ts` runs it alone with B4's own tag.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import type { AdapterFor } from "@core/ports/catalog";
import { documentSpecSchema } from "@core/ports/document";

const laneAnswer = z.object({
  rows: z.array(
    z.object({ row: z.string(), ok: z.boolean(), detail: z.unknown() })
  ),
});
export type LaneRow = z.infer<typeof laneAnswer>["rows"][number];

/** Order lines with awkward cents, so a total that is off by one cent shows. */
function orderLines() {
  return Array.from({ length: 60 }, (_, index) => [
    `Line ${String(index + 1)}`,
    Math.round((2.19 + index * 1.37 + (index % 9) * 0.41) * 100) / 100,
    (index % 6) + 1,
    index % 4 === 0 ? "refund" : "sale",
  ]);
}

/** The workbook a person would get, and every formula cell's value as the writer stored it. */
async function workbook(folder: string) {
  // The real documents adapter, as the composition builds it: it needs no key and no network.
  const documents = adapterRegistry.find(
    (one): one is AdapterFor<"document"> =>
      one.port === "document" && one.id === "local-documents"
  );
  if (!documents)
    throw new Error("No local-documents adapter in the registry.");
  const port = documents.create({
    env: {},
    fetch: () =>
      Promise.reject(new Error("Making a workbook needs no network.")),
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
  const ctl = { market: "dev", signal: new AbortController().signal };
  const rows = orderLines();
  const made = await port.render(
    {
      spec: documentSpecSchema.parse({
        format: "xlsx",
        title: "Order lines",
        sheets: [
          {
            name: "Lines",
            columns: [
              { header: "Line" },
              { header: "Price", kind: "money" },
              { header: "Qty", kind: "number" },
              { header: "Kind" },
              {
                header: "Amount",
                kind: "money",
                formula: '=IF(D{r}="refund",-1,1)*ROUND(B{r}*C{r},2)',
              },
              {
                header: "Running",
                kind: "money",
                formula: '=SUMIF($D$2:D{r},"sale",$E$2:E{r})',
              },
              {
                header: "Big",
                kind: "number",
                formula: '=COUNTIF($E$2:E{r},">50")',
              },
            ],
            rows: rows.map((line) => [...line, null, null, null]),
            totals: [4, 2, 1],
            highlight: [{ column: 4, rule: "neg" }],
          },
        ],
      }),
      author: "Lane",
      createdAt: Date.parse("2026-11-16T00:00:00Z"),
    },
    ctl
  );
  writeFileSync(path.join(folder, "lines.xlsx"), made.bytes);
  const back = await port.readBack({ format: "xlsx", bytes: made.bytes }, ctl);
  const read = back.sheets?.[0]?.rows ?? [];
  const expected: Record<string, number> = {};
  read.slice(1).forEach((cells, index) => {
    const sheetRow = index + 2;
    const last = index === read.length - 2;
    const formulaColumns = last ? [1, 2, 4] : [4, 5, 6];
    for (const column of formulaColumns) {
      expected[`${String.fromCharCode(65 + column)}${String(sheetRow)}`] =
        Number(cells[column]);
    }
  });
  // Every figure is also worked out here, apart from both writers, to the cent.
  const amounts = rows.map(
    ([, price, quantity, kind]) =>
      (kind === "refund" ? -1 : 1) *
      (Math.round(Number(price) * Number(quantity) * 100) / 100)
  );
  const totalRow = rows.length + 2;
  const sum = amounts.reduce((a, b) => a + b, 0);
  if (
    Math.round((expected[`E${String(totalRow)}`] ?? Number.NaN) * 100) !==
    Math.round(sum * 100)
  ) {
    throw new Error(
      `The writer's total ${String(expected[`E${String(totalRow)}`])} is not the sum done here, ${String(sum)}.`
    );
  }
  writeFileSync(
    path.join(folder, "lines.expected.json"),
    JSON.stringify(expected)
  );
}

export async function officePicturesScenario(options: {
  /** This run's own folder, under its LOCAL_STATE_DIR. */
  readonly folder: string;
  /** The code machine's image, by tag. */
  readonly image: string;
  /** The skills folder of this tree. */
  readonly skills: string;
  readonly engine?: string;
}): Promise<readonly LaneRow[]> {
  const work = path.join(options.folder, "work");
  mkdirSync(work, { recursive: true });
  // The machine's own user writes here, as it does in a runner's workspace.
  chmodSync(work, 0o777);
  await workbook(work);
  const engine = options.engine ?? "podman";
  const checks = path.join(import.meta.dirname, "checks.py");
  const run = spawnSync(
    engine,
    [
      "run",
      "--rm",
      "--network",
      "none",
      "--memory",
      "4g",
      "-v",
      `${work}:/workspace`,
      "-v",
      `${options.skills}:/skills:ro`,
      "-v",
      `${checks}:/checks/checks.py:ro`,
      "--workdir",
      "/workspace",
      options.image,
      "/opt/sandbox/venv/bin/python",
      "-I",
      "/checks/checks.py",
      "/workspace",
      "/skills",
    ],
    { encoding: "utf8", timeout: 30 * 60_000, maxBuffer: 64 * 1024 * 1024 }
  );
  process.stderr.write(run.stderr);
  const last = run.stdout.trim().split("\n").at(-1) ?? "";
  if (run.status !== 0 || !last.startsWith("{")) {
    return [
      {
        row: "the machine ran the checks",
        ok: false,
        detail: {
          status: run.status,
          error: run.error?.message,
          out: run.stdout.slice(-2000),
        },
      },
    ];
  }
  return laneAnswer.parse(JSON.parse(last)).rows;
}
