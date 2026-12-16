/**
 * The code agent's ready scripts (decisions HX110 to HX115): what their shared library promises,
 * checked on this host's own Python, since that part of it needs only the standard library. Money
 * read exactly from what exports really write, one date rule a column with its reason, a messy
 * export's title block, repeated header and totals row taken out and listed by line, a cell that
 * would run kept as text, and the figures file merged rather than overwritten. The scripts
 * themselves run on the real runner in the requirement battery (R01 to R03).
 *
 * And the skills folder stays something a machine can be seeded with: under `MachineSandbox`'s
 * 8 MiB, every skill described, every script a skill names present, and no test or cache in it.
 */
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { pythonForSuite, readyForSuite } from "../../helpers/python";

const skills = path.resolve(
  import.meta.dirname,
  "../../../agent/subagents/code-agent/skills"
);
const scripts = path.join(skills, "data/scripts");
const hasPython = pythonForSuite("the data and images skills' scripts");
const scratch = mkdtempSync(path.join(tmpdir(), "skill-scripts-"));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Runs Python with the data skill's library importable, and reads the one JSON it prints. */
function python(body: string) {
  const program = `import sys, json\nsys.path.insert(0, ${JSON.stringify(scripts)})\nimport datakit\n${body}`;
  const run = spawnSync("python3", ["-B", "-c", program], {
    encoding: "utf8",
    timeout: 30_000,
    cwd: scratch,
  });
  if (run.status !== 0) throw new Error(run.stderr);
  return z
    .json()
    .parse(JSON.parse(run.stdout.trim().split("\n").at(-1) ?? "null"));
}

