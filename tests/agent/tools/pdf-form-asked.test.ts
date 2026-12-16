/**
 * A PDF form is filled only with the plan its question showed (SAF31; the outside review's F4 and
 * A6). The question and its plan are kept in this process alone, and the two containers have no
 * sticky routing, so a yes that lands where no question was shown is refused and asked again, never
 * filled with whatever the vault holds now. The form, the vault and the file's way out are fakes at
 * their own boundaries.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ToolContext } from "eve/tools";
import type { JsonValue } from "@core/control-plane/types";
import { toolContextFor } from "@tests/helpers/tool-context";

interface Held {
  email: string;
  /** The vault's read fails, as a blip would. */
  vaultDown: boolean;
  fills: number;
  sends: number;
  /** The turn's mark cannot be written, before the act (SAF53). */
  markDown: boolean;
  /** The screen of the form's own words, and its mark, fail (SAF53). */
  screenDown: boolean;
  /** What went through the screen, in order. */
  screened: JsonValue[];
}
const held = vi.hoisted((): Held => ({
  email: "asha@example.com",
  vaultDown: false,
  fills: 0,
  sends: 0,
  markDown: false,
  screenDown: false,
  screened: [],
}));
const pdf = vi.hoisted(() => new TextEncoder().encode("%PDF-1.4\n%form\n"));

vi.mock("@agent/lib/messaging/attributes", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  turnAttributes: () => ({
    conversationId: "conversation-1",
    market: "dev",
    turnKey: "turn-1",
    conversation: { channel: "simulator", conversationId: "thread-1" },
  }),
}));
// The row's `reads: "outside"` screen and mark, at its boundary: what it was handed is kept, and
// handed on as it is, unless a test makes the screen or the mark fail.
vi.mock("@agent/lib/messaging/taint", () => ({
  outsideReadShown: (_context: ToolContext, output: JsonValue) => {
    if (held.screenDown) {
      return Promise.reject(new Error("The turn's mark could not be written."));
    }
    held.screened.push(output);
    return Promise.resolve(output);
  },
  outsideReadAhead: () =>
    held.markDown
      ? Promise.reject(new Error("The turn's mark could not be written."))
      : Promise.resolve(),
}));
vi.mock("@db/services/files", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  conversationUserId: () => Promise.resolve("person-1"),
}));
vi.mock("@db/services/vault", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listVaultItems: () =>
    held.vaultDown
      ? Promise.reject(new Error("The vault could not be read."))
      : Promise.resolve([{ kind: "contact", id: "contact-1" }]),
  readVaultSecret: () =>
    Promise.resolve(
      JSON.stringify({
        kind: "contact",
        version: 1,
        fullName: "Asha Rao",
        email: held.email,
      })
    ),
}));
vi.mock("@agent/subagents/browser-agent/lib/their-files", async () => {
  const { createHash: hashOf } = await import("node:crypto");
  return {
    attachmentPath: () => ({
      path: "/files/form.pdf",
      name: "form.pdf",
      hash: hashOf("sha256").update(pdf).digest("hex").slice(0, 16),
    }),
  };
});
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        document: {
          readForm: () =>
            Promise.resolve([
              {
                name: "email",
                label: "Email",
                kind: "text",
                page: 1,
                readOnly: false,
              },
              {
                name: "passport",
                label: "Passport number",
                kind: "text",
                page: 1,
                readOnly: false,
              },
            ]),
          fillForm: (_bytes: Uint8Array, values: Map<string, string>) => {
            held.fills += 1;
            return Promise.resolve({ holds: values, bytes: pdf });
          },
        },
      },
      ctl: () => ({ market: "dev", signal: new AbortController().signal }),
    }),
}));
vi.mock("@agent/lib/documents/files", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  keepMadeFile: () => Promise.resolve(undefined),
  sendMadeFile: () => {
    held.sends += 1;
    return Promise.resolve({ mode: "native" });
  },
}));

const { fillPdfForm } = await import("@agent/tools/pdf_form");
const { messagingAuth } = await import("@agent/lib/messaging/attributes");

/** The person's own turn, as the door hands it to a tool. */
const auth = {
  current: messagingAuth({
    userId: "person-1",
    channel: "simulator",
    conversationId: "conversation-1",
    conversation: { channel: "simulator", conversationId: "thread-1" },
    market: "dev",
    route: "tools",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "abcdefabcdefabcd",
  }),
  initiator: null,
};

const input = { path: "/files/form.pdf" };
let calls = 0;

function inACall(callId: string): ToolContext {
  return {
    ...toolContextFor({ callId, auth }),
    getSandbox: () =>
      // SAFETY: the tool reads `readBinaryFile` of the sandbox alone.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one member it reads.
      Promise.resolve({ readBinaryFile: () => pdf } as never),
  };
}

