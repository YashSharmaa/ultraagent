/**
 * Read-back sizing (S-LEAK-6, decisions HX91 and HX120): a picture the code agent opens is made
 * smaller before it sees it, on a reference coding harness's sizing ladder, inside its own machine, and one that
 * cannot be is a line saying so, never its bytes. A picture eve would refuse (past 8,000 px, or a
 * HEIC photo) is sized too, so the agent can look at what it drew and what they sent. Whatever made
 * the copy, our own code reads its header and size before the model sees it: a copy outside the box
 * or the budget, or not the size the machine said, is refused. The ladder itself runs on the real
 * runner in the requirement battery (R04 to R06).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReadFileToolOutput } from "eve/tools/read_file";
import { fakeMachine, onMachine } from "@tests/helpers/fake-machine";
import { toolContextFor } from "@tests/helpers/tool-context";

const state = vi.hoisted(() => ({
  normalized: 0,
  /** What the media port hands back, by its own header, when a machine has no Pillow. */
  portCopy: { width: 100, height: 80, said: { width: 100, height: 80 } },
}));

// The composition's telemetry is outside these tests: what they check is what the tools do.
vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        media: {
          normalizeImage: () => {
            state.normalized += 1;
            return Promise.resolve({
              bytes: png(state.portCopy.width, state.portCopy.height),
              mediaType: "image/png",
              width: state.portCopy.said.width,
              height: state.portCopy.said.height,
              droppedFrames: 0,
            });
          },
        },
      },
      ctl: () => ({ market: "in", signal: new AbortController().signal }),
    }),
}));

const { sizedReadFile } = await import("@agent/lib/compute/readback");

/** One result: eve's read_file and this wrapper return one, though their type allows a stream. */
async function readWith(
  ...args: Parameters<typeof sizedReadFile.execute>
): Promise<ReadFileToolOutput> {
  const result = await sizedReadFile.execute(...args);
  if (Symbol.asyncIterator in result) throw new Error("a stream of results");
  return result;
}

function crc32(bytes: Uint8Array) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ -1) >>> 0;
}

/** A PNG's signature and header, which is all a size is read from, padded to `size` bytes. */
function png(width: number, height: number, size = 0) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const chunk = Buffer.concat([Buffer.from("IHDR"), header]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(13, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(chunk), 0);
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    length,
    chunk,
    crc,
  ]);
  return new Uint8Array(
    Buffer.concat([bytes, Buffer.alloc(Math.max(0, size - bytes.length))])
  );
}

/** A JPEG's start and its frame header, which is where its size is read from. */
function jpeg(width: number, height: number) {
  const frame = Buffer.from([
    0xff,
    0xc0,
    0,
    17,
    8,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    3,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    1,
  ]);
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]),
      Buffer.from("JFIF\0"),
      Buffer.from([1, 1, 0, 0, 1, 0, 1, 0, 0]),
      frame,
      Buffer.from([0xff, 0xd9]),
    ])
  );
}

const heic = new Uint8Array([
  0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0, 0x6d,
  0x69, 0x66, 0x31, 0x68, 0x65, 0x69, 0x63,
]);

/**
 * A machine that answers our ladder the way Pillow would, as a machine without it would, or as one
 * whose answer does not match the copy it wrote. `copy` is what lands, `said` what it reports.
 */
function machine(
  answer:
    | { readonly kind: "missing" | "unreadable" | "too_large" }
    | {
        readonly kind: "sized";
        readonly copy: Uint8Array;
        readonly png: boolean;
        readonly said: { readonly width: number; readonly height: number };
        readonly original?: { readonly width: number; readonly height: number };
      }
) {
  const box = fakeMachine((command) => {
    if (answer.kind === "missing") {
      return { exitCode: 127, stdout: "", stderr: "python3: not found" };
    }
    if (answer.kind !== "sized") {
      return {
        exitCode: 0,
        stdout: `{"ok": false, "why": "${answer.kind}"}\n`,
        stderr: "",
      };
    }
    const base = /'(\/workspace\/\.eve\/readback\/[0-9a-f]{16})'/u.exec(
      command
    )?.[1];
    if (base === undefined) throw new Error("no target");
    box.files.set(`${base}${answer.png ? ".png" : ".jpg"}`, answer.copy);
    const original = answer.original ?? { width: 9000, height: 6000 };
    return {
      exitCode: 0,
      stdout: `${JSON.stringify({
        ok: true,
        width: original.width,
        height: original.height,
        shownWidth: answer.said.width,
        shownHeight: answer.said.height,
        png: answer.png,
        bytes: answer.copy.byteLength,
        step: "box",
      })}\n`,
      stderr: "",
    };
  });
  return box;
}

