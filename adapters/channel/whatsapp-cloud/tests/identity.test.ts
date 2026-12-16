/**
 * A phone number is not the key here. Someone with a username has none in a webhook, and
 * anyone's business-scoped id changes when their number does.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { JsonObject } from "@core/control-plane/types";
import {
  cloudEnvelope,
  cloudMessage,
  signedCloudWebhook,
  startFakeWhatsappCloud,
} from "@tests/helpers/fake-whatsapp-cloud";
import type { FakeCloudApi } from "@tests/helpers/fake-whatsapp-cloud";
import {
  ctl,
  eventsOf,
  metaTime,
  onlyInbound,
  portOn,
  testNow,
} from "./harness";

let fake: FakeCloudApi;

beforeAll(async () => {
  fake = await startFakeWhatsappCloud();
});

afterAll(async () => {
  await fake.close();
});

beforeEach(() => {
  fake.sent.length = 0;
  fake.marks.length = 0;
  fake.calls.length = 0;
});

function inboundFrom(identity: JsonObject) {
  return portOn(fake.fetch).receiveWebhook(
    signedCloudWebhook(
      cloudMessage({
        id: "wamid.U1",
        timestamp: metaTime(testNow),
        type: "text",
        text: { body: "hi" },
        ...identity,
      })
    ),
    ctl
  );
}

const contactMessage = (contact: JsonObject) => ({
  from_user_id: "DE.1",
  id: "wamid.C",
  timestamp: metaTime(testNow),
  type: "contacts",
  contacts: [
    {
      name: { formatted_name: "Someone" },
      phones: [{ phone: "+1 (650) 555-1234", wa_id: "16505551234" }],
      ...contact,
    },
  ],
});

const systemMessage = (system: JsonObject, extra: JsonObject = {}) =>
  signedCloudWebhook(
    cloudEnvelope({
      messages: [
        {
          id: "wamid.SYS",
          timestamp: metaTime(testNow),
          type: "system",
          system,
          ...extra,
        },
      ],
    })
  );

describe("someone with a username and no number in the webhook", () => {
  const usernameUser = { from_user_id: "DE.13491208655302741918" };

  it("is known by their business-scoped id, with no phone claimed", async () => {
    expect(onlyInbound(await inboundFrom(usernameUser))).toMatchObject({
      senderId: "DE.13491208655302741918",
      conversation: { conversationId: "DE.13491208655302741918" },
      verifiedPhone: undefined,
    });
  });

  it("gets a market signal from the id's prefix, which is not a phone", async () => {
    const message = onlyInbound(await inboundFrom(usernameUser));
    expect(message.countrySignal).toBe("DE");
    expect(message.marketLane).toBe("general_purpose");
  });

  it.each([
    ["US.13491208655302741918", "US"],
    ["GB.777", "GB"],
    ["IN.123", "IN"],
  ])("puts %s outside the lane, with its own signal", async (id, country) => {
    expect(onlyInbound(await inboundFrom({ from_user_id: id }))).toMatchObject({
      countrySignal: country,
      marketLane: "support_only",
    });
  });

  it("reads a parent id's prefix as well", async () => {
    expect(
      onlyInbound(await inboundFrom({ from_user_id: "TR.ENT.11815799212886" }))
    ).toMatchObject({
      countrySignal: "TR",
      marketLane: "general_purpose",
      senderId: "TR.ENT.11815799212886",
    });
  });

  // Nothing about a malformed key can be believed, least of all where it says it is from.
  it("trusts no country in a key that is not in Meta's format, and fails closed", async () => {
    for (const id of [
      "de.123",
      "DE123",
      "DEU.123",
      "DE.",
      "DE.12 3",
      "<b>.1",
    ]) {
      // eslint-disable-next-line no-await-in-loop -- Each is its own small check.
      const message = onlyInbound(await inboundFrom({ from_user_id: id }));
      expect(message.countrySignal).toBeUndefined();
      expect(message.marketLane).toBe("support_only");
    }
  });

  it("is answered through `recipient`, because there is no number to put in `to`", async () => {
    const port = portOn(fake.fetch);
    const message = onlyInbound(
      await port.receiveWebhook(
        signedCloudWebhook(
          cloudMessage({
            ...usernameUser,
            id: "wamid.U1",
            timestamp: metaTime(testNow),
            type: "text",
            text: { body: "hi" },
          })
        ),
        ctl
      )
    );
    const outcomes = await port.say(
      message.conversation,
      [{ text: "hello" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(outcomes).toMatchObject([{ mode: "native" }]);
    expect(fake.sent).toEqual([
      expect.objectContaining({
        recipient: "DE.13491208655302741918",
        recipient_type: "individual",
      }),
    ]);
    expect(fake.sent[0]).not.toHaveProperty("to");
  });

  it("keeps no number anywhere in what travels with the thread", async () => {
    const message = onlyInbound(
      await inboundFrom({
        from: "4915112345678",
        from_user_id: "DE.13491208655302741918",
      })
    );
    expect(message.conversation.deliveryHint).not.toContain("15112345678");
    expect(message.conversation.conversationId).not.toContain("15112345678");
  });
});

describe("someone whose number Meta does share", () => {
  const both = {
    from: "4915112345678",
    from_user_id: "DE.13491208655302741918",
  };

  it("still has the id as the key, so a number is never what a thread hangs on", async () => {
    expect(onlyInbound(await inboundFrom(both))).toMatchObject({
      senderId: "DE.13491208655302741918",
      conversation: { conversationId: "DE.13491208655302741918" },
      verifiedPhone: "+4915112345678",
      countrySignal: "DE",
    });
  });

  it("is sent to by id, not by number, since Meta lets a number win over an id", async () => {
    const port = portOn(fake.fetch);
    const message = onlyInbound(await inboundFrom(both));
    await port.say(
      message.conversation,
      [{ text: "hello" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(fake.sent[0]).toMatchObject({
      recipient: "DE.13491208655302741918",
    });
    expect(fake.sent[0]).not.toHaveProperty("to");
  });

  it("falls back to the number only where Meta sent no id at all", async () => {
    const port = portOn(fake.fetch);
    const message = onlyInbound(await inboundFrom({ from: "4915112345678" }));
    expect(message).toMatchObject({
      senderId: "4915112345678",
      verifiedPhone: "+4915112345678",
      marketLane: "general_purpose",
      countrySignal: undefined,
    });
    await port.say(
      message.conversation,
      [{ text: "hello" }],
      { idempotencyKey: "k" },
      ctl
    );
    expect(fake.sent[0]).toMatchObject({ to: "+4915112345678" });
    expect(fake.sent[0]).not.toHaveProperty("recipient");
  });

  it.each(["+4915112345678", "049151", "12345", "not a number"])(
    "does not take %j as proof of a number",
    async (from) => {
      const message = onlyInbound(
        await inboundFrom({ from, from_user_id: "DE.1" })
      );
      expect(message.verifiedPhone).toBeUndefined();
    }
  );

  // Meta's own page says a user's id and number may not match, so only `from` is a number.
  it("does not take a contact's wa_id for their number", async () => {
    const message = onlyInbound(
      await portOn(fake.fetch).receiveWebhook(
        signedCloudWebhook(
          cloudEnvelope({
            contacts: [{ wa_id: "4915112345678", user_id: "DE.1" }],
            messages: [
              {
                from_user_id: "DE.1",
                id: "wamid.W",
                timestamp: metaTime(testNow),
                type: "text",
                text: { body: "hi" },
              },
            ],
          })
        ),
        ctl
      )
    );
    expect(message.verifiedPhone).toBeUndefined();
  });

  // Both have to be on Meta's list. A German id on a British number is not in the lane.
  it("fails closed when the number and the id disagree about the lane", async () => {
    expect(
      onlyInbound(
        await inboundFrom({ from: "447911123456", from_user_id: "DE.1" })
      ).marketLane
    ).toBe("support_only");
    expect(
      onlyInbound(
        await inboundFrom({ from: "4915112345678", from_user_id: "GB.1" })
      ).marketLane
    ).toBe("support_only");
  });
});

describe("a shared contact", () => {
  const shared = (contact: JsonObject) =>
    portOn(fake.fetch).receiveWebhook(
      signedCloudWebhook(cloudMessage(contactMessage(contact))),
      ctl
    );

  it("counts as proof of a number only when they tapped our button", async () => {
    const message = onlyInbound(await shared({ origin: "contact_request" }));
    expect(message).toMatchObject({
      verifiedPhone: "+16505551234",
      shared: { kind: "contact", isSender: true },
    });
    // The number they proved is on no list, so the id's country alone cannot help them.
    expect(message.marketLane).toBe("support_only");
  });

  // Anyone can share anyone's card. Taking that as proof would let them pick a market.
  it.each([
    ["marked as their own doing", { origin: "other" }],
    ["with no mark at all", {}],
  ])(
    "is not proof of anything when they shared a card, %s",
    async (_name, origin) => {
      const message = onlyInbound(await shared(origin));
      expect(message.verifiedPhone).toBeUndefined();
      expect(message.shared).toMatchObject({
        kind: "contact",
        isSender: false,
        phone: "+1 (650) 555-1234",
      });
      expect(message.marketLane).toBe("general_purpose");
    }
  );
});

describe("a new id for the same person", () => {
  it("reads a change of number, with the new number and the old id", async () => {
    const receipt = await portOn(fake.fetch).receiveWebhook(
      systemMessage(
        {
          body: "User A changed from 16505551234 to 12195555358",
          wa_id: "12195555358",
          type: "user_changed_number",
          user_id: "US.13491208655302741918",
          parent_user_id: "US.ENT.506847293015824",
          previous_user_id: "US.10230984751029384756",
          previous_parent_user_id: "US.ENT.918273645500112",
        },
        { from: "16505551234" }
      ),
      ctl
    );
    expect(eventsOf(receipt)).toEqual([
      expect.objectContaining({
        type: "identity.changed",
        eventId: "wamid.SYS",
        senderId: "US.13491208655302741918",
        previousSenderId: "US.10230984751029384756",
        verifiedPhone: "+12195555358",
        countrySignal: "US",
      }),
    ]);
  });

  it("reads a change of id with no number to share", async () => {
    const receipt = await portOn(fake.fetch).receiveWebhook(
      systemMessage({
        body: "User changed from DE.1 to DE.2",
        type: "user_changed_user_id",
        user_id: "DE.2",
        previous_user_id: "DE.1",
      }),
      ctl
    );
    expect(eventsOf(receipt)).toEqual([
      expect.objectContaining({
        type: "identity.changed",
        senderId: "DE.2",
        previousSenderId: "DE.1",
        verifiedPhone: undefined,
        countrySignal: "DE",
      }),
    ]);
  });

  it("says so honestly when Meta could not name the old id", async () => {
    const receipt = await portOn(fake.fetch).receiveWebhook(
      systemMessage({ type: "user_changed_user_id", user_id: "DE.2" }),
      ctl
    );
    expect(eventsOf(receipt)).toMatchObject([
      { senderId: "DE.2", previousSenderId: undefined },
    ]);
  });

  it("links to the number when a thread was keyed on one", async () => {
    const receipt = await portOn(fake.fetch).receiveWebhook(
      systemMessage(
        {
          type: "user_changed_number",
          wa_id: "12195555358",
          user_id: "US.2",
        },
        { from: "16505551234" }
      ),
      ctl
    );
    expect(eventsOf(receipt)).toMatchObject([
      { senderId: "US.2", previousSenderId: "16505551234" },
    ]);
  });

  // Meta's page now says this is not a field one can subscribe to. An adapter built on
  // an older reading subscribes to it, so it is read in case one ever arrives.
  it("reads the older user_id_update form too", async () => {
    const receipt = await portOn(fake.fetch).receiveWebhook(
      signedCloudWebhook(
        cloudEnvelope(
          {
            user_id_update: [
              {
                user_id: { previous: "DE.1", current: "DE.2" },
                wa_id: "4915112345678",
                timestamp: metaTime(testNow),
              },
            ],
          },
          "user_id_update"
        )
      ),
      ctl
    );
    expect(eventsOf(receipt)).toEqual([
      expect.objectContaining({
        type: "identity.changed",
        senderId: "DE.2",
        previousSenderId: "DE.1",
        verifiedPhone: "+4915112345678",
        eventId: "user_id_update:DE.1:DE.2",
      }),
    ]);
  });

  it("ignores another number's user_id_update", async () => {
    const receipt = await portOn(fake.fetch).receiveWebhook(
      signedCloudWebhook(
        cloudEnvelope(
          { user_id_update: [{ user_id: { current: "DE.2" } }] },
          "user_id_update",
          "999999"
        )
      ),
      ctl
    );
    expect(eventsOf(receipt)).toEqual([]);
  });

  it("reads nothing when no new id can be found", async () => {
    const receipt = await portOn(fake.fetch).receiveWebhook(
      systemMessage({ type: "user_changed_number" }),
      ctl
    );
    expect(eventsOf(receipt)).toEqual([]);
  });
});
