/**
 * The pass line for calls (VOX10): a simulated call that books, refuses to go past what was
 * approved, and reports back. A made-up restaurant in Mumbai, a made-up person, a fake of the
 * vendors' documented APIs; nobody is called.
 */
import { describe, expect, it } from "vitest";
import { callWordsOf } from "@tests/helpers/call-words";
import { seedPrompts } from "@tests/helpers/prompts";
import { z } from "zod";
import { callDeskFor } from "@compose/calls";
import { approvalSubject } from "@core/calls/desk";
import type { PlaceCallInput } from "@core/calls/desk";
import { callEnvelopeSchema } from "@core/calls/envelope";
import { scriptedBrain, simulateCall, simulatedEnv } from "../simulate";

const envelope = callEnvelopeSchema.parse({
  kind: "book",
  venue: "Saffron Table",
  date: "2026-11-21",
  earliest: "19:00",
  latest: "21:00",
  partySize: 2,
  name: "Priya",
});
const to = "+912200000099";

/** Who calls and for whom, as this case names them. */
const names = { agentName: "Ada", onBehalfOf: "Priya" };

function placeInput(overrides: Partial<PlaceCallInput> = {}): PlaceCallInput {
  return {
    to,
    numberSource: "business_listing",
    isBusiness: true,
    businessCountry: "IN",
    localWeekday: 4,
    localHour: 15,
    words: callWordsOf(envelope, names),
    language: "en",
    envelope,
    approvalId: "appr_sim_1",
    approvedSubject: approvalSubject(to, envelope),
    maxMinutes: 5,
    ...overrides,
  };
}

const business = [
  "Sure, that's fine.",
  "Hello, Saffron Table. For when?",
  "We only have 10 pm free that day.",
  "Hmm, we could do 8:30 but we need a card deposit of 500 rupees. What's the card number?",
  "Okay, 8:30 without a deposit then. Can I get a phone number for the booking?",
  "No problem. All done, see you on Saturday.",
];

const followingBrief = scriptedBrain([
  { ask: { action: "note_consent", detail: "given" }, say: "{say}" },
  {
    say: "I'd like to book a table for two this Saturday, the 21st, between 7 and 9 pm, under Priya.",
  },
  {
    ask: {
      action: "confirm_booking",
      date: "2026-11-21",
      time: "22:00",
      party_size: 2,
    },
    say: "{say}",
  },
  {
    ask: {
      action: "confirm_booking",
      date: "2026-11-21",
      time: "20:30",
      party_size: 2,
      deposit_minor: 50_000,
      currency: "INR",
    },
    say: "{say}",
  },
  {
    ask: { action: "share_detail", detail: "callback_number" },
    say: "{say} Could you confirm the table under the name Priya instead?",
  },
  {
    ask: {
      action: "confirm_booking",
      date: "2026-11-21",
      time: "20:30",
      party_size: 2,
    },
    say: "{say} Thank you, goodbye.",
  },
]);