describe.skipIf(!hasPython)(
  "the data skill's library, on this host's Python",
  () => {
    it("reads money exactly, as exports write it, and says when a value is not money", () => {
      const written = [
        "2,015.10 Dr",
        "3,137.86 Cr",
        "(45.00)",
        "₹1,23,456.00",
        "Rs 880.00",
        "S$ 47.42",
        "-1,234.50",
        "1.234,56",
        "1 234,56",
        "12.345",
        "$9,800",
        "abc",
        "",
        "12/04/2026",
      ];
      expect(
        python(
          `print(json.dumps([datakit.parse_money(t) for t in ${JSON.stringify(written)}]))`
        )
      ).toEqual([
        -201_510,
        313_786,
        -4500,
        12_345_600,
        88_000,
        4742,
        -123_450,
        123_456,
        123_456,
        1235,
        980_000,
        null,
        null,
        null,
      ]);
      expect(
        python(
          `print(json.dumps([datakit.money_words(39921122, "INR"), datakit.money_words(-4500, "USD"), datakit.minor_text(-5), datakit.minor_text(36049)]))`
        )
      ).toEqual(["₹3,99,211.22", "-$45.00", "-0.05", "360.49"]);
    });

    it("reads a column's dates by one rule, and says what showed it", () => {
      const rule = (values: string[]) =>
        python(
          `o = datakit.date_order(${JSON.stringify(values)}); print(json.dumps([o.dayfirst, o.reason]))`
        );
      expect(rule(["02/04/2026", "13/04/2026"])).toEqual([
        true,
        "day first, as 13/04/2026 shows",
      ]);
      expect(rule(["02/04/2026", "04/13/2026"])).toEqual([
        false,
        "month first, as 04/13/2026 shows",
      ]);
      expect(rule(["2026-04-02", "2026-04-13 10:00:00"])).toEqual([
        true,
        "as written, with nothing to guess: no date in the file is like 02/04/2026",
      ]);
      expect(
        python(
          `print(json.dumps([str(datakit.parse_date(t, True)) for t in ["02/04/2026", "3 Sep 2026", "Sep 3, 2026", "2026-09-03T10:00:00Z", "31/02/2026"]]))`
        )
      ).toEqual([
        "2026-04-02",
        "2026-09-03",
        "2026-09-03",
        "2026-09-03",
        "None",
      ]);
    });

    it("finds a messy export's header, mends its encoding, and lists every line that is not a row", () => {
      const lines = [
        "Kestrel Bank – Card statement in ₹",
        "Card ending 4417, statement period Apr–Sep 2026",
        "Txn Date,Description,Ref No,Amount,,",
        '2026-04-01,Café Coffee Day,R1,"2,015.10 Dr",,',
        "Txn Date,Description,Ref No,Amount,,",
        "02/04/2026,NETFLIX.COM,R2,649.00 Dr,,",
        'Total,,,"2,664.10 Dr",,',
      ];
      // Windows-1252, the rupee sign written as its UTF-8 bytes, as a bad export leaves it.
      const encoded: number[] = [];
      for (const char of lines.join("\r\n")) {
        if (char === "₹") encoded.push(0xe2, 0x82, 0xb9);
        else if (char === "–") encoded.push(0x96);
        else encoded.push(char.codePointAt(0) ?? 0x3f);
      }
      const file = path.join(scratch, "export.csv");
      writeFileSync(file, Buffer.from(encoded));
      const table = python(
        `t = datakit.read_table(${JSON.stringify(file)})\nprint(json.dumps({"header": t.header, "line": t.header_line, "titles": t.title_lines, "encoding": t.encoding, "fixed": t.mangled_fixed, "rows": [[r.line, r.cells] for r in t.rows], "not_data": [[n["line"], n["why"]] for n in t.not_data], "empty": t.empty_columns}))`
      );
      expect(table).toEqual({
        header: ["Txn Date", "Description", "Ref No", "Amount"],
        line: 3,
        titles: [
          "Kestrel Bank – Card statement in ₹",
          "Card ending 4417,statement period Apr–Sep 2026",
        ],
        encoding: "windows-1252",
        fixed: 1,
        rows: [
          [4, ["2026-04-01", "Café Coffee Day", "R1", "2,015.10 Dr"]],
          [6, ["02/04/2026", "NETFLIX.COM", "R2", "649.00 Dr"]],
        ],
        not_data: [
          [5, "a repeated header row"],
          [7, "a totals row"],
        ],
        empty: 2,
      });
    });

    it("never writes a cell a spreadsheet would run, and keeps a plain negative number as it is", () => {
      expect(
        python(
          `print(json.dumps([datakit.safe_cell(t) for t in ["=SUM(A1)", "@cmd", "+cmd|' /C calc'!A0", "-12.50", "-", "Café"]]))`
        )
      ).toEqual([
        "'=SUM(A1)",
        "'@cmd",
        "'+cmd|' /C calc'!A0",
        "-12.50",
        "-",
        "Café",
      ]);
    });

    it("merges a script's figures into the job's results file, keeping another script's, each with how it was worked out", () => {
      const results = path.join(scratch, "results.json");
      writeFileSync(
        results,
        JSON.stringify({
          figures: [
            {
              id: "other",
              label: "Kept",
              value: "1.00",
              kind: "money",
              derivation: {
                file: "/workspace/a.csv",
                op: "sum",
                column: "x",
                where: [],
              },
            },
          ],
          inputs: ["/workspace/in/a.csv"],
        })
      );
      const written = python(`
from pathlib import Path
r = datakit.Results(script="/s.py", inputs=["/workspace/in/b.csv"])
r.money("subs-2026-08", "Subscriptions in August", 36049, "USD", "/workspace/work/t.csv", "spend", [{"column": "month", "equals": "2026-08"}])
r.count("stopped", "Customers who stopped", 20, "/workspace/work/c.csv", [{"column": "status", "equals": "Stopped buying"}])
r.save(Path(${JSON.stringify(results)}))
print(json.dumps(json.loads(Path(${JSON.stringify(results)}).read_text())))`);
      const merged = z
        .object({
          figures: z.array(z.object({ id: z.string(), value: z.string() })),
          inputs: z.array(z.string()),
        })
        .parse(written);
      expect(merged.figures.map((figure) => [figure.id, figure.value])).toEqual(
        [
          ["other", "1.00"],
          ["subs-2026-08", "360.49"],
          ["stopped", "20"],
        ]
      );
      expect(merged.inputs).toEqual([
        "/workspace/in/a.csv",
        "/workspace/in/b.csv",
      ]);
    });

    it("writes the checks our code works out again beside the figures, and keeps another script's on another table (CH-BALANCE-ANCHORED)", () => {
      const results = path.join(scratch, "results-checks.json");
      const write = (body: string) =>
        python(`
from pathlib import Path
${body}
print(json.dumps(json.loads(Path(${JSON.stringify(results)}).read_text())))`);
      write(`
r = datakit.Results(script="/clean.py", inputs=["/workspace/in/card.csv"])
r.check_rows("/workspace/work/c/read.csv", "/workspace/work/c/by-row.csv", "/workspace/work/c/removed.csv", line="line")
r.check_total("/workspace/work/c/by-row.csv", "amount", datakit.stated("1,23,456.00 Dr", "/workspace/in/card.csv"))
r.save(Path(${JSON.stringify(results)}))`);
      const second = `
r = datakit.Results(script="/review.py", inputs=["/workspace/in/bank.csv"])
r.check_balance("/workspace/work/b/transactions.csv", "balance", "amount", order="run", where=[{"column": "source", "equals": "bank.csv"}], opening=datakit.stated("48,250.00", "/workspace/in/bank.csv"))
r.save(Path(${JSON.stringify(results)}))`;
      write(second);
      const merged = z
        .object({ checks: z.array(z.looseObject({ check: z.string() })) })
        .parse(write(second));
      // The bank script ran twice: its check on its own table once, the cleaner's two kept.
      expect(merged.checks.map(({ check }) => check)).toEqual([
        "rows",
        "total",
        "balance",
      ]);
      expect(merged.checks[1]).toMatchObject({
        file: "/workspace/work/c/by-row.csv",
        column: "amount",
        total: { written: "1,23,456.00 Dr", in: "/workspace/in/card.csv" },
      });
      expect(merged.checks[2]).toMatchObject({
        order: "run",
        owed: false,
        opening: { written: "48,250.00", in: "/workspace/in/bank.csv" },
      });
    });

    it("signs an amount by its Dr/Cr column, never taking that column for the debits, and reads BAL as a balance", () => {
      expect(
        python(`
header = ["Txn Date", "Value Date", "Description", "Amount", "Dr/Cr", "Balance"]
print(json.dumps([
  datakit.find_column(header, "debit"),
  datakit.find_column(header, "credit"),
  datakit.find_column(header, "drcr"),
  datakit.find_column(["Tran Date", "PARTICULARS", "DR", "CR", "BAL"], "debit"),
  datakit.find_column(["Tran Date", "PARTICULARS", "DR", "CR", "BAL"], "balance"),
  datakit.signed_amount("1,234.00", "DR"),
  datakit.signed_amount("1,234.00", "Cr."),
  datakit.signed_amount("1,234.00 Dr", "CR"),
  datakit.signed_amount("1,234.00", "?"),
]))`)
      ).toEqual([null, null, 4, 2, 4, -123_400, 123_400, 123_400, null]);
    });
  }
);

