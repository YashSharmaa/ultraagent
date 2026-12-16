/**
 * `pnpm test:journeys`: the lanes' scenarios that need nothing real, run in vitest workers against
 * the app composed in process (`harness.ts`). The repository's own resolution and setup, plus the
 * journeys' two module boundaries (`setup.ts`). A journey file is a lane's ported scenarios in the
 * lane's order, so its cases run one after another and files run side by side.
 */
import { mergeConfig } from "vitest/config";
import repository from "../../vitest.config.ts";

export default mergeConfig(repository, {
  test: {
    include: ["tests/journeys/**/*.journey.ts"],
    setupFiles: ["./tests/journeys/setup.ts"],
    globalSetup: ["./tests/journeys/global-setup.ts"],
    sequence: { concurrent: false },
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
