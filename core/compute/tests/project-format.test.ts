/**
 * The project's portable format (HX24), pure: which paths may be stored, what is never stored
 * (kernel scratch, S-LEAK-2), a tar any reader can read, and a restore check that refuses
 * anything it was not told about. Made-up files only.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildManifest,
  isExcludedPath,
  manifestPath,
  ProjectRestoreCheck,
  projectPathOf,
  TarReader,
  tarEnd,
  tarEntryHeader,
  tarPadding,
} from "../project-format";
import type { Hasher, ProjectManifest, TarEvent } from "../project-format";

const project = "0123456789abcdef0123456789abcdef";
const caps = { maxBytes: 1_000_000, maxFiles: 100, maxFileBytes: 500_000 };

function sha256(): Hasher {
  const hash = createHash("sha256");
  return {
    update: (bytes) => {
      hash.update(bytes);
    },
    digest: () => hash.digest("hex"),
  };
}

const hex = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

function joined(parts: readonly Uint8Array[]) {
  return Buffer.concat(parts);
}

/** A file entry, as the archive writes one. */
function fileEntry(path: string, bytes: Uint8Array, executable = false) {
  return joined([
    tarEntryHeader({
      path,
      type: "file",
      size: bytes.length,
      executable,
      mtime: 1_700_000_000,
    }),
    bytes,
    tarPadding(bytes.length),
  ]);
}

/** The same header with another type or name, its checksum made right again. */
function forged(header: Uint8Array, change: (block: Uint8Array) => void) {
  const block = Uint8Array.from(header.subarray(header.length - 512));
  change(block);
  block.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.set(
    new TextEncoder().encode(`${sum.toString(8).padStart(6, "0")}\0 `),
    148
  );
  return block;
}

function snapshot(input: {
  readonly files: readonly {
    readonly path: string;
    readonly bytes: Uint8Array;
  }[];
  readonly directories?: readonly string[];
  readonly generation?: number;
  readonly extra?: Uint8Array;
}) {
  const manifest = buildManifest({
    project,
    generation: input.generation ?? 3,
    parent: 2,
    branch: null,
    createdAt: 1_700_000_000_000,
    files: input.files.map((file) => ({
      path: file.path,
      bytes: file.bytes.length,
      sha256: hex(file.bytes),
      executable: false,
    })),
    directories: input.directories ?? [],
    skipped: { links: 0, special: 0, excluded: 0 },
    caps,
  });
  const json = new TextEncoder().encode(JSON.stringify(manifest));
  return {
    manifest,
    tar: joined([
      fileEntry(manifestPath, json),
      ...(input.directories ?? []).map((path) =>
        tarEntryHeader({
          path,
          type: "directory",
          size: 0,
          executable: false,
          mtime: 0,
        })
      ),
      ...input.files.map((file) => fileEntry(file.path, file.bytes)),
      input.extra ?? new Uint8Array(0),
      tarEnd(),
    ]),
  };
}

function restore(
  tar: Uint8Array,
  expected: { readonly generation?: number; readonly project?: string } = {},
  pieces = 1
) {
  const check = new ProjectRestoreCheck(
    {
      project: expected.project ?? project,
      generation: expected.generation ?? 3,
      caps,
    },
    sha256
  );
  const actions = [];
  for (let at = 0; at < tar.length; at += pieces) {
    actions.push(...check.write(tar.subarray(at, at + pieces)));
  }
  return { manifest: check.finish(), actions };
}

describe("a path in a project", () => {
  it("is a plain relative path", () => {
    expect(projectPathOf("out/chart.png")).toBe("out/chart.png");
    expect(projectPathOf("in/bank statement (march).pdf")).toBe(
      "in/bank statement (march).pdf"
    );
    expect(projectPathOf("नमस्ते/फ़ाइल.csv")).toBe("नमस्ते/फ़ाइल.csv");
  });

  it.each([
    "",
    "/etc/passwd",
    "../outside",
    "in/../../outside",
    "in/./x",
    "in//x",
    "in/",
    "in\\x",
    "in/\u0000x",
    "in/x\ny",
    `${"a/".repeat(40)}x`,
    `in/${"x".repeat(256)}`,
  ])("refuses %j", (path) => {
    expect(projectPathOf(path)).toBeUndefined();
  });

  it("leaves kernel scratch, caches and our own folder out, and keeps progress files", () => {
    for (const path of [
      ".ipython/profile_default/history.sqlite",
      "notebooks/.ipynb_checkpoints/a-checkpoint.ipynb",
      "src/__pycache__/a.cpython-312.pyc",
      ".cache/pip/x",
      ".jupyter/x",
      ".local/share/jupyter/runtime/kernel-1.json",
      ".oi-project/manifest.json",
    ]) {
      expect(isExcludedPath(path)).toBe(true);
    }
    for (const path of [
      "in/statement.pdf",
      ".state/progress.json",
      ".jobs/a/out.log",
      "local/x",
    ]) {
      expect(isExcludedPath(path)).toBe(false);
    }
  });
});

