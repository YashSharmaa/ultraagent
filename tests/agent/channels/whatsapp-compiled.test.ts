/** The channel as the framework's own `defineChannel` compiles it, with nothing mocked of it. */
import type * as CompiledChannel from "../../../node_modules/eve/dist/src/channel/compiled-channel.js";
import { expect, it, vi } from "vitest";

const { isCompiledChannel } = await vi.importActual<typeof CompiledChannel>(
  new URL("./channel/compiled-channel.js", import.meta.resolve("eve")).pathname
);

vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({ productionComposition: {} }));

const { default: whatsapp } = await import("@agent/channels/whatsapp");

it("stays a compiled channel after its webhook route is wrapped", () => {
  expect(isCompiledChannel(whatsapp)).toBe(true);
});

it("declares one route for each method at the address the contract fixes", () => {
  expect(
    whatsapp.routes
      .filter((route) => route.transport !== "websocket")
      .map((route) => `${route.method} ${route.path}`)
      .toSorted()
  ).toEqual(["GET /webhooks/whatsapp", "POST /webhooks/whatsapp"]);
});
