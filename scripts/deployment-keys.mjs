/**
 * Every key a deployment makes for itself, as lines for its .env, generated once. It reads nothing
 * and needs only Node, so `scripts/deploy.sh` runs it in a stock container before anything is built.
 * Losing AUDIT_MASTER_KEY means no ledger detail can ever be read again, and losing
 * SECRET_ENCRYPTION_KEY the same for the vault, so keep a copy of that file offline.
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";

const hex = () => randomBytes(32).toString("hex");
const base64 = () => randomBytes(32).toString("base64");
const ledger = generateKeyPairSync("ed25519");

const keys = {
  POSTGRES_PASSWORD: hex(),
  BETTER_AUTH_SECRET: hex(),
  SECRET_ENCRYPTION_KEY: base64(),
  SUBJECT_HASH_KEY: hex(),
  // The ledger at the model's door's own key, never another key's (the cold check on batch 7b, H7).
  SESSION_WORDS_KEY: hex(),
  MESSAGING_SWEEP_SECRET: hex(),
  OPS_ACCESS_TOKEN: hex(),
  // What the agent copies show the browser service, which owns every Chromium (decision BW15).
  BROWSER_POD_SECRET: hex(),
  TELEGRAM_WEBHOOK_SECRET_TOKEN: hex(),
  AUDIT_MASTER_KEY: base64(),
  AUDIT_SIGNING_KEY: ledger.privateKey
    .export({ type: "pkcs8", format: "der" })
    .subarray(-32)
    .toString("base64"),
  AUDIT_VERIFY_KEY: ledger.publicKey
    .export({ type: "spki", format: "der" })
    .toString("base64"),
};

for (const [name, value] of Object.entries(keys)) {
  process.stdout.write(`${name}=${value}\n`);
}
