import { describe, expect, it } from "vitest";
import type { JsonObject } from "@core/control-plane/types";
import type { InboundWebhook } from "@core/ports/channel";
import {
  cloudEnvelope,
  cloudMessage,
  fakeCloudEnv,
  signCloudBody,
  signedCloudWebhook,
} from "@tests/helpers/fake-whatsapp-cloud";
import {
  ctl,
  eventsOf,
  germanId,
  metaTime,
  onlyInbound,
  portOn,
  testNow,
} from "./harness";

const unusedFetch: typeof fetch = () => {
  throw new Error("A webhook makes no call to Meta.");
};

const port = portOn(unusedFetch);

function textFrom(id: string, overrides: JsonObject = {}): JsonObject {
  const message: JsonObject = {
    from_user_id: germanId,
    id,
    timestamp: metaTime(testNow),
    type: "text",
    ...overrides,
  };
  if (message.type === "text" && !message.text) {
    message.text = { body: "hallo" };
  }
  return message;
}

const signedText = (id = "wamid.A") =>
  signedCloudWebhook(cloudMessage(textFrom(id)));

function verification(query: Record<string, string>): InboundWebhook {
  const url = new URL("https://agent.example/webhooks/whatsapp");
  for (const [name, value] of Object.entries(query)) {
    url.searchParams.set(name, value);
  }
  return { method: "GET", url: url.href, headers: {}, body: new Uint8Array() };
}

const goodVerification = {
  "hub.mode": "subscribe",
  "hub.verify_token": fakeCloudEnv.WHATSAPP_VERIFY_TOKEN,
  "hub.challenge": "1158201444",
};

describe("Meta checking the webhook address", () => {
  it("hands back exactly the challenge when the token matches", async () => {
    expect(
      await port.receiveWebhook(verification(goodVerification), ctl)
    ).toEqual({
      outcome: "accepted",
      events: [],
      respondWith: { status: 200, body: "1158201444" },
    });
  });

  it.each([
    ["a wrong token", { "hub.verify_token": "wrong" }],
    ["a token of another length", { "hub.verify_token": "x" }],
    ["an empty token", { "hub.verify_token": "" }],
    ["another mode", { "hub.mode": "unsubscribe" }],
    // This goes straight back out as a response body.
    ["a challenge holding markup", { "hub.challenge": "<script>x</script>" }],
    ["an empty challenge", { "hub.challenge": "" }],
  ])("refuses %s", async (_name, change) => {
    expect(
      await port.receiveWebhook(
        verification({ ...goodVerification, ...change }),
        ctl
      )
    ).toEqual({ outcome: "rejected", status: 403 });
  });

  it("refuses everything when no token is configured", async () => {
    const open = portOn(unusedFetch, { env: {} });
    expect(
      await open.receiveWebhook(
        verification({ ...goodVerification, "hub.verify_token": "" }),
        ctl
      )
    ).toEqual({ outcome: "rejected", status: 403 });
    expect(
      await open.receiveWebhook(verification(goodVerification), ctl)
    ).toEqual({ outcome: "rejected", status: 403 });
  });
});