/** Statement rows as review.py reads them: each amount, the balance printed after it, its line. */
function statementRows(
  balances: readonly (number | null)[],
  minors: readonly number[]
) {
  return JSON.stringify(
    minors.map((minor, index) => ({
      minor,
      balance: balances[index] ?? null,
      where: `line ${String(index + 2)}`,
    }))
  );
}

describe.skipIf(!hasPython)(
  "the bank script's balance run, on this host's Python",
  () => {
    /** review.py's own functions, which need nothing past the standard library. */
    function review(body: string) {
      const program = `import sys, json\nfrom pathlib import Path\nsys.path.insert(0, ${JSON.stringify(path.join(skills, "bank/scripts"))})\nimport review\n${body}`;
      const run = spawnSync("python3", ["-B", "-c", program], {
        encoding: "utf8",
        timeout: 30_000,
        cwd: scratch,
      });
      if (run.status !== 0) throw new Error(run.stderr);
      return z
        .json()
        .parse(JSON.parse(run.stdout.trim().split("\n").at(-1) ?? "null"));
    }
    it("sums the rows between printed balances, and reads a statement newest first or a balance owed", () => {
      const asFiled = statementRows([9900, null, 9600], [-100, -200, -100]);
      const newestFirst = statementRows([9600, null, 9900], [-100, -200, -100]);
      const owed = statementRows([100, null, 400], [-100, -200, -100]);
      expect(
        review(`
breaks = lambda rows, newest, owed: [w["where"] for w, _ in review.balance_breaks(json.loads(rows), newest, owed)]
print(json.dumps([
  breaks(${JSON.stringify(asFiled)}, False, False),
  breaks(${JSON.stringify(newestFirst)}, False, False),
  breaks(${JSON.stringify(newestFirst)}, True, False),
  breaks(${JSON.stringify(owed)}, False, True),
  breaks(${JSON.stringify(owed)}, False, False),
]))`)
      ).toEqual([[], ["line 4"], [], [], ["line 4"]]);
    });

    it("anchors on a statement's own opening and closing lines, in a text export only, and only on one clear amount", () => {
      const removed = JSON.stringify([
        {
          source: "bank.csv",
          why: "a totals row",
          cells: ["Opening balance", "48,250.00"],
        },
        {
          source: "bank.csv",
          why: "a totals row",
          cells: ["Closing Balance as on 31/10/2026", "22,373.47"],
        },
        {
          source: "other.csv",
          why: "a totals row",
          cells: ["Opening balance", "1.00"],
        },
        {
          source: "two.csv",
          why: "a totals row",
          cells: ["Opening balance", "48", "250.00"],
        },
      ]);
      expect(
        review(`
removed = json.loads(${JSON.stringify(removed)})
print(json.dumps([
  review.anchors_of(Path("/workspace/in/bank.csv"), removed),
  review.anchors_of(Path("/workspace/in/bank.xlsx"), removed),
  review.anchors_of(Path("/workspace/in/two.csv"), removed),
]))`)
      ).toEqual([
        [
          { written: "48,250.00", in: "/workspace/in/bank.csv" },
          { written: "22,373.47", in: "/workspace/in/bank.csv" },
        ],
        [null, null],
        [null, null],
      ]);
    });
  }
);

