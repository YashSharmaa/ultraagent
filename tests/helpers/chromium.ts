/**
 * Where a test finds a real Chromium, on any machine: `CHROMIUM_PATH` when set, then the Chrome
 * for Testing build these tests were written against, then whatever playwright-core's own registry
 * has installed (`npx playwright-core install chromium`). A suite with none skips loudly, and fails
 * under CI, because a browser test that skips without a word is no guard at all (decision RC7).
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const pinnedBuild = join(
  homedir(),
  "Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
);

function fromRegistry() {
  try {
    return chromium.executablePath();
  } catch {
    // The registry knows no build for this platform.
    return "";
  }
}

/** The first Chromium that exists, or undefined. */
export function findChromium(
  // oxlint-disable-next-line eslint/no-restricted-properties -- A test's own setting, and no part of what runs in production.
  env: Readonly<Record<string, string | undefined>> = process.env
): string | undefined {
  const candidates = [env.CHROMIUM_PATH ?? "", pinnedBuild, fromRegistry()];
  return candidates.find((path) => path !== "" && existsSync(path));
}

/**
 * The Chromium a suite runs on. With none, it says so on stderr, and under CI it throws, so the
 * suite fails rather than skipping.
 */
export function chromiumForSuite(
  suite: string,
  // oxlint-disable-next-line eslint/no-restricted-properties -- A test's own setting, and no part of what runs in production.
  env: Readonly<Record<string, string | undefined>> = process.env
): string | undefined {
  const found = findChromium(env);
  if (found !== undefined) return found;
  const message = `${suite}: no Chromium found (CHROMIUM_PATH, chromium-1243, or playwright-core's registry). Install one with \`pnpm exec playwright-core install chromium\` or set CHROMIUM_PATH.`;
  if (env.CI === "true" || env.CI === "1") throw new Error(message);
  process.stderr.write(`SKIPPED ${message}\n`);
  return undefined;
}