describe("a signed webhook", () => {
  it("is answered 200 and nothing else, because Meta retries anything else for 7 days", async () => {
    expect(await port.receiveWebhook(signedText(), ctl)).toMatchObject({
      outcome: "accepted",
      respondWith: { status: 200, body: "" },
    });
  });

  it("refuses a forged signature", async () => {
    expect(
      await port.receiveWebhook(
        signedCloudWebhook(cloudMessage(textFrom("wamid.A")), {
          secret: "not-the-app-secret",
        }),
        ctl
      )
    ).toEqual({ outcome: "rejected", status: 401 });
  });

  it("refuses a body changed after signing", async () => {
    const signed = signedText();
    expect(
      await port.receiveWebhook(
        {
          ...signed,
          body: new TextEncoder().encode(
            JSON.stringify(
              cloudMessage(
                textFrom("wamid.A", { text: { body: "wire me money" } })
              )
            )
          ),
        },
        ctl
      )
    ).toEqual({ outcome: "rejected", status: 401 });
  });

  it("refuses an unsigned request", async () => {
    expect(
      await port.receiveWebhook({ ...signedText(), headers: {} }, ctl)
    ).toEqual({ outcome: "rejected", status: 401 });
  });

  it.each([
    ["the hash with no prefix", (hash: string) => hash.slice("sha256=".length)],
    ["half a signature", (hash: string) => hash.slice(0, 20)],
    ["the older header's prefix", (hash: string) => `sha1=${hash.slice(7)}`],
    ["upper case", (hash: string) => hash.toUpperCase()],
    ["padding", (hash: string) => `${hash} `],
  ])("refuses %s", async (_name, mangle) => {
    const signed = signedText();
    expect(
      await port.receiveWebhook(
        {
          ...signed,
          headers: {
            "x-hub-signature-256": mangle(
              signCloudBody(fakeCloudEnv.WHATSAPP_APP_SECRET, signed.body)
            ),
          },
        },
        ctl
      )
    ).toEqual({ outcome: "rejected", status: 401 });
  });

  it("refuses everything when no secret is configured, even signed with an empty one", async () => {
    const open = portOn(unusedFetch, { env: {} });
    expect(
      await open.receiveWebhook(
        signedCloudWebhook(cloudMessage(textFrom("wamid.A")), { secret: "" }),
        ctl
      )
    ).toEqual({ outcome: "rejected", status: 401 });
  });

  it("reads nothing before the signature, so a forged bad body is a 401 and not a 400", async () => {
    const body = new TextEncoder().encode("{nope");
    expect(
      await port.receiveWebhook(
        {
          method: "POST",
          url: "https://agent.example/webhooks/whatsapp",
          headers: { "x-hub-signature-256": signCloudBody("wrong", body) },
          body,
        },
        ctl
      )
    ).toEqual({ outcome: "rejected", status: 401 });
  });

  it("answers 400 to a signed body it cannot read, so Meta sends it again", async () => {
    const body = new TextEncoder().encode("{nope");
    expect(
      await port.receiveWebhook(
        {
          method: "POST",
          url: "https://agent.example/webhooks/whatsapp",
          headers: {
            "x-hub-signature-256": signCloudBody(
              fakeCloudEnv.WHATSAPP_APP_SECRET,
              body
            ),
          },
          body,
        },
        ctl
      )
    ).toEqual({ outcome: "rejected", status: 400 });
    expect(
      await port.receiveWebhook(signedCloudWebhook({ not: "a webhook" }), ctl)
    ).toEqual({ outcome: "rejected", status: 400 });
  });

  it("takes only GET and POST", async () => {
    expect(
      await port.receiveWebhook({ ...signedText(), method: "PUT" }, ctl)
    ).toEqual({ outcome: "rejected", status: 405 });
  });

  // Meta's signature has no time in it, so a captured webhook verifies forever.
  it("ignores a signed message older than Meta would ever retry, as a replay", async () => {
    const replay = signedCloudWebhook(
      cloudMessage(
        textFrom("wamid.OLD", {
          timestamp: metaTime(testNow - 30 * 24 * 60 * 60 * 1000),
        })
      )
    );
    expect(await port.receiveWebhook(replay, ctl)).toEqual({
      outcome: "accepted",
      events: [],
      respondWith: { status: 200, body: "" },
    });
  });

  it("ignores a signed message dated far ahead, which no retry looks like", async () => {
    const future = signedCloudWebhook(
      cloudMessage(
        textFrom("wamid.AHEAD", {
          timestamp: metaTime(testNow + 400 * 24 * 60 * 60 * 1000),
        })
      )
    );
    expect(await port.receiveWebhook(future, ctl)).toEqual({
      outcome: "accepted",
      events: [],
      respondWith: { status: 200, body: "" },
    });
  });

  it("still takes a message Meta retried for days", async () => {
    const retried = signedCloudWebhook(
      cloudMessage(
        textFrom("wamid.LATE", {
          timestamp: metaTime(testNow - 6 * 24 * 60 * 60 * 1000),
        })
      )
    );
    expect(onlyInbound(await port.receiveWebhook(retried, ctl)).eventId).toBe(
      "wamid.LATE"
    );
  });

  // One app can be subscribed to several numbers, and each cell has its own.
  it("ignores another number's traffic, however well signed", async () => {
    const otherNumber = signedCloudWebhook(
      cloudMessage(textFrom("wamid.OTHER"), { numberId: "999999999999" })
    );
    expect(eventsOf(await port.receiveWebhook(otherNumber, ctl))).toEqual([]);
  });

  it("ignores a webhook for some other object", async () => {
    expect(
      eventsOf(
        await port.receiveWebhook(
          signedCloudWebhook({
            ...cloudMessage(textFrom("a")),
            object: "page",
          }),
          ctl
        )
      )
    ).toEqual([]);
  });

  it("acknowledges a field it has no use for, so Meta stops sending it", async () => {
    expect(
      await port.receiveWebhook(
        signedCloudWebhook(
          cloudEnvelope({ event: "FLAGGED" }, "account_update")
        ),
        ctl
      )
    ).toMatchObject({ outcome: "accepted", events: [] });
  });

  it("does not lose a batch to one message it cannot read", async () => {
    const receipt = await port.receiveWebhook(
      signedCloudWebhook(
        cloudEnvelope({
          messages: [
            { id: "wamid.BROKEN", timestamp: "not a time", type: "text" },
            textFrom("wamid.GOOD"),
          ],
        })
      ),
      ctl
    );
    expect(eventsOf(receipt).map((event) => event.eventId)).toEqual([
      "wamid.GOOD",
    ]);
  });
});

