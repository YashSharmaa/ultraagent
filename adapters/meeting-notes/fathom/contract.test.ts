import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeFathom, fathomRecordedMeeting } from "@tests/helpers/fake-fathom";
import { PortError } from "@core/ports/common";
import { fathomDefinition } from "./definition";
import { fathomActionItemsOf } from "./port";

const key = ["fathom", "contract", "fake", "key", "0001"].join("-");
const access = { accessToken: key };
const ctl = { market: "us", signal: new AbortController().signal };

function portOn(fake: FakeFathom) {
  return fathomDefinition.create({
    env: {},
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) =>
      Promise.resolve(fake.handle(new Request(input, init))),
  });
}

describeAdapterContract("fathom", {
  definition: fathomDefinition,
  env: {},
  expectedHost: "api.fathom.ai",
  market: "us",
  respond: (() => {
    const fake = new FakeFathom(key, [fathomRecordedMeeting]);
    return (wire) =>
      fake.handle(
        new Request(wire.url, { method: wire.method, headers: wire.headers })
      );
  })(),
  exercise: async (port, contractCtl) => {
    await port.list(
      { access, since: "2026-11-01", maxResults: 5 },
      contractCtl
    );
    await port.read(
      { access, noteId: String(fathomRecordedMeeting.recording_id) },
      contractCtl
    );
  },
});

describe("fathom on the wire, from the recorded meeting", () => {
  it("reads the summary and Fathom's own action items, and the invitees by name, never by address or transcript", async () => {
    const fake = new FakeFathom(key, [fathomRecordedMeeting]);
    const read = await portOn(fake).read({ access, noteId: "123456789" }, ctl);
    expect(read.note).toEqual({
      id: "123456789",
      title: "Acme Corp discovery",
      startedAt: "2026-11-12T16:00:00Z",
      attendees: ["Priya Shah", "Leo Park"],
      url: "https://fathom.video/calls/123456789",
    });
    expect(read.summary).toContain("Acme wants a pilot for 20 seats");
    expect(read.actionItems).toEqual(["Send pricing by Friday"]);
    const shown = JSON.stringify(read);
    expect(shown).not.toContain("@acme.example");
    expect(shown).not.toContain("TRANSCRIPT-SENTINEL");
    expect(fake.hits).toEqual([
      "GET /external/v1/recordings/123456789/summary",
      "GET /external/v1/meetings?include_action_items=true",
    ]);
    expect(fake.hits.join(" ")).not.toContain("include_transcript");
  });

  it("lists meetings since a day as a timestamp, light calls only", async () => {
    const fake = new FakeFathom(key, [fathomRecordedMeeting]);
    const found = await portOn(fake).list(
      { access, since: "2026-11-01", maxResults: 5 },
      ctl
    );
    expect(found.map((note) => note.id)).toEqual(["123456789"]);
    expect(fake.hits).toEqual([
      "GET /external/v1/meetings?created_after=2026-11-01T00%3A00%3A00Z",
    ]);
  });

  it("says a refused key needs connecting again, and refuses an id that is not a recording's", async () => {
    const port = portOn(new FakeFathom("someone-else-entirely"));
    await expect(
      port.list({ access, since: "2026-11-01", maxResults: 5 }, ctl)
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unauthorized"
    );
    await expect(
      port.read({ access, noteId: "../admin" }, ctl)
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.not_found"
    );
  });

  it("falls back to the summary's own next-steps heading when Fathom lists no items", () => {
    expect(
      fathomActionItemsOf(
        fathomRecordedMeeting.default_summary?.markdown_formatted ?? ""
      )
    ).toEqual([
      "Priya to send pricing by Friday",
      "Leo to confirm the security review owner",
    ]);
  });
});
