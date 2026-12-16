import { afterEach, describe, expect, it, vi } from "vitest";
import { granolaDefinition } from "@adapters/meeting-notes/granola/definition";
import { fathomDefinition } from "@adapters/meeting-notes/fathom/definition";
import { firefliesDefinition } from "@adapters/meeting-notes/fireflies/definition";
import {
  callDigestGate,
  csvRows,
  digestText,
  digestsSaying,
  fileCallDigest,
  forgetCallItems,
  trackerColumns,
  visibleCallItems,
} from "@core/teams/calls";
import type {
  CallFiles,
  CallItem,
  CallTeam,
  CallTelemetry,
} from "@core/teams/calls";
import { PortError } from "@core/ports/common";
import type { FilesPort } from "@core/ports/files";
import type { MeetingNotesPort } from "@core/ports/work-apps";
import { fileCallToTeam } from "@agent/lib/teams/calls";
import { FakeCallFiles } from "@tests/helpers/fake-call-files";
import { FakeFathom, fathomRecordedMeeting } from "@tests/helpers/fake-fathom";
import {
  FakeFirefliesServer,
  firefliesRecordedTranscript,
} from "@tests/helpers/fake-fireflies";
import { FakeGranola } from "@tests/helpers/fake-granola";

const granolaKey = ["grn", "calls", "fake", "0123456789abcdef"].join("_");
const ctl = { market: "us", signal: new AbortController().signal };

/** A Granola note shaped as Granola's templates write it, with every line invented. */
const call = {
  id: "not_CallDigest0001",
  title: "Northwind pilot call",
  createdAt: "2026-11-12T10:30:00Z",
  startAt: "2026-11-12T10:00:00Z",
  attendees: [
    { name: "Ana Gomez", email: "ana@seedfund.example" },
    { name: "Raj Mehta", email: "raj@northwind.example" },
  ],
  summaryMarkdown: [
    "### Summary",
    "- NOTE-SENTINEL-1 Northwind wants a 30-seat pilot in January",
    "- Budget signed off by their CFO",
    "",
    "### Action items",
    "- [ ] Ana: send the order form by Friday",
    "- Raj to share the usage numbers",
    "",
    "### Risks",
    "- NOTE-SENTINEL-2 Security review could slip to February",
  ].join("\n"),
};

function granolaPort(fake: FakeGranola) {
  return granolaDefinition.create({
    env: {},
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) =>
      Promise.resolve(fake.handle(new Request(input, init))),
  });
}

function teamOf(files: FakeCallFiles, members: CallTeam["members"]): CallTeam {
  files.folder("team-folder-1", "Sales calls");
  files.sheet("tracker-1", "Call tracker", trackerColumns);
  return {
    teamId: "team-1",
    folderId: "team-folder-1",
    trackerFileId: "tracker-1",
    members,
  };
}

const ana = { userId: "user-ana", yesAt: new Date("2026-11-10T09:00:00Z") };
const raj = { userId: "user-raj", yesAt: new Date("2026-11-10T09:05:00Z") };

