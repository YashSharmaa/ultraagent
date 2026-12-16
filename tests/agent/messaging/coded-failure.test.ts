/**
 * A database error's message holds the query and every parameter, and the framework logs
 * what a tool throws. So a tool's failure leaves as a code, and a log shows nothing else.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ToolWorkError,
  withCodedFailure,
  withoutNul,
} from "@agent/lib/coded-failure";

vi.mock("@db", () => ({ db: {} }));

const { logFailure } = await import("@agent/lib/messaging/trace");

const words = "my card pin is 4471 and I live at 12 Walnut Street";

/** What a driver throws: the statement and its parameters in the message and the cause. */
function databaseFailure() {
  const driver = Object.assign(new Error(`value too long: ${words}`), {
    code: "22001",
  });
  return new Error(
    `Failed query: insert into user_profiles values ($1) params: ${words}`,
    { cause: driver }
  );
}

function printedBy(run: () => void) {
  const printed: string[] = [];
  const keep = (...lines: readonly unknown[]) => {
    printed.push(lines.map(String).join(" "));
  };
  vi.spyOn(console, "error").mockImplementation(keep);
  vi.spyOn(console, "warn").mockImplementation(keep);
  vi.spyOn(console, "log").mockImplementation(keep);
  run();
  return printed.join("\n");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a tool's failure", () => {
  it("leaves as a code, with no message of its own and no cause", async () => {
    const failure = await withCodedFailure(() =>
      Promise.reject(databaseFailure())
    ).catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(ToolWorkError);
    expect(failure).toMatchObject({ code: "db.22001" });
    expect(String(failure)).not.toContain("Walnut");
    expect(JSON.stringify(failure)).not.toContain("Walnut");
    expect(failure).not.toHaveProperty("cause");
  });

  it("does not take a code that could hold words", async () => {
    const worded = Object.assign(new Error("x"), { code: words });
    await expect(
      withCodedFailure(() => Promise.reject(worded))
    ).rejects.toMatchObject({ code: "tool.failed" });
  });

  it("leaves a cancellation as a cancellation", async () => {
    const aborted = new DOMException("Aborted", "AbortError");
    await expect(withCodedFailure(() => Promise.reject(aborted))).rejects.toBe(
      aborted
    );
  });

  it("passes through what a caller says is its own", async () => {
    const own = new Error("mine");
    await expect(
      withCodedFailure(
        () => Promise.reject(own),
        (cause) => cause === own
      )
    ).rejects.toBe(own);
  });

  it("gives back what the work made", async () => {
    await expect(withCodedFailure(() => Promise.resolve(7))).resolves.toBe(7);
  });
});

describe("what a model passes a tool", () => {
  it("has no NUL left in it, anywhere in it, because Postgres refuses the whole write", () => {
    expect(
      withoutNul({ name: "As\u0000ha", deep: [{ city: "\u0000Pune" }] })
    ).toEqual({ name: "Asha", deep: [{ city: "Pune" }] });
  });
});

describe("the log", () => {
  it("gets a code, whatever the error said", () => {
    const printed = printedBy(() => {
      logFailure("inbound", Object.assign(new Error(words), { code: "22001" }));
    });
    expect(printed).toContain("22001");
    expect(printed).toContain("inbound");
    expect(printed).not.toContain("Walnut");
    expect(printed).not.toContain("4471");
  });

  it("gets a class of error when there is no code, and no words", () => {
    const printed = printedBy(() => {
      logFailure("inbound", new TypeError(words));
      logFailure("inbound", words);
    });
    expect(printed).toContain("TypeError");
    expect(printed).toContain("unknown");
    expect(printed).not.toContain("Walnut");
  });
});