describe("the tar", () => {
  it("reads back what it wrote, a byte at a time, long names included", () => {
    const long = `${"deep/".repeat(30)}file-with-a-name-past-one-hundred-bytes.csv`;
    const tar = joined([
      tarEntryHeader({
        path: "out",
        type: "directory",
        size: 0,
        executable: false,
        mtime: 5,
      }),
      fileEntry("out/run.sh", new TextEncoder().encode("#!/bin/sh\n"), true),
      fileEntry(long, new Uint8Array(700).fill(9)),
      fileEntry("empty.txt", new Uint8Array(0)),
      tarEnd(),
    ]);
    const reader = new TarReader();
    const events: TarEvent[] = [];
    for (const byte of tar) events.push(...reader.write(Uint8Array.of(byte)));
    reader.end();
    const entries = events.flatMap((event) =>
      event.kind === "entry" ? [event] : []
    );
    expect(
      entries.map((entry) => [
        entry.path,
        entry.type,
        entry.size,
        entry.executable,
      ])
    ).toEqual([
      ["out", "directory", 0, false],
      ["out/run.sh", "file", 10, true],
      [long, "file", 700, false],
      ["empty.txt", "file", 0, false],
    ]);
    const data = events.flatMap((event) =>
      event.kind === "data" ? [event.bytes] : []
    );
    expect(joined(data).length).toBe(710);
  });

  it.each([
    ["a symbolic link", "2"],
    ["a hard link", "1"],
    ["a character device", "3"],
    ["a block device", "4"],
    ["a FIFO", "6"],
    ["a GNU long name", "L"],
    ["a global PAX header", "g"],
  ])("refuses %s", (_name, type) => {
    const header = forged(
      tarEntryHeader({
        path: "x",
        type: "file",
        size: 0,
        executable: false,
        mtime: 0,
      }),
      (block) => {
        block[156] = type.charCodeAt(0);
      }
    );
    expect(() => new TarReader().write(header)).toThrow(
      expect.objectContaining({ code: "project.entry_refused" })
    );
  });

  it("refuses a GNU header, a bad checksum, garbage after the end, and an unfinished tar", () => {
    const header = tarEntryHeader({
      path: "x",
      type: "file",
      size: 0,
      executable: false,
      mtime: 0,
    });
    const gnu = forged(header, (block) => {
      block.set(new TextEncoder().encode("ustar  \0"), 257);
    });
    expect(() => new TarReader().write(gnu)).toThrow(
      expect.objectContaining({ code: "project.entry_refused" })
    );
    const broken = Uint8Array.from(header);
    broken[0] = 0x79;
    expect(() => new TarReader().write(broken)).toThrow(
      expect.objectContaining({ code: "project.tar_corrupt" })
    );
    const garbage = joined([tarEnd(), Uint8Array.of(1)]);
    expect(() => new TarReader().write(garbage)).toThrow(
      expect.objectContaining({ code: "project.tar_corrupt" })
    );
    const unfinished = new TarReader();
    unfinished.write(fileEntry("x", Uint8Array.of(1, 2, 3)));
    expect(() => {
      unfinished.end();
    }).toThrow(expect.objectContaining({ code: "project.tar_corrupt" }));
  });

  it("refuses a name that climbs out, even one a header could hold", () => {
    const header = forged(
      tarEntryHeader({
        path: "x",
        type: "file",
        size: 0,
        executable: false,
        mtime: 0,
      }),
      (block) => {
        block.fill(0, 0, 100);
        block.set(new TextEncoder().encode("../../etc/cron.d/x"), 0);
      }
    );
    expect(() => new TarReader().write(header)).toThrow(
      expect.objectContaining({ code: "project.path_refused" })
    );
  });
});

