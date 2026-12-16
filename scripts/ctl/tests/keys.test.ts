/**
 * `pnpm ctl keys` and the offline doctor (decision GDB3). Every adapter with a deployment
 * credential says how its key is proved, or why it cannot be; the command makes one free status
 * call per key on fakes and judges it answered, refused, unreachable or unprobed; a refused key
 * exits 1; nothing it prints holds a key; and `pnpm check`'s doctor never reaches the network.
 * Every key here is made up at run time. Nothing here reaches a vendor.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { runCtl } from "../commands";
import { callProbe, checkKeys, resolveProbe } from "../keys";

/** A made-up key, built here and written nowhere else. */
const madeUp = () => ["made", "up", randomBytes(16).toString("hex")].join("-");

const built = adapterRegistry.filter((entry) => entry.status === "built");
const withCredential = built.filter((entry) => entry.requiredEnv.length > 0);

describe("every adapter with a deployment credential says how it is proved (GDB3)", () => {
  // Each list names the adapters that break it, so a failure says which definition.ts to fix.
  it("each one declares a probe, or why it has none", () => {
    expect(
      withCredential
        .filter((entry) => entry.probe === undefined)
        .map((entry) => entry.id)
    ).toEqual([]);
  });

  it("a reason for none is a sentence", () => {
    expect(
      built
        .filter(
          (entry) =>
            entry.probe?.kind === "none" && entry.probe.why.trim().length < 20
        )
        .map((entry) => entry.id)
    ).toEqual([]);
  });

  it("same-as names an adapter whose probe is a status call", () => {
    expect(
      built
        .filter(
          (entry) =>
            entry.probe?.kind === "same-as" &&
            resolveProbe(entry, adapterRegistry).kind !== "call"
        )
        .map((entry) => entry.id)
    ).toEqual([]);
  });

  it("a status call proves only names its adapter declared", () => {
    expect(
      built.flatMap((entry) =>
        entry.probe?.kind === "status-call"
          ? entry.probe.proves
              .filter(
                (name) =>
                  !entry.requiredEnv.includes(name) &&
                  !entry.optionalEnv.includes(name)
              )
              .map((name) => `${entry.id}: ${name}`)
          : []
      )
    ).toEqual([]);
  });

  it("every status call is a plain https read", () => {
    const notHttps = built.flatMap((entry) => {
      if (entry.probe?.kind !== "status-call") return [];
      // The required names made up; the optional ones, such as a residency, left at their default.
      const env = Object.fromEntries(
        entry.requiredEnv.map((name) => [
          name,
          name.endsWith("ENDPOINT")
            ? "https://made-up.openai.azure.com"
            : madeUp(),
        ])
      );
      const { protocol } = new URL(entry.probe.request(env).url);
      return protocol === "https:" ? [] : [entry.id];
    });
    expect(notHttps).toEqual([]);
  });
});

/** A fetch that answers each vendor host as told, and records every address it was asked. */
function fakeFetch(
  answers: Readonly<Record<string, number | "down" | "slow">>
) {
  const asked: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    asked.push(url.host);
    const answer = answers[url.host];
    if (answer === "down" || answer === undefined) {
      throw new TypeError("fetch failed");
    }
    if (answer === "slow") {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("timed out", "TimeoutError"));
        });
      });
    }
    return new Response("{}", { status: answer });
  });
  return { fetcher, asked };
}

const keys = new Map(
  [
    "OPENAI_API_KEY",
    "TELEGRAM_BOT_TOKEN",
    "DUFFEL_API_TOKEN",
    "KERNEL_API_KEY",
    "BRAVE_SEARCH_API_KEY",
  ].map((name) => [name, madeUp()])
);

function keysContext(fetcher: typeof fetch) {
  const out: string[] = [];
  return {
    out,
    context: {
      registry: adapterRegistry,
      readEnv: (name: string) => keys.get(name),
      print: (line: string) => out.push(line),
      printError: (line: string) => out.push(line),
      fetch: fetcher,
    },
  };
}