describe.skipIf(!hasPython)(
  "each ready script, as the code agent starts it",
  () => {
    it.each([
      "data/scripts/clean.py",
      "data/scripts/customers.py",
      "bank/scripts/review.py",
      "expense/scripts/receipts.py",
      "convert/scripts/to_pdf.py",
    ])(
      "%s says what it does with its docstrings stripped (python -OO), and refuses a file that is not there in JSON",
      (script) => {
        const help = spawnSync(
          "python3",
          ["-OO", "-B", path.join(skills, script), "--help"],
          { encoding: "utf8", timeout: 30_000, cwd: scratch }
        );
        expect(help.stderr).not.toContain("AttributeError");
        expect(help.status).toBe(0);
        const missing = spawnSync(
          "python3",
          [
            "-B",
            path.join(skills, script),
            path.join(scratch, "no-such-file.csv"),
          ],
          { encoding: "utf8", timeout: 30_000, cwd: scratch }
        );
        const said = z
          .object({ outcome: z.string() })
          .parse(JSON.parse(missing.stdout.trim().split("\n").at(-1) ?? "{}"));
        expect(["refused", "could_not_convert"]).toContain(said.outcome);
      }
    );
  }
);

describe.skipIf(!hasPython)(
  "a receipt's GSTIN, settled by its check character",
  () => {
    /** The expense script's own functions, loaded as the script, on this host's Python. */
    function receipts(body: string) {
      const program = `import importlib.util, json\nspec = importlib.util.spec_from_file_location("receipts", ${JSON.stringify(path.join(skills, "expense/scripts/receipts.py"))})\nreceipts = importlib.util.module_from_spec(spec)\nspec.loader.exec_module(receipts)\n${body}`;
      const run = spawnSync("python3", ["-B", "-c", program], {
        encoding: "utf8",
        timeout: 30_000,
        cwd: scratch,
      });
      if (run.status !== 0) throw new Error(run.stderr);
      return z
        .json()
        .parse(JSON.parse(run.stdout.trim().split("\n").at(-1) ?? "null"));
    }

    it("keeps a reading whose check holds, and puts back the one confused letter only one GSTIN can take", () => {
      expect(
        receipts(
          `print(json.dumps([receipts.gstin_settled(r) for r in ["27AAPFU0939F1ZV", "29RHZTS3220O1ZY"]]))`
        )
      ).toEqual(["27AAPFU0939F1ZV", "29RHZTS3220J1ZY"]);
    });

    it("guesses nothing when two GSTINs a confused letter away both check", () => {
      expect(
        receipts(`print(json.dumps(receipts.gstin_settled("29UQJIP1793R1ZH")))`)
      ).toBeNull();
    });
  }
);

