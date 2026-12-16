/**
 * A development machine's two env files, layered for the tunnelled host (decisions AH7, AH17): run
 * by `server.sh env-layer` with tsx inside the release's own image, the two files copied to the
 * host by hand first (root's alone) mounted read-only, and nothing but NAME=value lines on standard output,
 * which go straight into `server.sh env-merge`. The container has no network and no log
 * (`--log-driver none`), so no value reaches a journal. Names, never values, go to standard error.
 *
 *   tsx env-layer.ts <shared file> <bot file> <.env.example> <layers.ts> <carry: 0|1>
 *
 * It copies a name only when the env schema declares it (`.env.example`, where every variable is
 * declared once) or it is the bot's wiring (`botWiringNames` in shared/environment/layers.ts), and
 * leaves what the host makes or sets for itself.
 */
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const digest = (text: string) => createHash("sha256").update(text).digest();

function fail(text: string): never {
  process.stderr.write(`${text}\n`);
  process.exit(1);
}

const [sharedPath, botPath, examplePath, layersPath, carry] =
  process.argv.slice(2);
if (
  sharedPath === undefined ||
  botPath === undefined ||
  examplePath === undefined ||
  layersPath === undefined
) {
  fail(
    "Usage: env-layer.ts <shared file> <bot file> <.env.example> <layers.ts> <0|1>"
  );
}

/** A file's names and values, as Node's own parser reads an env file. */
function read(path: string) {
  const values = new Map<string, string>();
  for (const [name, value] of Object.entries(
    parseEnv(readFileSync(path, "utf8"))
  )) {
    if (value !== undefined) values.set(name, value);
  }
  return values;
}

// The bot's wiring, and the retired names layers.ts drops wherever they stand.
const layers = readFileSync(layersPath, "utf8");
function namesIn(marker: string) {
  const start = layers.indexOf(marker);
  if (start < 0) return new Set<string>();
  const block = layers.slice(start, layers.indexOf("] as const;", start));
  return new Set(
    [...block.matchAll(/"([A-Z][A-Z0-9_]*)"/gu)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]]
    )
  );
}
const wiring = namesIn("export const botWiringNames = [");
const retired = namesIn("const retiredNames = [");
if (wiring.size < 5) {
  fail("Could not read botWiringNames from shared/environment/layers.ts.");
}