describe("one free call per key, judged four ways, on fakes (GDB3)", () => {
  it("answered, refused, unreachable and no free probe", async () => {
    const { fetcher } = fakeFetch({
      "api.openai.com": 200,
      "api.telegram.org": 401,
      "api.duffel.com": "down",
    });
    const { context } = keysContext(fetcher);
    const results = await checkKeys(context, [
      "openai",
      "telegram",
      "duffel",
      "brave",
    ]);
    const byName = (name: string) =>
      results.find((result) => result.names.includes(name))?.outcome;
    expect(byName("OPENAI_API_KEY")).toEqual({ kind: "answered" });
    expect(byName("TELEGRAM_BOT_TOKEN")).toEqual({
      kind: "refused",
      status: 401,
    });
    expect(byName("DUFFEL_API_TOKEN")).toEqual({
      kind: "unreachable",
      why: "could not connect",
    });
    expect(byName("BRAVE_SEARCH_API_KEY")).toMatchObject({ kind: "no-probe" });
  });

  it("gives up on a call that never answers", async () => {
    const { fetcher } = fakeFetch({ "api.onkernel.com": "slow" });
    const probe = adapterRegistry.find((entry) => entry.id === "kernel")?.probe;
    if (probe?.kind !== "status-call")
      throw new Error("kernel has a status call");
    const outcome = callProbe(probe, { KERNEL_API_KEY: madeUp() }, fetcher);
    // AbortSignal.timeout runs on the real clock, so this waits the real few seconds.
    await expect(outcome).resolves.toEqual({
      kind: "unreachable",
      why: "no answer in 5 s",
    });
  }, 15_000);

  it("calls once for a key several adapters hold, and names them all", async () => {
    const { fetcher, asked } = fakeFetch({ "api.openai.com": 200 });
    const { context } = keysContext(fetcher);
    const results = await checkKeys(context, [
      "openai",
      "openai-transcribe",
      "openai-web-search",
      "openai-image",
    ]);
    expect(asked).toEqual(["api.openai.com"]);
    expect(results).toEqual([
      {
        names: ["OPENAI_API_KEY"],
        adapters: [
          "openai",
          "openai-transcribe",
          "openai-web-search",
          "openai-image",
        ],
        outcome: { kind: "answered" },
      },
    ]);
  });

  it("follows same-as to the adapter whose read proves the key", () => {
    const voice = adapterRegistry.find(
      (entry) => entry.id === "elevenlabs-voice"
    );
    if (!voice) throw new Error("elevenlabs-voice is registered");
    const resolved = resolveProbe(voice, adapterRegistry);
    expect(resolved.kind === "call" && resolved.owner.id).toBe(
      "elevenlabs-sound"
    );
  });
});

/** The dev market serves outside production, on the made-up keys above. */
async function runKeysCommand(fetcher: typeof fetch) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCtl(["keys"], {
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: (name) => keys.get(name),
    production: false,
    actor: "test-operator",
    database: undefined,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    now: () => Date.parse("2026-11-18T12:00:00Z"),
    fetch: fetcher,
  });
  return { code, printed: [...out, ...err].join("\n"), out, err };
}

describe("pnpm ctl keys (GDB3)", () => {
  it("exits 1 on a refused key, naming it and never its value", async () => {
    const { fetcher } = fakeFetch({ "api.openai.com": 401 });
    const result = await runKeysCommand(fetcher);
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain(
      "key OPENAI_API_KEY (openai, openai-transcribe"
    );
    expect(result.err.join("\n")).toContain("refused (HTTP 401)");
    for (const value of keys.values()) {
      expect(result.printed).not.toContain(value);
    }
  });

  it("exits 0 when every key answers, and prints only names, adapters and outcomes", async () => {
    const { fetcher } = fakeFetch({ "api.openai.com": 200 });
    const result = await runKeysCommand(fetcher);
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      // The helper jobs read the same key since round l12 (LL1).
      "key OPENAI_API_KEY (openai, openai-transcribe, openai-web-search, openai-image, openai-guard, openai-openrouter-memory, openai-ocr): answered"
    );
    expect(result.out.at(-1)).toMatch(/^keys: 1 answered, 0 refused/u);
    for (const value of keys.values()) {
      expect(result.printed).not.toContain(value);
    }
  });

  it("an unreachable vendor is named and does not exit 1", async () => {
    const { fetcher } = fakeFetch({});
    const result = await runKeysCommand(fetcher);
    expect(result.code).toBe(0);
    expect(result.printed).toContain("unreachable (could not connect)");
  });
});

describe("pnpm check's doctor never reaches the network (GDB3)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** The doctor `pnpm check` runs, read from package.json so it cannot drift from it. */
  const scripts = z
    .object({ scripts: z.record(z.string(), z.string()) })
    .parse(JSON.parse(readFileSync("package.json", "utf8"))).scripts;
  const words = (scripts["ctl:doctor"] ?? "").split(/\s+/u);
  const checkDoctor = words.slice(words.indexOf("scripts/ctl.ts") + 1);

  it("is the doctor pnpm check runs", () => {
    expect(scripts.check).toContain("ctl:doctor");
    expect(checkDoctor[0]).toBe("doctor");
  });

  it.each([[checkDoctor], [["doctor"]]])("%j makes no call", async (args) => {
    expect(args[0]).toBe("doctor");
    const reached = vi.fn<typeof fetch>(() => {
      throw new Error("the offline doctor reached the network");
    });
    vi.stubGlobal("fetch", reached);
    const code = await runCtl(args, {
      file: controlPlane,
      registry: adapterRegistry,
      readEnv: (name) => keys.get(name),
      production: true,
      actor: "test-operator",
      database: undefined,
      print: () => undefined,
      printError: () => undefined,
      now: () => Date.parse("2026-11-18T12:00:00Z"),
      fetch: reached,
    });
    expect(code).toBe(0);
    expect(reached).not.toHaveBeenCalled();
  });
});