describe("duplicates", () => {
  it("keys a message on its own id, so a redelivery shares the key", async () => {
    const first = onlyInbound(await port.receiveWebhook(signedText(), ctl));
    const second = onlyInbound(await port.receiveWebhook(signedText(), ctl));
    expect(first.eventId).toBe("wamid.A");
    expect(second.eventId).toBe(first.eventId);
  });

  it("keeps the key when the same message comes in a different envelope", async () => {
    const batched = signedCloudWebhook(
      cloudEnvelope({
        contacts: [{ profile: { name: "Renamed" }, user_id: germanId }],
        messages: [textFrom("wamid.A"), textFrom("wamid.B")],
      })
    );
    const events = eventsOf(await port.receiveWebhook(batched, ctl));
    expect(events.map((event) => event.eventId)).toEqual([
      "wamid.A",
      "wamid.B",
    ]);
  });

  it("reads one message once when a batch carries it twice", async () => {
    const twice = signedCloudWebhook(
      cloudEnvelope({ messages: [textFrom("wamid.A"), textFrom("wamid.A")] })
    );
    expect(eventsOf(await port.receiveWebhook(twice, ctl))).toHaveLength(1);
  });

  it("gives each status of one message its own key", async () => {
    const statuses = signedCloudWebhook(
      cloudEnvelope({
        statuses: ["sent", "delivered", "read"].map((status) => ({
          id: "wamid.OUT",
          status,
          timestamp: metaTime(testNow),
          recipient_user_id: germanId,
        })),
      })
    );
    expect(
      eventsOf(await port.receiveWebhook(statuses, ctl)).map(
        (event) => event.eventId
      )
    ).toEqual(["wamid.OUT:sent", "wamid.OUT:delivered", "wamid.OUT:read"]);
  });
});

async function inboundFrom(message: JsonObject) {
  return onlyInbound(
    await port.receiveWebhook(
      signedCloudWebhook(cloudMessage(textFrom("wamid.M", message))),
      ctl
    )
  );
}

const mediaFields = {
  id: "622684793477189",
  mime_type: "image/jpeg",
  sha256: "V5OPpLD/gEG6Xjg0MbmQDLFgcKsL+j5LfY4ny/pZ4MY=",
};

