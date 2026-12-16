/**
 * OWN68: a job's worker reads their OneDrive, read only, once Microsoft's files are on: the files
 * through our own Microsoft grant's files port, kept as a read of theirs, and nothing written.
 */
import { describe, expect, it, vi } from "vitest";
import type * as Settings from "@config/settings";
import type { Ctl } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import type { FilesPort, WorkFile } from "@core/ports/files";
import type * as Client from "@agent/lib/google-workspace/client";
import type * as Read from "@agent/lib/google-workspace/read";
import { toolContextFor } from "@tests/helpers/tool-context";

interface Asked {
  readonly provider: string;
  readonly port: string;
  readonly ability: string;
}

interface State {
  asked: Asked[];
  read: string[];
}

const state = vi.hoisted((): State => ({ asked: [], read: [] }));

vi.mock("@config/settings", async (original) => {
  const settings = await original<typeof Settings>();
  return {
    ...settings,
    fileStores: { ...settings.fileStores, microsoftFiles: true },
  };
});

const file: WorkFile = {
  id: "01ABC",
  name: "Q3 plan.xlsx",
  kind: "spreadsheet",
  url: "https://onedrive.example/01ABC",
  modifiedAt: undefined,
};

vi.mock("@agent/lib/google-workspace/client", () => ({
  withConnectedAccount: <T>(
    _ctx: Parameters<typeof Client.withConnectedAccount>[0],
    provider: string,
    port: string,
    ability: string,
    run: (
      stack: { readonly files: Pick<FilesPort, "list" | "read"> },
      access: ConnectorAccess,
      ctl: Ctl
    ) => Promise<T>
  ) => {
    state.asked.push({ provider, port, ability });
    return run(
      {
        files: {
          list: () => Promise.resolve([file]),
          read: () =>
            Promise.resolve({ file, text: "Region,Target", truncated: false }),
        },
      },
      { accessToken: "t", provider: "microsoft" },
      { market: "au", signal: new AbortController().signal }
    );
  },
}));
vi.mock("@agent/lib/google-workspace/read", () => ({
  asConnectorRead: (
    _ctx: Parameters<typeof Read.asConnectorRead>[0],
    text: string
  ) => {
    state.read.push(text);
    return Promise.resolve({ evidence_id: "r1", text });
  },
}));

const { onedriveFind, onedriveRead } = await import("@agent/tools/onedrive");

describe("OneDrive's reads for a job's worker (OWN68)", () => {
  it("finds and reads a file through our Microsoft grant's files, read only, kept as a read", async () => {
    await onedriveFind.execute(
      { query: "plan", maxResults: 5 },
      toolContextFor()
    );
    await onedriveRead.execute(
      { fileId: "01ABC", maxChars: 1000 },
      toolContextFor()
    );
    expect(state.asked).toEqual([
      { provider: "microsoft", port: "files", ability: "files.read" },
      { provider: "microsoft", port: "files", ability: "files.read" },
    ]);
    expect(state.read[0]).toContain("Q3 plan.xlsx");
    expect(state.read[1]).toContain("Region,Target");
  });
});
