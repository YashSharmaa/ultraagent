/**
 * "Get that photo from this page" (plan 8, test 5; S-INJ-4): the exact picture comes into the job's
 * machine with its source, fetched by our reader and never by the machine, and only when the page
 * itself shows or links to it. An address the page never listed, a page the job may not read, and
 * an SVG are each refused with nothing fetched.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EvidenceInput,
  recordEvidence,
  workerReadTarget,
} from "@agent/lib/orchestration/worker";
import type { notePageRead } from "@agent/lib/messaging/taint";
import { oneResult } from "@agent/subagents/code-agent/lib/final";
import { codeJob, jobContext } from "@tests/helpers/code-job";
import { fakeMachine, onMachine } from "@tests/helpers/fake-machine";

interface State {
  fetched: string[];
  evidence: EvidenceInput[];
  reads: string[];
  served: Uint8Array;
}

const state = vi.hoisted((): State => ({
  fetched: [],
  evidence: [],
  reads: [],
  served: new Uint8Array(),
}));

const task = codeJob();

// The composition's telemetry is outside these tests: what they check is what the tools do.
vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  readTask: () => Promise.resolve(task),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  workerReadTarget: (...[, request]: Parameters<typeof workerReadTarget>) =>
    Promise.resolve(
      request.url === "https://hotel.example/rooms"
        ? { go: true, url: request.url, depth: 0 }
        : { go: false, why: "not_listed" }
    ),
  recordEvidence: (...[, item]: Parameters<typeof recordEvidence>) => {
    state.evidence.push(item);
    return Promise.resolve("e1");
  },
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  hostOf: (url: string) => new URL(url).hostname,
  mayFollowRedirect: () => Promise.resolve(true),
  notePageRead: (...[, url]: Parameters<typeof notePageRead>) => {
    state.reads.push(url);
    return Promise.resolve();
  },
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        pageRead: {
          read: ({ url }: { url: string }) =>
            Promise.resolve({
              url,
              text: "Rooms",
              mediaType: "text/html",
              complete: true,
              images: [
                {
                  src: "https://cdn.hotel.example/blue-room.jpg",
                  alt: "The blue room",
                  width: 1200,
                  height: 800,
                  // The same picture at the smaller sizes the page lists it (HX121).
                  also: ["https://cdn.hotel.example/blue-room-480.jpg"],
                },
                {
                  src: "https://cdn.hotel.example/plan.svg",
                  alt: "Floor plan",
                  width: 0,
                  height: 0,
                },
              ],
              links: [{ href: "https://hotel.example/menu.pdf", text: "Menu" }],
            }),
          fetchPicture: ({ url }: { url: string }) => {
            state.fetched.push(url);
            return Promise.resolve({
              url,
              mediaType: "image/jpeg",
              bytes: state.served,
            });
          },
          fetchFile: ({ url }: { url: string }) => {
            state.fetched.push(url);
            return Promise.resolve({
              url,
              mediaType: "application/pdf",
              bytes: state.served,
            });
          },
        },
      },
      ctl: () => ({ market: "in", signal: new AbortController().signal }),
    }),
}));

const { default: bringPageFile } =
  await import("@agent/subagents/code-agent/tools/bring_page_file");

const jpeg = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0,
]);

let box: ReturnType<typeof fakeMachine>;

function run(input: Parameters<typeof bringPageFile.execute>[0]) {
  return oneResult(
    bringPageFile.execute(input, onMachine(jobContext(task), box))
  );
}

beforeEach(() => {
  state.fetched = [];
  state.evidence = [];
  state.reads = [];
  state.served = jpeg;
  box = fakeMachine();
});

describe("bring_page_file", () => {
  it("brings in the exact picture the page shows, with its source on the record", async () => {
    const brought = await run({
      page: "https://hotel.example/rooms",
      file: "https://cdn.hotel.example/blue-room.jpg",
    });
    expect(brought).toMatchObject({
      brought: true,
      source: {
        page: "https://hotel.example/rooms",
        file: "https://cdn.hotel.example/blue-room.jpg",
        site: "cdn.hotel.example",
      },
      the_page_calls_it: "The blue room",
    });
    const [path] = [...box.files.keys()];
    expect(path).toMatch(/^\/workspace\/in\/web-[0-9a-f]{10}\.jpg$/u);
    expect(Buffer.from(box.files.get(path ?? "") ?? [])).toEqual(
      Buffer.from(jpeg)
    );
    expect(state.evidence[0]).toMatchObject({
      kind: "page",
      source: "bring_page_file",
      url: "https://cdn.hotel.example/blue-room.jpg",
    });
    // The page was read, so the job has read someone else's words.
    expect(state.reads).toEqual(["https://hotel.example/rooms"]);
  });

  it("fetches a file the page links to through the reader's own file fetch", async () => {
    state.served = new TextEncoder().encode("%PDF-1.7\n%%EOF\n");
    const brought = await run({
      page: "https://hotel.example/rooms",
      file: "https://hotel.example/menu.pdf",
    });
    expect(brought).toMatchObject({ brought: true });
    expect([...box.files.keys()][0]).toMatch(/\.pdf$/u);
  });

  it("brings in a smaller size the page lists the same picture at", async () => {
    const brought = await run({
      page: "https://hotel.example/rooms",
      file: "https://cdn.hotel.example/blue-room-480.jpg",
    });
    expect(brought).toMatchObject({
      brought: true,
      the_page_calls_it: "The blue room",
    });
    expect(state.fetched).toEqual([
      "https://cdn.hotel.example/blue-room-480.jpg",
    ]);
  });

  it("refuses an address the page never listed, and fetches nothing", async () => {
    const refused = await run({
      page: "https://hotel.example/rooms",
      file: "https://cdn.hotel.example/secret.jpg",
    });
    expect(refused).toMatchObject({ brought: false });
    expect(state.fetched).toEqual([]);
    expect(box.files.size).toBe(0);
  });

  it("refuses a page this job may not read", async () => {
    const refused = await run({
      page: "https://elsewhere.example/",
      file: "https://cdn.hotel.example/blue-room.jpg",
    });
    expect(refused).toMatchObject({ brought: false });
    expect(state.fetched).toEqual([]);
  });

  it("refuses an SVG, which can carry a script, and keeps nothing of it", async () => {
    state.served = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>'
    );
    const refused = await run({
      page: "https://hotel.example/rooms",
      file: "https://cdn.hotel.example/plan.svg",
    });
    expect(refused).toMatchObject({ brought: false });
    expect(box.files.size).toBe(0);
  });
});