function fileAs(
  userId: string,
  ports: Parameters<typeof fileCallDigest>[0],
  team: CallTeam | undefined,
  noteId = call.id,
  overrides: Partial<Parameters<typeof fileCallDigest>[1]> = {}
) {
  return fileCallDigest(
    ports,
    {
      gate: { driveOn: true, teamsOn: true },
      team,
      userId,
      provider: "granola",
      notesAccess: { accessToken: granolaKey, provider: "granola" },
      filesAccess: { accessToken: `drive-token-${userId}` },
      noteId,
      account: "Northwind",
      owner: "Ana Gomez",
      stage: "Pilot",
      nextStep: "Send the order form by Friday",
      layout: "3p",
      today: "2026-11-15",
      ...overrides,
    },
    ctl
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a call filed to the team folder (CDT5)", () => {
  it("a Granola fixture note yields 1 Doc in the team folder and 1 tracker row with all 6 fields, both read back", async () => {
    const files = new FakeCallFiles();
    const team = teamOf(files, [ana, raj]);
    const granola = new FakeGranola(granolaKey, { notes: [call] });
    const outcome = await fileAs(
      ana.userId,
      { notes: granolaPort(granola), files: files.port },
      team
    );

    expect(outcome.filed).toBe(true);
    if (!outcome.filed) return;
    const docs = files.inFolder("team-folder-1");
    expect(docs).toHaveLength(1);
    expect(docs[0]?.id).toBe(outcome.docFileId);
    expect(docs[0]?.text).toContain(
      "Progress\n- NOTE-SENTINEL-1 Northwind wants a 30-seat pilot in January"
    );
    expect(docs[0]?.text).toContain(
      "Plans\n- Ana: send the order form by Friday"
    );
    expect(docs[0]?.text).toContain(
      "Problems\n- NOTE-SENTINEL-2 Security review could slip to February"
    );

    const rows = files.files.get("tracker-1")?.rows ?? [];
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual([
      "2026-11-12",
      "Northwind",
      "Ana Gomez",
      "Pilot",
      "Send the order form by Friday",
      outcome.docUrl,
    ]);
    expect(rows[1]?.every((cell) => cell !== "")).toBe(true);

    // Read back before telling anyone: the Doc's folder and words, then the Sheet, in that order.
    expect(files.calls).toEqual([
      "create",
      "parentsOf",
      "read",
      "appendRows",
      "read",
    ]);
    expect(outcome.items.map((item) => [item.kind, item.title])).toEqual([
      ["call-digest", "Call digest, 12 Nov 2026"],
      ["tracker-row", "Call digest, 12 Nov 2026"],
    ]);
  });

  it("claims nothing when the read-back does not find the Doc in the team folder or the whole row", async () => {
    const files = new FakeCallFiles();
    const team = teamOf(files, [ana]);
    const granola = new FakeGranola(granolaKey, { notes: [call] });
    const misplaced = {
      ...files.port,
      parentsOf: () => Promise.resolve(["app-folder"]),
    };
    await expect(
      fileAs(
        ana.userId,
        { notes: granolaPort(granola), files: misplaced },
        team
      )
    ).resolves.toEqual({ filed: false, reason: "doc_not_in_folder" });

    const dropped = {
      ...files.port,
      appendRows: () => Promise.resolve({ range: "Sheet1!A9:F9", rows: 1 }),
    };
    await expect(
      fileAs(ana.userId, { notes: granolaPort(granola), files: dropped }, team)
    ).resolves.toEqual({ filed: false, reason: "row_read_back" });
  });

  // Finding 125 (cold audit, 2026-11-18): a digest that was not filed stayed in the team folder,
  // and its tracker row stayed in the Sheet, so teammates read a call nobody was told was filed.
  it("takes back what it made when it files nothing, and says so when it cannot", async () => {
    const files = new FakeCallFiles();
    const team = teamOf(files, [ana]);
    const granola = new FakeGranola(granolaKey, { notes: [call] });
    const madeDocs = () =>
      [...files.files.values()].filter((file) => file.kind === "document");

    const unreadable = {
      ...files.port,
      read: () =>
        Promise.resolve({
          file: {
            id: "x",
            kind: "document" as const,
            name: "x",
            url: "https://docs.google.com/document/d/x/edit",
            modifiedAt: undefined,
          },
          text: "",
          truncated: false,
        }),
    };
    await expect(
      fileAs(
        ana.userId,
        { notes: granolaPort(granola), files: unreadable },
        team
      )
    ).resolves.toEqual({ filed: false, reason: "doc_read_back" });
    expect(madeDocs().map((file) => file.trashed)).toEqual([true]);

    // The row went in, but read back changed: the Doc goes to the bin and the row is emptied.
    const changed = {
      ...files.port,
      appendRows: async (
        request: Parameters<typeof files.port.appendRows>[0],
        at: typeof ctl
      ) =>
        files.port.appendRows(
          { ...request, rows: request.rows.map((row) => row.with(0, "1999")) },
          at
        ),
    };
    await expect(
      fileAs(ana.userId, { notes: granolaPort(granola), files: changed }, team)
    ).resolves.toEqual({ filed: false, reason: "row_read_back" });
    expect(madeDocs().map((file) => file.trashed)).toEqual([true, true]);
    const tracker = files.files.get("tracker-1");
    expect(tracker?.rows.slice(1).flat().join("")).toBe("");

    const stuck = {
      ...unreadable,
      trash: () => Promise.reject(new PortError("connector.status", "No.")),
    };
    await expect(
      fileAs(ana.userId, { notes: granolaPort(granola), files: stuck }, team)
    ).resolves.toEqual({ filed: false, reason: "cleanup_failed" });
  });

  it("files Fathom's and Fireflies' recorded notes the same way, in the FAQ shape too", async () => {
    const files = new FakeCallFiles();
    const team = teamOf(files, [ana]);
    const fathomKey = ["fathom", "calls", "fake"].join("-");
    const fathom = fathomDefinition.create({
      env: {},
      now: () => Date.now(),
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) =>
        Promise.resolve(
          new FakeFathom(fathomKey, [fathomRecordedMeeting]).handle(
            new Request(input, init)
          )
        ),
    });
    const fromFathom = await fileAs(
      ana.userId,
      { notes: fathom, files: files.port },
      team,
      "123456789",
      {
        provider: "fathom",
        notesAccess: { accessToken: fathomKey },
        account: "Acme Corp",
        layout: "faq",
        nextStep: undefined,
      }
    );
    expect(fromFathom.filed).toBe(true);
    const fireKey = ["fireflies", "calls", "fake"].join("-");
    const fireflies = firefliesDefinition.create({
      env: {},
      now: () => Date.now(),
      routeFor: () => ({ model: "none" }),
      fetch: (input, init) =>
        new FakeFirefliesServer(fireKey, [firefliesRecordedTranscript]).handle(
          new Request(input, init)
        ),
    });
    const fromFireflies = await fileAs(
      ana.userId,
      { notes: fireflies, files: files.port },
      team,
      firefliesRecordedTranscript.id,
      {
        provider: "fireflies",
        notesAccess: { accessToken: fireKey },
        account: "Globex",
      }
    );
    expect(fromFireflies.filed).toBe(true);
    const docs = files.inFolder("team-folder-1");
    expect(docs).toHaveLength(2);
    expect(docs[0]?.text).toContain(
      "What happens next?\n- Send pricing by Friday"
    );
    expect(docs[1]?.text).toContain(
      "Plans\n- Sam Lee: Send the renewal quote with the add-on"
    );
    const rows = files.files.get("tracker-1")?.rows ?? [];
    expect(rows.slice(1).map((row) => [row[0], row[1], row[4]])).toEqual([
      ["2026-11-12", "Acme Corp", "Send pricing by Friday"],
      ["2026-11-13", "Globex", "Send the order form by Friday"],
    ]);
  });
});

