/**
 * Runs B6's made-video lane on its own (`made-video.ts`), in one process with the real composition
 * at `internal`: the real Telegram adapter against a fake Bot API, the real media adapter, and the
 * code machine's image under gVisor with no network. It spends nothing and sends nothing to anyone.
 *
 *   LOCAL_STATE_DIR=<own folder> pnpm exec tsx --import ./shared/environment/load-env.ts \
 *     scripts/lib/scenarios/b6/run.ts [--market au] [--image localhost/sandbox-image:media-b6]
 *
 * The HyperFrames proof run is `proof/run-proof.sh` (decision MMV4).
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
import { madeVideoScenario } from "./made-video";

function option(name: string) {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

const market = option("market") ?? "au";
const liveBudget = startLiveBudget({ label: "b6:made-video", estimateUsd: 0 });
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
        if (name === "TELEGRAM_WEBHOOK_SECRET_TOKEN") return "b6-lane-secret";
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
    const image =
      option("image") ??
      processEnvironment().SANDBOX_TAG ??
      "localhost/sandbox-image:media-b6";
    const checks = await madeVideoScenario({
      image,
      stack,
      fake,
      conversation: { channel: "telegram", conversationId: "4242" },
      ctl: { market, signal: AbortSignal.timeout(20 * 60_000) },
      folder: join(stateDir ?? ".", "b6-lane"),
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
