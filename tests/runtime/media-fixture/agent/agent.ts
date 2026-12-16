import { defineAgent, defineDynamic } from "eve";
import { productionComposition } from "@compose/production";
import { frameworkSelection } from "@agent/lib/runtime-model";
import { resolveTurnRouting } from "@agent/lib/turn-routing";

/**
 * The media pipeline in a real framework session: the real model route through the real
 * gate, on the Postgres world, with the real sandbox provider. `scripts/e2e-media.ts`
 * builds and starts this, and only the channel in it is a stand-in.
 */
export default defineAgent({
  // As the agent's own: a native addon, parsers found by their paths, fonts and a browser list.
  build: {
    externalDependencies: [
      "sharp",
      "heic-convert",
      "unpdf",
      "pdfkit",
      "playwright-core",
    ],
  },
  defaultTools: false,
  experimental: { workflow: { world: "@workflow/world-postgres" } },
  model: defineDynamic(async (ctx) => {
    const routing = await resolveTurnRouting(ctx.session.auth);
    const binding = await productionComposition
      .stackFor(routing.market, { asDeployment: routing.asDeployment })
      .llm.runtimeModel(
        { route: routing.route, channel: routing.channel },
        {
          market: routing.market,
          signal: new AbortController().signal,
          correlationHash: routing.correlationHash,
        }
      );
    return frameworkSelection(binding);
  }),
});