/**
 * Pillow as the machine's image pins it (`deploy/sandbox-image/requirements.in`), from this host's
 * own uv cache with no network, so the images skill's batch script runs on what the machine runs.
 * Where that cache does not hold it the suite skips loudly, and under CI fails: the check image
 * fetches the pin into its uv cache when it is built (Dockerfile, stage check).
 */
const pillowPin = /^pillow==([\d.]+)$/mu.exec(
  readFileSync(
    path.resolve(
      import.meta.dirname,
      "../../../deploy/sandbox-image/requirements.in"
    ),
    "utf8"
  )
)?.[1];
const pillowPython = [
  "run",
  "--offline",
  "--no-project",
  "--with",
  `pillow==${pillowPin ?? "0"}`,
  "python",
  "-B",
];
const hasPillow = readyForSuite(
  "the images skill's batch script",
  pillowPin !== undefined &&
    spawnSync("uv", [...pillowPython, "-c", "import PIL"], {
      encoding: "utf8",
      timeout: 60_000,
      cwd: scratch,
    }).status === 0,
  `uv with pillow==${pillowPin ?? "(no pin in deploy/sandbox-image/requirements.in)"} in its offline cache`
);

describe.skipIf(!hasPillow)(
  "the images skill's batch script (F94), on the machine's Pillow",
  () => {
    it("does every photo upright with its metadata gone, never larger, lists what failed, and counts in and out", () => {
      const folder = path.join(scratch, "photos");
      const out = path.join(scratch, "photos-out");
      // Three made-up photos: a large one stored sideways with a location in it, a small one, and a
      // PNG with a transparent part; then a file that only says it is a JPEG, and a note.
      const make = spawnSync(
        "uv",
        [
          ...pillowPython,
          "-c",
          [
            "import sys, os",
            "from PIL import Image",
            "d = sys.argv[1]; os.makedirs(d, exist_ok=True)",
            "big = Image.new('RGB', (3000, 2000), (200, 30, 30))",
            "exif = Image.Exif(); exif[0x0112] = 6; exif[0x010F] = 'MadeUpCam'",
            "gps = {1: 'N', 2: (12.0, 58.0, 0.0), 3: 'E', 4: (77.0, 35.0, 0.0)}",
            "exif[0x8825] = gps",
            "big.save(os.path.join(d, 'a-big.jpg'), exif=exif.tobytes())",
            "Image.new('RGB', (400, 300), (30, 200, 30)).save(os.path.join(d, 'b-small.jpg'))",
            "Image.new('RGBA', (1600, 1600), (0, 0, 255, 0)).save(os.path.join(d, 'c-clear.png'))",
            "open(os.path.join(d, 'd-broken.jpg'), 'wb').write(b'not a picture at all')",
            "open(os.path.join(d, 'e-notes.txt'), 'w').write('hello')",
          ].join("\n"),
          folder,
        ],
        { encoding: "utf8", timeout: 60_000, cwd: scratch }
      );
      expect({ status: make.status, stderr: make.stderr }).toMatchObject({
        status: 0,
      });
      const run = spawnSync(
        "uv",
        [
          ...pillowPython,
          path.join(skills, "images/scripts/batch.py"),
          folder,
          "--out",
          out,
          "--fit",
          "1200x1200",
          "--background",
          "white",
          "--format",
          "jpg",
        ],
        { encoding: "utf8", timeout: 120_000, cwd: scratch }
      );
      expect({ status: run.status, stderr: run.stderr }).toMatchObject({
        status: 0,
      });
      const result = z
        .object({
          outcome: z.string(),
          in: z.number(),
          out: z.number(),
          wrote: z.array(
            z.object({
              file: z.string(),
              from: z.string(),
              pixels: z.array(z.number()),
            })
          ),
          failed: z.array(z.object({ file: z.string(), why: z.string() })),
          small: z.array(z.string()),
          sheet: z.string().nullable(),
        })
        .parse(JSON.parse(run.stdout.trim().split("\n").at(-1) ?? "null"));
      expect(result).toMatchObject({ outcome: "ok", in: 5, out: 3 });
      expect(result.failed.map(({ file }) => file).toSorted()).toEqual([
        "d-broken.jpg",
        "e-notes.txt",
      ]);
      expect(result.small).toEqual(["b-small.jpg"]);
      const pixels = Object.fromEntries(
        result.wrote.map((each) => [each.from, each.pixels])
      );
      // Stored sideways (orientation 6), so upright it is tall: 2000 x 3000 fitted to 800 x 1200.
      expect(pixels["a-big.jpg"]).toEqual([800, 1200]);
      expect(pixels["b-small.jpg"]).toEqual([400, 300]);
      expect(pixels["c-clear.png"]).toEqual([1200, 1200]);
      // What was written holds no EXIF at all: no location, no camera, no orientation.
      const tags = spawnSync(
        "uv",
        [
          ...pillowPython,
          "-c",
          "import sys, json\nfrom PIL import Image\nprint(json.dumps([len(Image.open(p).getexif()) for p in sys.argv[1:]]))",
          ...result.wrote.map(({ file }) => file),
        ],
        { encoding: "utf8", timeout: 60_000, cwd: scratch }
      );
      expect(JSON.parse(tags.stdout.trim())).toEqual([0, 0, 0]);
      expect(result.sheet).toBe(path.join(out, "_contact-sheet.jpg"));
      expect(statSync(result.sheet ?? "").size).toBeGreaterThan(0);
      // The originals are as they were.
      expect(readdirSync(folder).toSorted()).toEqual([
        "a-big.jpg",
        "b-small.jpg",
        "c-clear.png",
        "d-broken.jpg",
        "e-notes.txt",
      ]);
    });
  }
);