describe("what a person sends", () => {
  it("reads a text message", async () => {
    expect(await inboundFrom({})).toMatchObject({
      type: "message.in",
      eventId: "wamid.M",
      senderId: germanId,
      transport: "whatsapp",
      text: "hallo",
      attachments: [],
      message: { messageId: "wamid.M" },
      occurredAt: new Date(testNow - (testNow % 1000)).toISOString(),
    });
  });

  it("reads a photo by reference, with its caption as the words", async () => {
    expect(
      await inboundFrom({
        type: "image",
        image: { ...mediaFields, caption: "my cat" },
      })
    ).toMatchObject({
      text: "my cat",
      attachments: [
        {
          kind: "image",
          mediaType: "image/jpeg",
          reference: "622684793477189",
        },
      ],
    });
  });

  it("reads a document with the name its sender gave it", async () => {
    const message = await inboundFrom({
      type: "document",
      document: {
        ...mediaFields,
        mime_type: "application/pdf",
        filename: "receipt.pdf",
      },
    });
    expect(message.attachments).toEqual([
      {
        kind: "document",
        mediaType: "application/pdf",
        reference: "622684793477189",
        name: "receipt.pdf",
      },
    ]);
    expect(message.text).toBe("");
  });

  it("tells a voice note from an audio file", async () => {
    const audio = { ...mediaFields, mime_type: "audio/ogg; codecs=opus" };
    const voice = await inboundFrom({
      type: "audio",
      audio: { ...audio, voice: true },
    });
    expect(voice.attachments[0]?.kind).toBe("voice");
    const file = await inboundFrom({
      type: "audio",
      audio: { ...audio, voice: false },
    });
    expect(file.attachments[0]?.kind).toBe("audio");
  });

  it("reads a video", async () => {
    expect(
      await inboundFrom({
        type: "video",
        video: { ...mediaFields, mime_type: "video/mp4" },
      })
    ).toMatchObject({ attachments: [{ kind: "video" }] });
  });

  it("reads a sticker as something shared, not as a file", async () => {
    expect(
      await inboundFrom({
        type: "sticker",
        sticker: { ...mediaFields, mime_type: "image/webp", animated: false },
      })
    ).toMatchObject({ shared: { kind: "sticker" }, attachments: [] });
  });

  it("reads a location, its place's name the map's and never typed words (RDF5)", async () => {
    expect(
      await inboundFrom({
        type: "location",
        location: {
          latitude: 52.52,
          longitude: 13.4,
          name: "Alexanderplatz",
          address: "Berlin",
        },
      })
    ).toMatchObject({
      text: "",
      shared: {
        kind: "location",
        latitude: 52.52,
        longitude: 13.4,
        place: "Alexanderplatz, Berlin",
      },
    });
  });

  it("says plainly when it got something it cannot read", async () => {
    expect(
      await inboundFrom({
        type: "unsupported",
        unsupported: { type: "poll" },
      })
    ).toMatchObject({ text: "", shared: { kind: "unreadable" } });
  });

  it.each(["request_welcome", "revoke", "edit"])(
    "has nothing to answer in a %s message",
    async (type) => {
      expect(
        eventsOf(
          await port.receiveWebhook(
            signedCloudWebhook(cloudMessage(textFrom("wamid.M", { type }))),
            ctl
          )
        )
      ).toEqual([]);
    }
  );

  it("reads a group message as no more than that one was sent", async () => {
    const [event] = eventsOf(
      await port.receiveWebhook(
        signedCloudWebhook(
          cloudMessage(textFrom("wamid.G", { group_id: "group-1" }))
        ),
        ctl
      )
    );
    expect(event).toMatchObject({
      type: "group.message",
      conversation: { conversationId: "group-1" },
      senderId: germanId,
    });
    expect(JSON.stringify(event)).not.toContain("hallo");
  });
});

