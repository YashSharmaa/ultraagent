/**
 * The adapter contract for Expedia Rapid, against our fake of its documented wire (round 2, BT).
 */
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { createFakeExpediaRapid } from "@tests/helpers/fake-expedia-rapid";
import { expediaRapidDefinition } from "./definition";

const fake = createFakeExpediaRapid({
  now: () => Date.now(),
  apiKey: "contract-key",
  sharedSecret: "contract-secret",
});

describeAdapterContract("expedia-rapid", {
  definition: expediaRapidDefinition,
  env: {
    EXPEDIA_RAPID_API_KEY: "contract-key",
    EXPEDIA_RAPID_SHARED_SECRET: "contract-secret",
  },
  expectedHost: "test.ean.com",
  respond: (request) =>
    fake.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body === "" ? undefined : request.body,
    }),
  exercise: async (port, ctl) => {
    await port.search(
      {
        near: "Harbour",
        point: { latitude: 40.7, longitude: -74 },
        checkIn: "2026-12-10",
        checkOut: "2026-12-12",
        guests: 2,
        rooms: 1,
      },
      ctl
    );
  },
});
