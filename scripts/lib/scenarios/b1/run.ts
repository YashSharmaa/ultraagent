/**
 * Runs B1's rich-delivery lane on its own (`made-gif.ts`), in one process with the real composition
 * at `internal`: the real Telegram adapter against a fake Bot API, and the real media adapter. It
 * spends nothing and sends nothing to anyone.
 *
 *   LOCAL_STATE_DIR=<own folder> pnpm exec tsx --import ./shared/environment/load-env.ts \
 *     scripts/lib/scenarios/b1/run.ts [--market au]
 */
import { join } from "node:path";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { readEverySignoff } from "@tests/helpers/compliance";
import { startFakeTelegram } from "@tests/helpers/fake-telegram";
import { startLiveBudget } from "../../live-budget";
import { processEnvironment } from "../../../../shared/environment/process.ts";
import { madeGifScenario } from "./made-gif";

function option(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

const market = option("market") ?? "au";
const liveBudget = startLiveBudget({
  label: "b1:rich-delivery",
  estimateUsd: 0,
});
const stateDir = processEnvironment().LOCAL_STATE_DIR;
if (!stateDir)
  throw new Error("Set LOCAL_STATE_DIR to a folder of this run's own.");

/** A made-up token the fake alone ever sees. */
const fakeToken = `123456:${"x".repeat(30)}`;

async function main() {
  const fake = await startFakeTelegram(fakeToken);
  try {
    const tree = setAtPath(
      controlPlaneTree(controlPlane),
      `markets.${market}.status`,
      "internal"
    );
    const validated = validateControlPlane(tree);
    if (!validated.ok) throw new Error(validated.issues.join("\n"));
    const stack = createComposition({
      file: validated.plane,
      registry: adapterRegistry,
      readEnv: (name) => {
        if (name === "TELEGRAM_BOT_TOKEN") return fakeToken;
        if (name === "TELEGRAM_WEBHOOK_SECRET_TOKEN") return "b1-lane-secret";
        return readEnvironmentVariable(name);
      },
      production: false,
      // The fake Bot API answers Telegram's host, and nothing else leaves this process.
      fetch: (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        return new URL(url).hostname === "api.telegram.org"
          ? fake.fetch(input, init)
          : Promise.reject(
              new Error(
                `This lane reaches nothing but the fake: ${new URL(url).hostname}`
              )
            );
      },
      readSignoffs: readEverySignoff,
    }).stackFor(market, { asDeployment: true });
    const checks = await madeGifScenario({
      stack,
      fake,
      conversation: { channel: "telegram", conversationId: "4242" },
      ctl: { market, signal: AbortSignal.timeout(120_000) },
      folder: join(stateDir ?? ".", "b1-lane"),
    });
    for (const check of checks) {
      console.log(
        `${check.ok ? "PASS" : "FAIL"}  ${check.what}  (${check.detail})`
      );
    }
    if (checks.some((check) => !check.ok)) process.exitCode = 1;
  } finally {
    await fake.close();
    console.log(liveBudget.summary());
  }
}

await main();
