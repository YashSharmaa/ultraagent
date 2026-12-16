/**
 * `make_document` takes a look from the themes table by id, never a free colour (THM1, FDX3):
 * the tool's own input schema refuses a hex, and an id the table holds is kept for the spec.
 */
import type * as EveTools from "eve/tools";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { themeIds } from "@core/design/themes";
import documents from "@agent/tools/documents";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
} from "@tests/helpers/dynamic";

vi.mock("eve/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof EveTools>()),
  defineDynamic: <T>(fn: T) => fn,
}));

/** A worker granted `make_document`, the one caller that resolves it without a turn's attributes. */
const worker = {
  current: {
    authenticator: "task-worker",
    principalId: "better-auth:user-1",
    principalType: "user",
    attributes: {
      taskId: "00000000-0000-4000-8000-000000000001",
      rootId: "00000000-0000-4000-8000-000000000001",
      attempt: "1",
      market: "us",
      channel: "telegram",
      subjectHash: "a".repeat(32),
      traceId: "b".repeat(32),
      grantedTools: "make_document,finish_task",
      kind: "research",
    },
  },
  initiator: null,
};

async function inputSchema() {
  const resolved = await evaluateDynamic(
    documents,
    dynamicContextFor({ auth: worker })
  );
  const schema: unknown = dynamicTool(resolved, "make_document").inputSchema;
  if (!(schema instanceof z.ZodType)) throw new Error("not a zod schema");
  return schema;
}

const base = {
  format: "pptx",
  title: "Quarterly update",
  slides: [{ title: "Where we are", bullets: ["On track"] }],
};

describe("make_document's look (THM1, FDX3)", () => {
  it("refuses a free colour as a theme", async () => {
    const schema = await inputSchema();
    for (const theme of ["#FF0000", "FF0000", "rgb(255,0,0)", "red"])
      expect(schema.safeParse({ ...base, theme }).success).toBe(false);
  });

  it("keeps every theme id, mode and density the table holds", async () => {
    const schema = await inputSchema();
    for (const theme of themeIds) {
      const parsed = schema.safeParse({
        ...base,
        theme,
        mode: "persuade",
        density: "light",
      });
      expect(parsed.success).toBe(true);
      expect(parsed.data).toMatchObject({ theme, mode: "persuade" });
    }
    expect(schema.safeParse(base).success).toBe(true);
    expect(schema.safeParse({ ...base, mode: "shout" }).success).toBe(false);
  });
});