/** The machine that sizes as asked: a 2,000 × 1,333 JPEG copy that says so. */
const sizes = () =>
  machine({
    kind: "sized",
    copy: jpeg(2000, 1333),
    png: false,
    said: { width: 2000, height: 1333 },
  });

function contextOn(box: ReturnType<typeof fakeMachine>) {
  return onMachine(toolContextFor(), box);
}

beforeEach(() => {
  state.normalized = 0;
  state.portCopy = { width: 100, height: 80, said: { width: 100, height: 80 } };
});

describe("a picture the code agent reads", () => {
  it("is shown as it is when it is inside the box and one read's budget", async () => {
    const box = sizes();
    box.files.set("/workspace/out/small.png", png(800, 600));
    const read = await readWith({ filePath: "out/small.png" }, contextOn(box));
    expect(read).toMatchObject({
      path: "/workspace/out/small.png",
      file: { width: 800, height: 600 },
    });
    expect(box.commands).toEqual([]);
  });

  it("is made smaller inside the machine when eve would refuse it, and says how to scale back", async () => {
    const box = sizes();
    box.files.set("/workspace/out/chart.png", png(9000, 6000));
    const read = await readWith({ filePath: "out/chart.png" }, contextOn(box));
    expect(read.file?.mediaType).toBe("image/jpeg");
    expect(read.path).toMatch(
      /^\/workspace\/\.eve\/readback\/[0-9a-f]{16}\.jpg$/u
    );
    expect(read.content).toContain(
      "/workspace/out/chart.png itself is 9000 × 6000 px"
    );
    expect(read.content).toContain("upright at 2000 × 1333");
    expect(read.content).toContain("multiply a position");
    expect(read.content).toContain("by 4.50");
    // Pillow, isolated, with its pixel cap set before it decodes, under a deadline.
    expect(box.commands[0]).toContain("python3 -I -c");
    expect(box.commands[0]).toContain("MAX_IMAGE_PIXELS");
    expect(box.commands[0]).toMatch(/timeout 30 python3/u);
    // HEIC through libheif's own program, as the image has it: pillow-heif is on its never list.
    expect(box.commands[0]).toContain("heif-dec");
    expect(box.commands[0]).not.toContain("pillow_heif");
  });

  it("is sized on the reference ladder: the box, the wire's ceiling, then one read's budget", async () => {
    const box = sizes();
    box.files.set("/workspace/out/chart.png", png(9000, 6000));
    await readWith({ filePath: "out/chart.png" }, contextOn(box));
    const command = box.commands[0] ?? "";
    // The box, the raw bytes under a 5 MiB base64 ceiling, and 25,000 tokens of 8 characters.
    expect(command).toMatch(/ 2000 3932160 150000 220000000$/u);
    // Upright first, then quality before size, the palette, and the last steps it never passes.
    expect(command).toContain("exif_transpose");
    expect(command).toContain("(80, 60, 40, 20)");
    expect(command).toContain("png(scaled, 216)");
    expect(command).toContain("png(scaled, 64)");
    expect(command).toContain("((600, 50), (400, 20))");
    // Shell-quoted in the command, so its own quotes are written out.
    expect(command).toContain(String.raw`raise Refused('\''too_large'\'')`);
  });

  it("is made smaller when it is inside the box but over one read's budget", async () => {
    const box = sizes();
    box.files.set("/workspace/out/photo.png", png(1600, 1200, 400_000));
    const read = await readWith({ filePath: "out/photo.png" }, contextOn(box));
    expect(box.commands).toHaveLength(1);
    expect(read.content).toContain("smaller copy");
  });

  it("is made smaller when it is past the box, though eve would show it", async () => {
    const box = sizes();
    box.files.set("/workspace/out/wide.png", png(2400, 1200));
    const read = await readWith({ filePath: "out/wide.png" }, contextOn(box));
    expect(read.content).toContain("smaller copy");
  });

  it("opens a HEIC photo eve calls a binary file", async () => {
    const box = sizes();
    box.files.set("/workspace/in/image-3f2a9c81d0.heic", heic);
    const read = await readWith(
      { filePath: "in/image-3f2a9c81d0.heic" },
      contextOn(box)
    );
    expect(read.file?.mediaType).toBe("image/jpeg");
  });

  it("goes through our media port, header first, on a machine with no Pillow", async () => {
    const box = machine({ kind: "missing" });
    box.files.set("/workspace/out/chart.png", png(9000, 6000));
    const read = await readWith({ filePath: "out/chart.png" }, contextOn(box));
    expect(state.normalized).toBe(1);
    expect(read.file?.mediaType).toBe("image/png");
  });

  it("is never decoded past the pixel cap: no machine, no port, a line and no bytes", async () => {
    const box = sizes();
    box.files.set("/workspace/out/bomb.png", png(60_000, 60_000));
    const read = await readWith({ filePath: "out/bomb.png" }, contextOn(box));
    expect(box.commands).toEqual([]);
    expect(state.normalized).toBe(0);
    expect(read.file).toBeUndefined();
    expect(read.content).toContain("more pixels than any photo");
  });

  it("comes back as a line when it cannot be opened at all", async () => {
    const box = machine({ kind: "unreadable" });
    box.files.set("/workspace/out/broken.png", png(9000, 6000));
    const read = await readWith({ filePath: "out/broken.png" }, contextOn(box));
    expect(read.file).toBeUndefined();
    expect(read.content).toContain("You have not seen it");
  });

  it("comes back as a line when the ladder ends over the budget, where a reference harness sends it anyway", async () => {
    const box = machine({ kind: "too_large" });
    box.files.set("/workspace/out/noise.png", png(9000, 6000));
    const read = await readWith({ filePath: "out/noise.png" }, contextOn(box));
    expect(read.file).toBeUndefined();
    expect(read.content).toContain("no copy of it small enough to show");
  });
});

