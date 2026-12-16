/**
 * The memory page's days on their clock (OS-5). Its list wrote each thing done for them, and its
 * opening line, in UTC, so something done at 7 pm UTC read as the day before for anyone far enough
 * east of it that their clock had already passed midnight. The record and its
 * person are made up; the zone is read as `zoneOfUser` reads it, here a stand-in. Variants: India,
 * Sydney, Los Angeles, and nobody's zone known.
 */
import { describe, expect, it, vi } from "vitest";
import plane from "@config/control-plane";

interface Out {
  zone: string | undefined;
}

const out = vi.hoisted((): Out => ({ zone: undefined }));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({ productionComposition: {} }));
vi.mock("@db/services/memory-documents", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  zoneOfUser: async () => out.zone,
}));
vi.mock("@db/services/memory-page", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  memoryOfPerson: async () => [],
  activityOfPerson: async () => [
    {
      at: new Date(Date.UTC(2026, 10, 20, 19, 0)),
      line: "Sent the reminder you asked for",
      type: "made_up",
    },
  ],
}));

const { memorySnapshot } = await import("@agent/lib/memory/snapshot");

async function doneLineIn(zone: string | undefined) {
  out.zone = zone;
  const { page } = await memorySnapshot({
    plane,
    userId: "made-up-user",
    market: "dev",
    now: Date.UTC(2026, 10, 20, 20, 0),
  });
  const items = page.sections.flatMap((section) =>
    section.blocks.flatMap((block) =>
      block.type === "list" ? block.items : []
    )
  );
  return { line: items.find((item) => item.includes("reminder")), page };
}

describe("the memory page's days, on their clock (OS-5)", () => {
  it("India: done at 7 pm UTC on the 20th reads as the 21st, and the page carries the zone", async () => {
    const { line, page } = await doneLineIn("Asia/Kolkata");
    expect(line?.startsWith("Nov 21:")).toBe(true);
    expect(page.zone).toBe("Asia/Kolkata");
  });

  it("Sydney reads the 21st too; Los Angeles the 20th", async () => {
    expect((await doneLineIn("Australia/Sydney")).line).toMatch(/^Nov 21:/u);
    expect((await doneLineIn("America/Los_Angeles")).line).toMatch(/^Nov 20:/u);
  });

  it("with no zone known it reads as before, in UTC, and carries none", async () => {
    const { line, page } = await doneLineIn(undefined);
    expect(line).toMatch(/^Nov 20:/u);
    expect(page.zone).toBeUndefined();
  });
});