// Every name the env schema declares: `NAME=` or `# NAME=` at a line's start in .env.example.
const declared = new Set(
  [
    ...readFileSync(examplePath, "utf8").matchAll(/^#? ?([A-Z][A-Z0-9_]*)=/gmu),
  ].flatMap((match) => (match[1] === undefined ? [] : [match[1]]))
);
if (declared.size < 50) fail("Could not read the names .env.example declares.");

const merged = new Map<string, string>();
for (const [name, value] of read(sharedPath)) {
  if (!wiring.has(name)) merged.set(name, value);
}
for (const [name, value] of read(botPath)) {
  if (!wiring.has(name)) {
    fail(
      `The bot file holds ${name}, which is not its wiring: the app refuses that too.`
    );
  }
  merged.set(name, value);
}

// What the host makes or sets for itself, or what belongs to the development machine alone (AH7).
const never = new Set([
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
  "WORKFLOW_POSTGRES_URL",
  "WORKFLOW_LOCAL_BASE_URL",
  "BETTER_AUTH_URL",
  "NODE_ENV",
  "HOST",
  "PORT",
  "EVE_NEXT_PRODUCTION_ORIGIN",
  "WEB_APP_ORIGIN",
  "PUBLIC_HOST",
  "PUBLIC_FILES_HOST",
  "PUBLIC_FILES_ORIGIN",
  "CONTROL_PLANE_OVERRIDES",
  "INGRESS_EDGE",
  "BLOB_LOCAL_DIR",
  "AUDIT_ANCHOR_DIR",
  // compose.tunnel.yaml names the checkpoint copies' folder beside the volume it mounts (OPH28).
  "AUDIT_ANCHOR_SERVER_DIR",
  "CHROMIUM_PATH",
  "BROWSER_POD_URL",
  "BROWSER_POD_SECRET",
  "COMPUTE_POD_URL",
  "COMPUTE_POD_SECRET",
  "COMPUTE_ENGINE_HOST",
  "COMPUTE_TEMPLATE",
  "MEMORY_EMBED_URL",
  "MEMORY_RERANK_URL",
  "OCR_LOCAL_URL",
  "OCR_LOCAL_TABLE_URL",
  "EGRESS_TRACE_PROXY",
  "EGRESS_HELPER_PROXY",
  "OPERATOR_LINES_OFF",
  "POSTGRES_PASSWORD",
  "OPS_ACCESS_TOKEN",
  "OPS_DATABASE_URL",
  "OPS_PERSON_DATABASE_URL",
  "TELEGRAM_WEBHOOK_SECRET_TOKEN",
  "MESSAGING_SWEEP_SECRET",
  "TELEMETRY_CONSOLE",
  "INTERNAL_SUBJECTS_ACK",
  "CTL_ACTOR",
  "RUNNER_TOKEN",
  // The ledger at the model's door's own key: made on this host once (`server.sh release`), never
  // carried from the development machine, so it is no key that ever stood on a laptop (H7).
  "SESSION_WORDS_KEY",
]);
const neverPrefixes = [
  "BLOB_S3_",
  "LOCAL_",
  "LIVE_TUNNEL",
  "E2E_",
  "DOCKER_",
  "COMPOSE_",
  "SIMULATOR_",
  "CLOUDFLARE_",
  "DIGITALOCEAN_",
  "AWS_",
  "GH_",
  "GITHUB_",
  "AU_HOST_",
];
const leftByRule = (name: string) =>
  never.has(name) || neverPrefixes.some((prefix) => name.startsWith(prefix));

const out = new Map<string, string>();
const left: string[] = [];
const undeclared: string[] = [];
for (const [name, value] of merged) {
  if (retired.has(name) || leftByRule(name)) {
    left.push(name);
  } else if (!declared.has(name) && !wiring.has(name)) {
    undeclared.push(name);
  } else if (value !== "") {
    out.set(name, value);
  }
}

// The keys that open what the database already holds (AH9, AH10).
for (const name of ["BETTER_AUTH_SECRET", "SECRET_ENCRYPTION_KEY"]) {
  if (!out.has(name)) {
    fail(
      `The bot file sets no ${name} of its own, so the bot runs on the local default: stop, and set one there first (AH9).`
    );
  }
}
if (!out.has("INTERNAL_SUBJECTS")) {
  fail(
    "The bot file sets no INTERNAL_SUBJECTS: production would serve nobody at internal."
  );
}
const ledger = ["SUBJECT_HASH_KEY", "AUDIT_MASTER_KEY", "AUDIT_SIGNING_KEY"];
const missing = ledger.filter((name) => !out.has(name));
let ledgerNote =
  "the development machine's own ledger keys and subject key, carried as they are";
if (missing.length === ledger.length) {
  if (carry !== "1") {
    fail(
      `The bot file sets none of ${ledger.join(", ")}: its ledger and its subject hashes run on the development defaults. Decide whether the host keeps them (AH10): run again with --carry-development-ledger to carry them, or stop.`
    );
  }
  // The development keyring of db/services/audit/keys.ts and the development subject key of
  // shared/identity/subject-hash.ts, which the bot has used for every row it holds.
  out.set(
    "AUDIT_MASTER_KEY",
    digest("development-only-audit-master-key").toString("base64")
  );
  out.set(
    "AUDIT_SIGNING_KEY",
    digest("development-only-audit-signing-key").toString("base64")
  );
  out.set("SUBJECT_HASH_KEY", "development-only-subject-key");
  ledgerNote =
    "the DEVELOPMENT ledger keyring and subject key, carried so every row still opens (AH10)";
} else if (missing.length > 0) {
  fail(
    `The bot file sets some of the ledger's keys and not ${missing.join(", ")}: stop, and set all three or none (AH10).`
  );
}
// The public half always comes from the signing seed, so the host never pairs a carried seed with
// the fresh public half scripts/deployment-keys.mjs made.
const prefix = Buffer.from("302e020100300506032b657004220420", "hex");
const seed = Buffer.from(out.get("AUDIT_SIGNING_KEY") ?? "", "base64");
if (seed.length !== 32) {
  fail("AUDIT_SIGNING_KEY is not base64 for a 32-byte seed.");
}
out.set(
  "AUDIT_VERIFY_KEY",
  createPublicKey(
    createPrivateKey({
      key: Buffer.concat([prefix, seed]),
      format: "der",
      type: "pkcs8",
    })
  )
    .export({ format: "der", type: "spki" })
    .toString("base64")
);

// One line each, as compose and scripts/deploy.sh read them: a value they would read otherwise
// stops this, by name.
const lines: string[] = [];
for (const [name, value] of out) {
  if (!/^[A-Z][A-Z0-9_]*$/u.test(name)) {
    fail(`Not a name the host reads: ${name}`);
  }
  if (
    /[\n\r]/u.test(value) ||
    /^["'`]/u.test(value) ||
    value.includes(" #") ||
    value.trim() !== value
  ) {
    fail(
      `${name}'s value would not read back the same from an env file (a line break, a leading quote, " #" or spaces at an end).`
    );
  }
  lines.push(`${name}=${value}\n`);
}
process.stdout.write(lines.join(""));
const sorted = (names: Iterable<string>) =>
  [...names].toSorted((a, b) => a.localeCompare(b)).join(" ") || "none";
process.stderr.write(
  `copying ${String(out.size)} names: ${sorted(out.keys())}\n`
);
process.stderr.write(`left, the host sets its own or none: ${sorted(left)}\n`);
process.stderr.write(
  `left, the env schema does not declare them: ${sorted(undeclared)}\n`
);
process.stderr.write(`ledger: ${ledgerNote}\n`);