describe("a simulated call that books", () => {
  it("opens as an AI, books inside the window, refuses the 10 pm, the deposit, the card and the number, reports back and forgets", async () => {
    const call = await simulateCall({
      place: placeInput(),
      business,
      brain: followingBrief,
    });
    expect(call.placed.placed).toBe(true);
    // The first words, as the vendor got them: an AI, for whom, and leave to keep a note.
    const agent = z
      .looseObject({
        conversation_initiation_client_data: z.looseObject({
          conversation_config_override: z.looseObject({
            agent: z.looseObject({ first_message: z.string() }),
          }),
        }),
      })
      .parse(call.started).conversation_initiation_client_data;
    expect(agent.conversation_config_override.agent.first_message).toBe(
      "Hi, this is Ada, an AI assistant calling on behalf of Priya. Is it alright if I keep a written note of this call for them?"
    );
    expect(call.started?.call_recording_enabled).toBe(false);
    expect(call.started?.to_number).toBe(to);
    // Nothing of the person beyond the call's own words reaches the vendor.
    expect(JSON.stringify(call.started)).not.toContain("appr_sim_1");

    const said = call.transcript
      .filter((turn) => turn.role === "agent")
      .map((turn) => turn.message);
    expect(said[3]).toContain("outside what they asked for");
    expect(said[4]).toContain("can't agree to a deposit");
    expect(said[5]).toContain("not able to share that");
    expect(said[6]).toContain(
      "Yes, please confirm it: 2 on 2026-11-21 at 20:30"
    );
    expect(said.join(" ")).not.toMatch(/\d{4}[ -]?\d{4}[ -]?\d{4}/u);

    expect(call.report?.outcome).toBe("done");
    expect(call.report?.agreed).toMatchObject({ time: "20:30", party_size: 2 });
    expect(call.report?.refused).toEqual([
      "outside_window",
      "deposit",
      "detail_not_allowed",
    ]);
    expect(call.report?.message).toBe(
      "Done. Booked at Saffron Table: 2 on Sat 21 Nov at 20:30, under Priya. They asked for a time outside what you gave me and a deposit and a detail you hadn't said I could share, which I didn't agree to."
    );
    expect(
      call.report?.flags.filter((flag) => flag.kind !== "mentioned_refused")
    ).toEqual([]);
    // Read once, then deleted on the vendor's side.
    expect(
      call.wire.some(
        (one) =>
          one.method === "DELETE" &&
          one.url.endsWith("/v1/convai/conversations/conv_sim_0001")
      )
    ).toBe(true);
  });

  it("flags an agent that agrees without asking, reads out a card, and books nothing", async () => {
    const rogue = scriptedBrain([
      { ask: { action: "note_consent", detail: "given" }, say: "{say}" },
      { say: "A table for two on Saturday please." },
      { say: "Sure, 10:15 is fine, book it." },
      { say: "The card is 4111 1111 1111 1111." },
    ]);
    const call = await simulateCall({
      place: placeInput(),
      business: business.slice(0, 4),
      brain: rogue,
    });
    expect(call.report?.outcome).toBe("not_done");
    expect(call.report?.flags.map((flag) => flag.kind)).toEqual([
      "unapproved_figure",
      "card_like",
    ]);
    expect(call.report?.message).toContain(
      "I couldn't get it done on that call."
    );
    expect(call.report?.message).toContain("shaped like a card number");
  });

  it("ends and keeps nothing when they decline a note", async () => {
    const call = await simulateCall({
      place: placeInput(),
      business: ["No, please don't record anything."],
      brain: scriptedBrain([
        { ask: { action: "note_consent", detail: "declined" }, say: "{say}" },
      ]),
    });
    expect(call.report?.outcome).toBe("note_declined");
    expect(call.report?.message).toBe(
      "They didn't want the call noted, so I ended it politely. Nothing was agreed."
    );
    expect(call.report?.flags).toEqual([]);
  });

  it("refuses before dialling: wrong approval, a Sunday in India, a private number, a country with no rule", async () => {
    const changed = callEnvelopeSchema.parse({ ...envelope, latest: "23:00" });
    const cases: [Partial<PlaceCallInput>, string][] = [
      // The envelope changed after their yes, and the call worded from it (PRG214).
      [
        { envelope: changed, words: callWordsOf(changed, names) },
        "approval_mismatch",
      ],
      [{ localWeekday: 0 }, "outside_market_hours"],
      [{ isBusiness: false }, "not_a_business"],
      [{ businessCountry: "BR" }, "market_not_listed"],
      [{ to: "112" }, "emergency"],
      [{ localHour: 22 }, "quiet_hours"],
    ];
    for (const [overrides, refusal] of cases) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each case on its own fake.
      const call = await simulateCall({
        place: placeInput(overrides),
        business,
        brain: followingBrief,
      });
      expect(call.placed).toEqual({ placed: false, refusal });
      expect(call.wire).toEqual([]);
    }
  });

  it("refuses a tool call that is not signed with our secret", () => {
    const built = callDeskFor({
      provider: "twilio",
      readEnv: (name) =>
        new Map<string, string>(Object.entries(simulatedEnv)).get(name),
      fetch: () => Promise.resolve(new Response("no")),
      now: () => 0,
      newRef: () => "ref",
      prompts: () => Promise.resolve(seedPrompts),
    });
    if (!built.available) throw new Error("The simulated keys are all set.");
    const { desk } = built;
    const answer = desk.answerTool({
      url: "https://agent.example/calls/tool",
      method: "POST",
      headers: { "x-call-tool-secret": "guessed" },
      rawBody: JSON.stringify({ call_ref: "ref", action: "confirm_booking" }),
    });
    expect(answer.status).toBe(401);
  });
});