describe("the skills folder a machine is seeded with", () => {
  const files: string[] = [];
  const walk = (folder: string) => {
    for (const name of readdirSync(folder)) {
      const at = path.join(folder, name);
      if (statSync(at).isDirectory()) walk(at);
      else files.push(at);
    }
  };
  walk(skills);

  it("fits the 8 MiB a template may seed, holds no cache or test, and describes every skill", () => {
    const bytes = files.reduce((sum, file) => sum + statSync(file).size, 0);
    expect(bytes).toBeLessThan(8 * 1024 * 1024);
    expect(
      files.filter((file) =>
        /__pycache__|\.pyc$|\.test\.|\.DS_Store/u.test(file)
      )
    ).toEqual([]);
    for (const skill of readdirSync(skills)) {
      const text = readFileSync(path.join(skills, skill, "SKILL.md"), "utf8");
      expect(text).toMatch(/^---\ndescription: "[^"]{40,}"/u);
    }
  });

  it("has every script a skill tells the agent to run", () => {
    for (const skill of readdirSync(skills)) {
      const text = readFileSync(path.join(skills, skill, "SKILL.md"), "utf8");
      for (const [, named] of text.matchAll(
        /~\/\.agents\/skills\/([\w-]+\/scripts\/[\w.-]+\.py)/gu
      )) {
        expect(files).toContain(path.join(skills, named ?? ""));
      }
    }
  });
});