describe("who sees team digests (CDT6)", () => {
  it("a non-member sees 0 team digests, and cannot file one", async () => {
    const files = new FakeCallFiles();
    const team = teamOf(files, [ana, raj]);
    const granola = new FakeGranola(granolaKey, { notes: [call] });
    const outcome = await fileAs(
      ana.userId,
      { notes: granolaPort(granola), files: files.port },
      team
    );
    if (!outcome.filed) throw new Error("not filed");

    expect(visibleCallItems(raj.userId, team, outcome.items)).toHaveLength(2);
    expect(visibleCallItems("user-outsider", team, outcome.items)).toHaveLength(
      0
    );
    // Invited but no yes yet: the member row does not exist until their own yes (B9's TMK6).
    const invitedOnly = { ...team, members: [ana] };
    expect(
      visibleCallItems(raj.userId, invitedOnly, outcome.items)
    ).toHaveLength(0);

    await expect(
      fileAs(
        "user-outsider",
        { notes: granolaPort(granola), files: files.port },
        team
      )
    ).resolves.toEqual({ filed: false, reason: "not_a_member" });
    expect(files.inFolder("team-folder-1")).toHaveLength(1);
  });

  it("stays off until Drive and the team switch are both on", () => {
    const files = new FakeCallFiles();
    const team = teamOf(files, [ana]);
    expect(
      callDigestGate({
        driveOn: false,
        teamsOn: true,
        team,
        userId: ana.userId,
      })
    ).toBe("drive_off");
    expect(
      callDigestGate({
        driveOn: true,
        teamsOn: false,
        team,
        userId: ana.userId,
      })
    ).toBe("teams_off");
    expect(
      callDigestGate({ driveOn: true, teamsOn: true, team, userId: ana.userId })
    ).toBeUndefined();
  });
});