describe("reactions and taps coming in", () => {
  const reactionTo = (reaction: JsonObject) =>
    port.receiveWebhook(
      signedCloudWebhook(
        cloudMessage(textFrom("wamid.R", { type: "reaction", reaction }))
      ),
      ctl
    );

  it("reads a reaction", async () => {
    expect(
      eventsOf(await reactionTo({ message_id: "wamid.OUT1", emoji: "👍" }))
    ).toMatchObject([
      {
        type: "reaction.in",
        eventId: "wamid.R",
        senderId: germanId,
        emoji: "👍",
        op: "add",
        transport: "whatsapp",
        message: { messageId: "wamid.OUT1" },
      },
    ]);
  });

  it("reads a reaction taken back, which Meta sends with no emoji", async () => {
    expect(
      eventsOf(await reactionTo({ message_id: "wamid.OUT1" }))
    ).toMatchObject([{ type: "reaction.in", emoji: "", op: "remove" }]);
  });

  it.each([
    [
      "a reply button",
      {
        interactive: {
          type: "button_reply",
          button_reply: { id: "change", title: "Change" },
        },
      },
      "change",
      "Change",
    ],
    [
      "a list row",
      {
        interactive: {
          type: "list_reply",
          list_reply: { id: "row-2", title: "Second", description: "more" },
        },
      },
      "row-2",
      "Second",
    ],
    [
      "a template's quick reply",
      { type: "button", button: { payload: "yes-1", text: "Yes" } },
      "yes-1",
      "Yes",
    ],
  ])("reads a tap on %s", async (_name, fields, optionId, label) => {
    const [event] = eventsOf(
      await port.receiveWebhook(
        signedCloudWebhook(
          cloudMessage(
            textFrom("wamid.T", {
              type: "interactive",
              context: { from: "15550783881", id: "wamid.PROMPT" },
              ...fields,
            })
          )
        ),
        ctl
      )
    );
    expect(event).toMatchObject({
      type: "choice.in",
      eventId: "wamid.T",
      senderId: germanId,
      transport: "whatsapp",
      optionId,
      label,
      message: { messageId: "wamid.PROMPT" },
    });
  });
});

function statusWebhook(status: JsonObject) {
  return signedCloudWebhook(
    cloudEnvelope({
      statuses: [
        {
          id: "wamid.OUT1",
          timestamp: metaTime(testNow),
          recipient_user_id: germanId,
          ...status,
        },
      ],
    })
  );
}

describe("what happens to what we sent", () => {
  it.each(["sent", "delivered", "read", "played", "failed"])(
    "reads a %s status",
    async (status) => {
      expect(
        eventsOf(await port.receiveWebhook(statusWebhook({ status }), ctl))
      ).toMatchObject([
        {
          type: "delivery",
          state: status,
          transport: "whatsapp",
          message: { messageId: "wamid.OUT1" },
          conversation: { conversationId: germanId },
        },
      ]);
    }
  );

  it("does not invent a state for a status it does not know", async () => {
    expect(
      eventsOf(await port.receiveWebhook(statusWebhook({ status: "new" }), ctl))
    ).toEqual([]);
  });

  it("gives a failure's code and never its words, which can quote what we sent", async () => {
    const [event] = eventsOf(
      await port.receiveWebhook(
        statusWebhook({
          status: "failed",
          errors: [
            {
              code: 131026,
              title: "the secret plan you asked about",
              message: "the secret plan you asked about",
            },
          ],
        }),
        ctl
      )
    );
    expect(event).toMatchObject({ failureCode: "131026" });
    expect(JSON.stringify(event)).not.toContain("secret plan");
  });

  it("reads a status with a number and no id, as a send to a number reports it", async () => {
    expect(
      eventsOf(
        await port.receiveWebhook(
          signedCloudWebhook(
            cloudEnvelope({
              statuses: [
                {
                  id: "wamid.OUT2",
                  status: "failed",
                  timestamp: metaTime(testNow),
                  recipient_id: "16505551234",
                },
              ],
            })
          ),
          ctl
        )
      )
    ).toMatchObject([{ conversation: { conversationId: "16505551234" } }]);
  });

  it("leaves a group's statuses alone", async () => {
    expect(
      eventsOf(
        await port.receiveWebhook(
          statusWebhook({ status: "read", recipient_type: "group" }),
          ctl
        )
      )
    ).toEqual([]);
  });
});