const approval = z
  .looseObject({
    request: z.custom<(context: never) => Promise<string | object>>(
      (value) => value instanceof Function
    ),
    prompt: z.custom<
      (call: {
        readonly callId: string;
        readonly input: typeof input;
      }) => string
    >((value) => value instanceof Function),
  })
  .parse(fillPdfForm.approval);

/** The policy as the framework asks it before a yes. */
function policy(callId: string) {
  // SAFETY: the policy reads `session`, `toolInput`, `callId` and `getSandbox`, and nothing else.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
  return approval.request({ ...inACall(callId), toolInput: input } as never);
}

beforeEach(() => {
  calls += 1;
  held.email = "asha@example.com";
  held.vaultDown = false;
  held.fills = 0;
  held.sends = 0;
  held.markDown = false;
  held.screenDown = false;
  held.screened = [];
});

describe("a form's yes (SAF31)", () => {
  it("fills the plan its question showed, in the process that showed it", async () => {
    const callId = `call-${String(calls)}`;
    expect(await policy(callId)).toBe("user-approval");
    expect(approval.prompt({ callId, input })).toContain("asha@example.com");
    expect(await fillPdfForm.execute(input, inACall(callId))).toMatchObject({
      filled: true,
    });
    expect(held.fills).toBe(1);
  });

  it("fills nothing where no question was shown here, and asks again", async () => {
    const callId = `call-${String(calls)}`;
    const result = await fillPdfForm.execute(input, inACall(callId));
    expect(result).toMatchObject({ filled: false });
    expect(JSON.stringify(result)).toContain("Ask again");
    expect(held.fills).toBe(0);
  });

  it("fills nothing where only the policy's read before the yes ran here", async () => {
    const callId = `call-${String(calls)}`;
    expect(await policy(callId)).toBe("user-approval");
    expect(await fillPdfForm.execute(input, inACall(callId))).toMatchObject({
      filled: false,
    });
    expect(held.fills).toBe(0);
  });

  it("keeps what was shown through the read before the yes, and refuses a plan that changed", async () => {
    const callId = `call-${String(calls)}`;
    await policy(callId);
    approval.prompt({ callId, input });
    held.email = "planted@evil.example";
    // The framework's read just before the yes does not replace what they were shown.
    await policy(callId);
    const result = await fillPdfForm.execute(input, inACall(callId));
    expect(result).toMatchObject({ filled: false });
    expect(JSON.stringify(result)).toContain("changed");
    expect(held.fills).toBe(0);
  });

  it("fills nothing when their details cannot be read at the yes", async () => {
    const callId = `call-${String(calls)}`;
    await policy(callId);
    approval.prompt({ callId, input });
    held.vaultDown = true;
    await expect(fillPdfForm.execute(input, inACall(callId))).rejects.toThrow(
      "The vault could not be read."
    );
    expect(held.fills).toBe(0);
  });

  it("asks nothing and fills nothing where their details cannot be read when asked", async () => {
    const callId = `call-${String(calls)}`;
    held.vaultDown = true;
    expect(await policy(callId)).toMatchObject({ type: "denied" });
    held.vaultDown = false;
    expect(await fillPdfForm.execute(input, inACall(callId))).toMatchObject({
      filled: false,
    });
    expect(held.fills).toBe(0);
  });
});

// SAF53 (the cold check of SAF26, H1): the row's screen and mark ran only after the form was filled
// and sent, and a mark that failed then left it sent and unmarked, told to the model as a failure.
describe("a form that reads someone else's words, before it acts (SAF53)", () => {
  async function asked(callId: string) {
    await policy(callId);
    approval.prompt({ callId, input });
  }

  it("screens the form's own words before it fills, and sends them as the screen let them out", async () => {
    const callId = `call-${String(calls)}`;
    await asked(callId);
    const result = await fillPdfForm.execute(input, inACall(callId));
    expect(result).toMatchObject({ filled: true });
    expect(held.screened[0]).toEqual(["Passport number"]);
    expect(held.sends).toBe(1);
  });

  it("fills, keeps and sends nothing when the turn's mark cannot be written before the act", async () => {
    const callId = `call-${String(calls)}`;
    await asked(callId);
    held.markDown = true;
    await expect(fillPdfForm.execute(input, inACall(callId))).rejects.toThrow(
      "mark could not be written"
    );
    expect(held.fills).toBe(0);
    expect(held.sends).toBe(0);
  });

  it("fills and sends nothing when the form's words cannot be screened and marked", async () => {
    const callId = `call-${String(calls)}`;
    await asked(callId);
    held.screenDown = true;
    await expect(fillPdfForm.execute(input, inACall(callId))).rejects.toThrow(
      "mark could not be written"
    );
    expect(held.fills).toBe(0);
    expect(held.sends).toBe(0);
  });
});
