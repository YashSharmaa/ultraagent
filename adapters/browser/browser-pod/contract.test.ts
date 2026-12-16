/**
 * The pod adapter's contract, with its service in front of a port that answers what local-chromium
 * answers. Every request goes to the service's internal path with the secret in its header, and no
 * correlation hash, trace or other identity field crosses the wire.
 */
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { rpcRequestSchema, secretHeader } from "./wire";
import { browserPodDefinition } from "./definition";

const secret = "s".repeat(40);

describeAdapterContract("browser-pod", {
  definition: browserPodDefinition,
  env: { BROWSER_POD_URL: "http://browser:3200", BROWSER_POD_SECRET: secret },
  market: "us",
  expectedHost: "browser:3200",
  respond: (request) => {
    const parsed = rpcRequestSchema.safeParse(JSON.parse(request.body || "{}"));
    const authorised = request.headers[secretHeader] === secret;
    if (!authorised || !parsed.success) {
      return new Response(null, { status: 404 });
    }
    const value =
      parsed.data.method === "capabilities"
        ? {
            liveView: "stream",
            nativeAutofill: true,
            scriptsRunBesideBrowser: false,
          }
        : parsed.data.method === "create"
          ? {
              id: "b1",
              createdAt: "2026-11-07T00:00:00.000Z",
              active: true,
              writable: false,
            }
          : null;
    return Response.json({ ok: true, value });
  },
  exercise: async (port, ctl) => {
    await port.capabilities(ctl);
    await port.create(
      {
        workspaceId: "w",
        persistProfile: false,
        startUrl: "https://shop.example/",
      },
      ctl
    );
    await port.get("b1", ctl);
    await port.control("b1", "person", ctl);
    await port.hold("b1", Date.parse("2026-11-07T01:00:00Z"), ctl);
    await port.control("b1", "agent", ctl);
    await port.destroy("b1", ctl);
  },
});
