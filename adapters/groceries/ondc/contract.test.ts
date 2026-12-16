import { generateKeyPairSync } from "node:crypto";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { ondcDefinition } from "./definition";

const { privateKey } = generateKeyPairSync("ed25519");
const seed = Buffer.from(
  privateKey.export({ format: "jwk" }).d ?? "",
  "base64url"
).toString("base64");

describeAdapterContract("ondc", {
  definition: ondcDefinition({ windowsMs: { search: 10, answer: 10 } }),
  env: {
    ONDC_SUBSCRIBER_ID: "buyer.example.invalid",
    ONDC_UNIQUE_KEY_ID: "uk1",
    ONDC_SIGNING_PRIVATE_KEY: seed,
    ONDC_BAP_URI: "https://buyer.example.invalid/ondc",
  },
  hosts: ["staging.gateway.proteantech.in"],
  respond: () => Response.json({ message: { ack: { status: "ACK" } } }),
  exercise: (port, ctl) =>
    port.search(
      {
        items: ["milk"],
        to: {
          address: "1 Sample Road, Bengaluru 560001",
          point: { latitude: 12.97, longitude: 77.59 },
        },
        maxResults: 3,
      },
      ctl
    ),
});
