/**
 * The team's call tracker is kept only once it is read back where it sits and as made (B10's item
 * 5, decision RTP3): a Sheet that did not land in the team folder goes to the bin, and one whose
 * headings do not read back is never kept. The made-and-read-back path runs on the real Drive
 * adapter in `call-digest-tool.test.ts`; here the in-memory store, bent each way.
 */
import { describe, expect, it } from "vitest";
import { makeCallTracker } from "@core/teams/calls";
import { FakeCallFiles } from "@tests/helpers/fake-call-files";

const ctl = { market: "us", signal: new AbortController().signal };
const access = {
  accessToken: "drive-token-tracker",
  provider: "google" as const,
};

describe("the call tracker's read-back (B10-5)", () => {
  it("a Sheet that lands outside the team folder goes to the bin and is not kept", async () => {
    const files = new FakeCallFiles();
    files.folder("team-folder", "Sales");
    const outcome = await makeCallTracker(
      { ...files.port, parentsOf: () => Promise.resolve(["root"]) },
      { access, folderId: "team-folder", teamName: "Sales" },
      ctl
    );
    expect(outcome).toEqual({ made: false, reason: "tracker_not_in_folder" });
    const made = [...files.files.values()].filter(
      (file) => file.kind === "spreadsheet"
    );
    expect(made).toHaveLength(1);
    expect(made[0]?.trashed).toBe(true);
  });

  it("a Sheet whose six headings do not read back is never kept as the tracker", async () => {
    const files = new FakeCallFiles();
    files.folder("team-folder", "Sales");
    // This store keeps a Sheet's upload as words, not rows, so its first tab reads back empty.
    const outcome = await makeCallTracker(
      files.port,
      { access, folderId: "team-folder", teamName: "Sales" },
      ctl
    );
    expect(outcome).toEqual({ made: false, reason: "tracker_read_back" });
  });
});