describe("a member's forget (CDT6)", () => {
  it("removes their digests and tracker rows, read back, and leaves everyone else's", async () => {
    const files = new FakeCallFiles();
    const team = teamOf(files, [ana, raj]);
    const second = {
      ...call,
      id: "not_CallDigest0002",
      title: "Northwind follow-up",
    };
    const granola = new FakeGranola(granolaKey, { notes: [call, second] });
    const notes = granolaPort(granola);
    const items: CallItem[] = [];
    for (const [userId, noteId] of [
      [ana.userId, call.id],
      [raj.userId, second.id],
      [ana.userId, second.id],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Filed one after another, as people would.
      const outcome = await fileAs(
        userId,
        { notes, files: files.port },
        team,
        noteId
      );
      if (!outcome.filed) throw new Error("not filed");
      items.push(...outcome.items);
    }
    expect(files.inFolder("team-folder-1")).toHaveLength(3);

    const forgot = await forgetCallItems(
      { files: files.port },
      {
        access: { accessToken: "drive-token-user-ana" },
        userId: ana.userId,
        items,
      },
      ctl
    );
    expect(forgot.kept).toEqual([]);
    expect(forgot.removed).toHaveLength(4);

    const left = files.inFolder("team-folder-1");
    expect(left).toHaveLength(1);
    const rows = (files.files.get("tracker-1")?.rows ?? []).filter((row) =>
      row.some((cell) => cell !== "")
    );
    expect(rows).toHaveLength(2);
    expect(rows[1]?.[5]).toContain(left[0]?.id ?? "missing");

    const remaining = items.filter(
      (item) => !forgot.removed.includes(item.ref)
    );
    const afterTeam = { ...team, members: [raj] };
    expect(
      visibleCallItems(raj.userId, afterTeam, remaining).map(
        (item) => item.userId
      )
    ).toEqual([raj.userId, raj.userId]);
    expect(
      visibleCallItems(raj.userId, afterTeam, items).every(
        (item) => item.userId === raj.userId
      )
    ).toBe(true);
  });
});

describe("no note text in telemetry or logs (CDT7)", () => {
  it("keeps the note's words out of every telemetry field, every console line and every team item", async () => {
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map((arg) => JSON.stringify(arg)).join(" "));
      });
    }
    const fields: CallTelemetry[] = [];
    const note = (field: CallTelemetry) => {
      fields.push(field);
    };
    const files = new FakeCallFiles();
    const team = teamOf(files, [ana]);
    const granola = new FakeGranola(granolaKey, { notes: [call] });
    const filed = await fileAs(
      ana.userId,
      { notes: granolaPort(granola), files: files.port, note },
      team
    );
    const refused = await fileAs(
      ana.userId,
      {
        notes: granolaPort(granola),
        files: { ...files.port, parentsOf: () => Promise.resolve([]) },
        note,
      },
      team
    );
    if (!filed.filed) throw new Error("not filed");
    await forgetCallItems(
      { files: files.port, note },
      { access: { accessToken: "t" }, userId: ana.userId, items: filed.items },
      ctl
    );

    expect(refused.filed).toBe(false);
    expect(fields.length).toBeGreaterThanOrEqual(3);
    const seen = JSON.stringify({ fields, lines, items: filed.items });
    for (const words of [
      "NOTE-SENTINEL",
      "30-seat pilot",
      "Security review",
      "order form",
      "Northwind",
      "Ana Gomez",
      "Raj Mehta",
      granolaKey,
    ]) {
      expect(seen).not.toContain(words);
    }
    for (const field of fields) {
      for (const value of Object.values(field)) {
        expect(String(value).length).toBeLessThanOrEqual(24);
      }
    }
  });
});

describe("the digest's words", () => {
  it("reads a tracker back as RFC 4180 rows, quotes and commas included", () => {
    expect(csvRows('a,"b, c","say ""hi"""\n1,2,3')).toEqual([
      ["a", "b, c", 'say "hi"'],
      ["1", "2", "3"],
    ]);
  });

  it("keeps connector text to words: no control or direction characters", () => {
    const text = digestText("3p", {
      title: "Call‮ evil",
      day: "2026-11-12",
      account: "Acme\u0007",
      owner: "Ana",
      stage: "Pilot",
      nextStep: "Ship",
      attendees: [],
      noteUrl: undefined,
      summary: "- line one​",
      actionItems: [],
    });
    for (const hidden of ["\u0007", "\u200b", "\u202e"]) {
      expect(text.includes(hidden)).toBe(false);
    }
    expect(text).toContain("Problems\n- None raised.");
  });
});

