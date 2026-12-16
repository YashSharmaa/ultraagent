import { z } from "zod";

/** Kept apart from `env.ts`, so a check of a key does not validate the whole environment. */
export const secretEncryptionKeySchema = z
  .string()
  .refine(
    (value) => Buffer.from(value, "base64").length === 32,
    "SECRET_ENCRYPTION_KEY must be a base64-encoded 32-byte key."
  );

/**
 * The key local development seals with when it is given none (`env.ts`), and what the fields kept
 * at rest (`db/sealing/cipher.ts`) fall back to outside production, so the two never differ. A
 * production process never uses it: it has to be given a key of its own.
 */
export const localSecretEncryptionKey =
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
