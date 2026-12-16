import { z } from "zod";
import { sessionWordsKeyProblem } from "@shared/identity/subject-hash";

/**
 * What a production deployment needs that no config can state, in one place, for the boot check
 * and for `pnpm ctl doctor --production`. A missing one is not a degraded mode: without these a
 * server cannot hash a subject, key the ledger at the model's door, open a vault item, find its
 * own address or recover a crashed replica. The names and what each is for are in `.env.example`
 * and `docs/deployment.md`.
 */
type ReadEnv = (name: string) => string | undefined;

function atLeastBytes(bytes: number) {
  return (value: string) =>
    Buffer.from(value, "base64").length === bytes
      ? undefined
      : `has to be base64 of ${String(bytes)} random bytes`;
}

const longEnough = (value: string) =>
  value.trim().length >= 32 ? undefined : "has to be at least 32 characters";

const positiveWhole = z.coerce.number().int().positive();

const loopback: ReadonlySet<string> = new Set(["127.0.0.1", "localhost"]);

const needs: readonly {
  readonly name: string;
  readonly check?: (value: string, readEnv: ReadEnv) => string | undefined;
}[] = [
  { name: "DATABASE_URL" },
  {
    name: "BETTER_AUTH_URL",
    check(value) {
      if (!URL.canParse(value)) return "has to be a full address";
      const { protocol, hostname } = new URL(value);
      // A machine testing itself is the one place a link is not crossing anything.
      return protocol === "https:" || loopback.has(hostname)
        ? undefined
        : "has to be https, because every link this deployment sends starts with it";
    },
  },
  { name: "BETTER_AUTH_SECRET", check: longEnough },
  { name: "SECRET_ENCRYPTION_KEY", check: atLeastBytes(32) },
  { name: "SUBJECT_HASH_KEY" },
  // The ledger at the model's door's own key (the convergence cold check on batch 7b, H7): 32
  // random bytes or more, no constant of this repository and no other key the deployment holds.
  { name: "SESSION_WORDS_KEY", check: sessionWordsKeyProblem },
  { name: "MESSAGING_SWEEP_SECRET" },
  {
    name: "WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS",
    check: (value) =>
      positiveWhole.safeParse(value).success
        ? undefined
        : "has to be a whole number of seconds, and 30 is what section 7 of the contract asks",
  },
  {
    name: "EVE_TELEMETRY_DISABLED",
    check: (value) =>
      value === "1" || value === "true" ? undefined : "has to be 1",
  },
];

export function deploymentEnvIssues(readEnv: ReadEnv) {
  const issues = needs.flatMap(({ name, check }) => {
    const value = readEnv(name);
    if (value === undefined) {
      return [`${name} must be set in production. See .env.example.`];
    }
    const problem = check?.(value, readEnv);
    return problem ? [`${name} ${problem}.`] : [];
  });
  // Not a place this runs. See "Vercel" in docs/deployment.md for what stands in the way.
  return readEnv("VERCEL")
    ? [
        ...issues,
        "This build does not run on Vercel, and nothing here has been run there since the control plane went in. See docs/deployment.md.",
      ]
    : issues;
}
