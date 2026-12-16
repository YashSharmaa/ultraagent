import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { fakeSmsCodeDefinition } from "./definition";

const folder = mkdtempSync(join(tmpdir(), "sms-fake-contract-"));
/** One line of the fake's outbox, as a lane reads it back. */
const sentLine = z.strictObject({
  to: z.string(),
  code: z.string(),
  at: z.number(),
  reference: z.string(),
  replaces: z.string().optional(),
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

describeAdapterContract("fake-sms", {
  definition: fakeSmsCodeDefinition,
  env: { SMS_CODE_FAKE_OUTBOX: folder },
  noVendor: "A file on this machine. Nothing goes over a network.",
  respond: () => new Response(null, { status: 500 }),
  exercise: async (port, ctl) => {
    await port.sendCode({ to: "+61400000001", code: "123456" }, ctl);
  },
});

describe("the fake code sender", () => {
  const ctl = { market: "dev", signal: new AbortController().signal };
  const dir = mkdtempSync(join(tmpdir(), "sms-fake-"));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const port = fakeSmsCodeDefinition.create({
    env: { SMS_CODE_FAKE_OUTBOX: dir },
    fetch,
    now: () => 1000,
    routeFor: () => ({ model: "unused" }),
  });

  it("puts each code on a line of its outbox, as a phone would get it, with the one it replaced", async () => {
    const first = await port.sendCode(
      { to: "+61412345678", code: "654321" },
      ctl
    );
    expect(first).toMatchObject({ kind: "sent" });
    const reference = first.kind === "sent" ? first.reference : undefined;
    expect(reference).toMatch(/^fake-/u);
    await port.sendCode(
      { to: "+61412345678", code: "123456", replaces: reference },
      ctl
    );
    const lines = readFileSync(join(dir, "sent.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => sentLine.parse(JSON.parse(line)));
    expect(lines[0]).toEqual({
      to: "+61412345678",
      code: "654321",
      at: 1000,
      reference,
    });
    expect(lines[1]).toMatchObject({
      to: "+61412345678",
      code: "123456",
      at: 1000,
      replaces: reference,
    });
    expect(lines[1]?.reference).toMatch(/^fake-/u);
    expect(lines[1]?.reference).not.toBe(reference);
  });

  it("refuses a number a vendor would not text, and a code that is not six digits", async () => {
    expect(
      await port.sendCode({ to: "+61412340000", code: "654321" }, ctl)
    ).toEqual({ kind: "refused", reason: "number" });
    await expect(
      port.sendCode({ to: "+61412345678", code: "12345" }, ctl)
    ).rejects.toMatchObject({ code: "sms_code.bad_code" });
  });

  it("is unavailable until its folder is named, and never in production", () => {
    expect(fakeSmsCodeDefinition.availability({})).toMatchObject({
      available: false,
      missingEnv: ["SMS_CODE_FAKE_OUTBOX"],
    });
    expect(fakeSmsCodeDefinition.devOnly).toBe(true);
  });
});
