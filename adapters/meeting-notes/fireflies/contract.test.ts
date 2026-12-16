import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import {
  FakeFirefliesServer,
  firefliesRecordedTranscript,
} from "@tests/helpers/fake-fireflies";
import { PortError } from "@core/ports/common";
import { firefliesDefinition } from "./definition";

const key = ["fireflies", "contract", "fake", "key", "0001"].join("-");
const access = { accessToken: key };
const ctl = { market: "us", signal: new AbortController().signal };

function portOn(fake: FakeFirefliesServer) {
  return firefliesDefinition.create({
    env: {},
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: (input, init) => fake.handle(new Request(input, init)),
  });
}

describeAdapterContract("fireflies", {
  definition: firefliesDefinition,
  env: {},
  expectedHost: "api.fireflies.ai",
  market: "us",
  respond: (() => {
    const fake = new FakeFirefliesServer(key, [firefliesRecordedTranscript]);
    return (wire) =>
      fake.handle(
        new Request(wire.url, {
          method: wire.method,
          headers: wire.headers,
          body: wire.body,
        })
      );
  })(),
  exercise: async (port, contractCtl) => {
    await port.list(
      { access, since: "2026-11-01", maxResults: 5 },
      contractCtl
    );
    await port.read(
      { access, noteId: firefliesRecordedTranscript.id },
      contractCtl
    );
  },
});

describe("fireflies on the wire, from the recorded transcript", () => {
  it("reads Fireflies' summary and action items with their owners, the attendees by name, never the words said", async () => {
    const fake = new FakeFirefliesServer(key, [firefliesRecordedTranscript]);
    const read = await portOn(fake).read(
      { access, noteId: firefliesRecordedTranscript.id },
      ctl
    );
    expect(read.note).toEqual({
      id: firefliesRecordedTranscript.id,
      title: "Globex renewal",
      startedAt: "2026-11-13T15:00:00.000Z",
      attendees: ["Sam Lee"],
      url: firefliesRecordedTranscript.transcript_url,
    });
    expect(read.summary).toContain("Globex will renew");
    expect(read.summary).toContain("Reporting add-on is the blocker");
    expect(read.actionItems).toEqual([
      "Sam Lee: Send the renewal quote with the add-on",
      "Sam Lee: Book a roadmap call with Globex's ops lead",
      "Kim: Confirm the seat count",
    ]);
    const shown = JSON.stringify(read);
    expect(shown).not.toContain("TRANSCRIPT-SENTINEL");
    expect(shown).not.toContain("@globex.example");
    expect(fake.hits).toEqual(["POST /graphql transcript"]);
  });

  it("lists transcripts since a day", async () => {
    const fake = new FakeFirefliesServer(key, [firefliesRecordedTranscript]);
    const found = await portOn(fake).list(
      { access, since: "2026-11-01", maxResults: 5 },
      ctl
    );
    expect(found.map((note) => [note.id, note.title])).toEqual([
      [firefliesRecordedTranscript.id, "Globex renewal"],
    ]);
  });

  it("maps Fireflies' error codes: a refused key, a missing transcript, the rate limit", async () => {
    await expect(
      portOn(new FakeFirefliesServer("someone-else-entirely")).list(
        { access, since: "2026-11-01", maxResults: 5 },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unauthorized"
    );
    const fake = new FakeFirefliesServer(key, []);
    await expect(
      portOn(fake).read({ access, noteId: "01JNOSUCHTRANSCRIPT0000001" }, ctl)
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.not_found"
    );
    fake.limited = true;
    await expect(
      portOn(fake).list({ access, since: "2026-11-01", maxResults: 5 }, ctl)
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError &&
        error.code === "connector.status" &&
        error.retryable
    );
  });
});