describe("a copy the model would see, checked by our own code", () => {
  it("is refused when its header is not the size the machine said", async () => {
    const box = machine({
      kind: "sized",
      copy: jpeg(9000, 6000),
      png: false,
      said: { width: 2000, height: 1333 },
    });
    box.files.set("/workspace/out/chart.png", png(9000, 6000));
    const read = await readWith({ filePath: "out/chart.png" }, contextOn(box));
    expect(read.file).toBeUndefined();
    expect(read.content).toContain("could not be shown to you");
  });

  it("is refused when it is outside the box, whatever the machine says", async () => {
    const box = machine({
      kind: "sized",
      copy: jpeg(4000, 3000),
      png: false,
      said: { width: 4000, height: 3000 },
    });
    box.files.set("/workspace/out/chart.png", png(9000, 6000));
    const read = await readWith({ filePath: "out/chart.png" }, contextOn(box));
    expect(read.file).toBeUndefined();
  });

  it("is refused when it is over one read's budget, and is not read past it", async () => {
    const box = machine({
      kind: "sized",
      copy: png(1000, 800, 150_001),
      png: true,
      said: { width: 1000, height: 800 },
    });
    box.files.set("/workspace/out/chart.png", png(9000, 6000));
    const read = await readWith({ filePath: "out/chart.png" }, contextOn(box));
    expect(read.file).toBeUndefined();
  });

  it("is refused when it is not a PNG or a JPEG", async () => {
    const box = machine({
      kind: "sized",
      copy: new TextEncoder().encode(
        "<svg xmlns='http://www.w3.org/2000/svg'/>"
      ),
      png: true,
      said: { width: 10, height: 10 },
    });
    box.files.set("/workspace/out/chart.png", png(9000, 6000));
    const read = await readWith({ filePath: "out/chart.png" }, contextOn(box));
    expect(read.file).toBeUndefined();
  });

  it("is refused from our media port by the same rule", async () => {
    state.portCopy = {
      width: 3000,
      height: 2000,
      said: { width: 3000, height: 2000 },
    };
    const box = machine({ kind: "missing" });
    box.files.set("/workspace/out/chart.png", png(9000, 6000));
    const read = await readWith({ filePath: "out/chart.png" }, contextOn(box));
    expect(state.normalized).toBe(1);
    expect(read.file).toBeUndefined();
  });
});