/** Call digests of one person, by their Docs' ids. */
const digestItems = (refs: readonly string[], userId = "me") =>
  refs.map((ref) => ({ userId, kind: "call-digest" as const, ref }));

describe("which digests a forget by word reaches (R3Y4)", () => {
  const ctlHere = { market: "in", signal: new AbortController().signal };
  const docs = new Map([
    ["doc-acme", "2026-11-15 Acme: kickoff"],
    ["doc-other", "2026-11-15 Globex: renewal"],
    ["doc-theirs", "2026-11-15 Acme: theirs"],
  ]);
  const reads: string[] = [];
  const files: Pick<CallFiles, "read"> = {
    read: (request) => {
      reads.push(request.fileId);
      if (request.fileId === "doc-gone")
        return Promise.reject(new PortError("connector.not_found", "gone"));
      if (request.fileId === "doc-locked")
        return Promise.reject(new Error("The store would not say."));
      return Promise.resolve({
        file: {
          id: request.fileId,
          kind: "document",
          name: "Digest",
          url: undefined,
          modifiedAt: undefined,
        },
        text: docs.get(request.fileId) ?? "",
        truncated: false,
      });
    },
  };

  it("reads only their own digests, matches the words, and counts what it could not read", async () => {
    reads.length = 0;
    const found = await digestsSaying(
      files,
      {
        access: { accessToken: ["fake", "drive", "access"].join("-") },
        userId: "me",
        items: [
          ...digestItems(["doc-acme", "doc-other", "doc-gone", "doc-locked"]),
          ...digestItems(["doc-theirs"], "them"),
          { userId: "me", kind: "tracker-row", ref: "t/doc-acme" },
        ],
        says: (text) => text.includes("Acme"),
        max: 25,
      },
      ctlHere
    );
    expect(found).toEqual({ saying: ["doc-acme"], unread: ["doc-locked"] });
    expect(reads).toEqual(["doc-acme", "doc-other", "doc-gone", "doc-locked"]);
  });

  it("reads no more than its cap, and says the rest are unread", async () => {
    reads.length = 0;
    const found = await digestsSaying(
      files,
      {
        access: { accessToken: ["fake", "drive", "access"].join("-") },
        userId: "me",
        items: digestItems(["doc-other", "doc-acme"]),
        says: (text) => text.includes("Acme"),
        max: 1,
      },
      ctlHere
    );
    expect(found).toEqual({ saying: [], unread: ["doc-acme"] });
    expect(reads).toEqual(["doc-other"]);
  });
});

describe("filing a call where Drive's write cannot be asked for (AF1)", () => {
  it("is drive_off before anything is read or made", async () => {
    const touched: string[] = [];
    const refuse = (name: string) => () => {
      touched.push(name);
      return Promise.reject(new Error("Nothing should be called."));
    };
    /* oxlint-disable typescript/no-unsafe-type-assertion -- Ports nobody may call. */
    // SAFETY: every method refuses and records itself; none is meant to be reached.
    const files = new Proxy(
      {},
      { get: (_, name) => refuse(String(name)) }
    ) as FilesPort;
    // SAFETY: the same, for the notes.
    const notes = new Proxy(
      {},
      { get: (_, name) => refuse(String(name)) }
    ) as MeetingNotesPort;
    /* oxlint-enable typescript/no-unsafe-type-assertion */
    await expect(
      fileCallToTeam({
        userId: "user-ana",
        teamId: "team-sales",
        teamName: "Sales",
        role: "admin",
        market: "us",
        driveOn: false,
        notes: {
          port: notes,
          access: { accessToken: granolaKey, provider: "granola" },
        },
        files: { port: files, access: { accessToken: "drive-token-ana" } },
        provider: "granola",
        noteId: call.id,
        account: "Northwind",
        owner: "Ana Gomez",
        stage: "Pilot",
        nextStep: undefined,
        layout: "3p",
        today: "2026-11-18",
        ctl: { market: "us", signal: new AbortController().signal },
      })
    ).resolves.toEqual({ filed: false, reason: "drive_off" });
    expect(touched).toEqual([]);
  });
});
