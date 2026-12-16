/**
 * The live run of 7 December 2026 (decisions PPR4 and PPR6): a code job asked for the picture from
 * a news article ran a fetch on a machine that never has a network, failed at the name lookup, and
 * the person read the worker's own words about it ("The retry failed at DNS resolution, before any
 * article markup was retrieved."). Here, eve's real `bash` on a machine faked at its sandbox seam:
 * a command the machine's own resolver refused is told, in our words, that the machine has no
 * network and which tool brings a page's picture in; an ordinary failure is told nothing more. And
 * a reply whose claims stand only on such runs is no finding: what is left is our own mark, never
 * the worker's words. Made-up commands and output only.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { refusedTheNetwork } from "@core/compute/egress";
import { fakeMachine, onMachine } from "@tests/helpers/fake-machine";
import { toolContextFor } from "@tests/helpers/tool-context";

vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));

const { default: bashTool } =
  await import("@agent/subagents/code-agent/tools/bash");
const { noNetworkNote } = await import("@agent/subagents/code-agent/lib/runs");
const { withoutOfflineClaims } =
  await import("@agent/subagents/code-agent/lib/offline");
const { noNetworkLine } =
  await import("@agent/subagents/code-agent/lib/stopped");

const encoder = new TextEncoder();

function stream(text: string) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (text !== "") controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
}

/** A machine whose one process prints `stderr` and exits with `exitCode`. */
function machineFor(stderr: string, exitCode: number) {
  const machine = fakeMachine(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  return {
    ...machine,
    sandbox: {
      ...machine.sandbox,
      spawn: () =>
        Promise.resolve({
          stdout: stream(""),
          stderr: stream(stderr),
          wait: () => Promise.resolve({ exitCode }),
          kill: () => Promise.resolve(),
        }),
    },
  };
}

const textSchema = z.object({ type: z.string(), value: z.string() });

async function ranOn(command: string, stderr: string, exitCode: number) {
  const context = onMachine(
    toolContextFor({ toolName: "bash" }),
    machineFor(stderr, exitCode)
  );
  const output = await bashTool.execute({ command }, context);
  if (Symbol.asyncIterator in output) {
    throw new Error("no single result");
  }
  const shown = textSchema.parse(await bashTool.toModelOutput?.(output));
  return { output, shown: shown.value };
}

describe("a command on a machine with no network (PPR4)", () => {
  it.each([
    [
      "a fetch whose name never resolves",
      "curl: (6) Could not resolve host: www.example-news.test",
      6,
    ],
    [
      "Python's resolver",
      "socket.gaierror: [Errno -3] Temporary failure in name resolution",
      1,
    ],
    [
      "Node's resolver",
      "Error: getaddrinfo ENOTFOUND cdn.example-news.test",
      1,
    ],
    ["an address with no route", "connect: Network is unreachable", 7],
  ])(
    "is told in our words for %s, beside its own output",
    async (_, stderr, code) => {
      const { output, shown } = await ranOn(
        "fetch-it https://www.example-news.test/a",
        stderr,
        code
      );
      expect(output).toMatchObject({ no_network: true });
      expect(shown).toContain(noNetworkNote);
      expect(shown).toContain(stderr);
      expect(noNetworkNote).toContain("bring_page_file");
    }
  );

  it("tells an ordinary failure nothing more", async () => {
    const { output, shown } = await ranOn(
      "python3 run.py",
      "KeyError: 'amount'",
      1
    );
    expect(output).not.toMatchObject({ no_network: true });
    expect(shown).not.toContain(noNetworkNote);
  });

  it("reads only a command that failed", () => {
    expect(
      refusedTheNetwork({
        exitCode: 0,
        stdout: "Temporary failure in name resolution",
        stderr: "",
      })
    ).toBe(false);
    expect(
      refusedTheNetwork({
        exitCode: undefined,
        stdout: "",
        stderr: "ENOTFOUND",
      })
    ).toBe(false);
  });
});

describe("a reply that stands only on runs with no network (PPR6)", () => {
  const reply = {
    status: "partial" as const,
    message: "Tried to fetch the article.",
    claims: [
      {
        text: "The retry failed at DNS resolution, before any article markup was retrieved.",
        evidence: ["e1offline"],
      },
    ],
    could_not_check: ["Could not reach the article's host (DNS)."],
    made_files: [],
  };
  const offline = [
    { id: "e1offline", source: "bash.no_network" },
    { id: "e2offline", source: "bash.no_network" },
  ];

  it("keeps none of the worker's words, and is our own mark", () => {
    const settled = withoutOfflineClaims(reply, offline, 0);
    expect(settled.claims).toEqual([]);
    expect(settled.could_not_check).toEqual([noNetworkLine]);
    expect(settled.status).toBe("failure");
  });

  it("keeps a claim about their job that cites a run that worked", () => {
    const settled = withoutOfflineClaims(
      {
        ...reply,
        claims: [
          ...reply.claims,
          {
            text: "Their sheet has 42 rows.",
            evidence: ["e3ran", "e1offline"],
          },
        ],
      },
      [...offline, { id: "e3ran", source: "bash" }],
      0
    );
    expect(settled.claims.map(({ text }) => text)).toEqual([
      "Their sheet has 42 rows.",
    ]);
    expect(settled.could_not_check).toEqual(reply.could_not_check);
  });

  it("keeps the reply where a file it made stands", () => {
    const settled = withoutOfflineClaims(reply, offline, 1);
    expect(settled.could_not_check).not.toContain(noNetworkLine);
  });

  it("changes nothing where no run met the network", () => {
    expect(
      withoutOfflineClaims(reply, [{ id: "e1offline", source: "bash" }], 0)
    ).toBe(reply);
  });
});