describe("a restore's check", () => {
  const files = [
    { path: "in/data.csv", bytes: new TextEncoder().encode("a,b\n1,2\n") },
    { path: "out/total.txt", bytes: new TextEncoder().encode("3") },
  ];

  it("passes a whole snapshot, and says what to write in order", () => {
    const { tar } = snapshot({ files, directories: ["in", "out"] });
    const { manifest, actions } = restore(tar, {}, 97);
    expect(manifest.generation).toBe(3);
    const written = actions.flatMap((action) =>
      action.kind === "file" ? [action.path] : []
    );
    expect(written).toEqual(["in/data.csv", "out/total.txt"]);
    expect(
      actions.filter((action) => action.kind === "directory")
    ).toHaveLength(2);
  });

  it("refuses another project's snapshot, or another generation", () => {
    const { tar } = snapshot({ files });
    expect(() => restore(tar, { project: "f".repeat(32) })).toThrow(
      expect.objectContaining({ code: "project.wrong_project" })
    );
    expect(() => restore(tar, { generation: 4 })).toThrow(
      expect.objectContaining({ code: "project.wrong_generation" })
    );
  });

  it("refuses a file the manifest does not list, or one whose bytes changed", () => {
    const extra = fileEntry("planted.sh", new TextEncoder().encode("echo"));
    const { tar } = snapshot({ files, extra });
    expect(() => restore(tar)).toThrow(
      expect.objectContaining({ code: "project.unlisted_entry" })
    );
    const { tar: honest } = snapshot({ files });
    const changed = Buffer.from(honest);
    const at = changed.indexOf("1,2");
    changed[at] = 0x39;
    expect(() => restore(changed)).toThrow(
      expect.objectContaining({ code: "project.hash_mismatch" })
    );
  });

  it("refuses a snapshot missing a listed file, or with the manifest not first", () => {
    const { manifest, tar } = snapshot({ files });
    const json = new TextEncoder().encode(JSON.stringify(manifest));
    const short = joined([
      fileEntry(manifestPath, json),
      fileEntry("in/data.csv", files[0]?.bytes ?? new Uint8Array(0)),
      tarEnd(),
    ]);
    expect(() => restore(short)).toThrow(
      expect.objectContaining({ code: "project.missing_entry" })
    );
    const late = joined([
      fileEntry("in/data.csv", files[0]?.bytes ?? new Uint8Array(0)),
      fileEntry(manifestPath, json),
      tarEnd(),
    ]);
    expect(() => restore(late)).toThrow(
      expect.objectContaining({ code: "project.manifest_missing" })
    );
    expect(tar.length).toBeGreaterThan(0);
  });

  it("refuses a manifest past the caps or listing kernel scratch, before any file is written", () => {
    const big: ProjectManifest = {
      ...snapshot({ files }).manifest,
      files: [
        {
          path: "in/huge.bin",
          bytes: 900_000,
          sha256: "0".repeat(64),
          executable: false,
        },
      ],
      totalBytes: 900_000,
    };
    const scratch: ProjectManifest = {
      ...snapshot({ files }).manifest,
      files: [
        {
          path: ".ipython/history.sqlite",
          bytes: 1,
          sha256: "0".repeat(64),
          executable: false,
        },
      ],
      totalBytes: 1,
    };
    for (const [manifest, code] of [
      [big, "project.over_cap"],
      [scratch, "project.path_refused"],
    ] as const) {
      const tar = joined([
        fileEntry(
          manifestPath,
          new TextEncoder().encode(JSON.stringify(manifest))
        ),
        tarEnd(),
      ]);
      expect(() => restore(tar)).toThrow(expect.objectContaining({ code }));
    }
  });

  it("will not build a manifest over its caps", () => {
    expect(() =>
      buildManifest({
        project,
        generation: 1,
        parent: 0,
        branch: null,
        createdAt: 0,
        files: [
          {
            path: "a",
            bytes: 600_000,
            sha256: "0".repeat(64),
            executable: false,
          },
        ],
        directories: [],
        skipped: { links: 0, special: 0, excluded: 0 },
        caps,
      })
    ).toThrow(expect.objectContaining({ code: "project.over_cap" }));
  });
});
