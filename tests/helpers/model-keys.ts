/**
 * The variables a model adapter makes a call with, taken out of a test's process before any test runs
 * (`tests/setup-env.ts`). They are deleted, never stubbed away: `vi.unstubAllEnvs()`, which 25 test
 * files call after their own stubs, puts back whatever a variable held before its first stub, so a
 * stubbed-away key came back from the shell for every later test in such a file (decision B3Y1).
 * `model-keys.test.ts` holds this list to every model adapter's `requiredEnv`.
 */
export const modelVendorEnv = [
  "OPENAI_API_KEY",
  "TYPESAFE_API_KEY",
  "OPENROUTER_API_KEY",
  "ANTHROPIC_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_ENDPOINT",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_REGION",
] as const;

/** Deletes every model vendor's variable from `env`, so nothing a test restores can bring one back. */
export function withoutModelKeys(env: Record<string, string | undefined>) {
  for (const name of modelVendorEnv) {
    // oxlint-disable-next-line typescript/no-dynamic-delete -- Deleted, so no restore brings it back.
    delete env[name];
  }
}
