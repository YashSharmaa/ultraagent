import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { resolveMarketForPhone } from "@core/control-plane/market-resolution";

/**
 * Proves Eve's bundler resolves the layer aliases from an authored agent file, and
 * that the composition root, the real registry and the real config all evaluate
 * inside it. If an alias breaks, this fixture fails to build in `pnpm test:runtime`.
 */
export function assertLayersResolve() {
  const market = resolveMarketForPhone(controlPlane, "+14165550123");
  if (market.outcome !== "market" || market.market !== "ca") {
    throw new Error("The control plane did not resolve inside the Eve bundle.");
  }
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    readEnv: () => undefined,
    production: true,
  });
  if (composition.stackFor("ca").market !== "ca") {
    throw new Error(
      "The composition root did not build inside the Eve bundle."
    );
  }
}
