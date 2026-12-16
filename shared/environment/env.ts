import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";
import { databaseUrlSchema } from "@shared/environment/database-url";
import {
  localSecretEncryptionKey,
  secretEncryptionKeySchema,
} from "@shared/environment/secret-key";

export const betterAuthSecretSchema = z
  .string()
  .refine(
    (value) => value.trim().length >= 32,
    "BETTER_AUTH_SECRET must contain at least 32 characters."
  );

const localDevelopment = process.env.NODE_ENV === "development";
const explicitBetterAuthSecret = hasValue(process.env.BETTER_AUTH_SECRET);
const explicitSecretEncryptionKey = hasValue(process.env.SECRET_ENCRYPTION_KEY);

if (
  localDevelopment &&
  explicitBetterAuthSecret !== explicitSecretEncryptionKey
) {
  throw new Error(
    "Set both BETTER_AUTH_SECRET and SECRET_ENCRYPTION_KEY, or leave both unset for local defaults."
  );
}

const useLocalInstallationDefaults =
  localDevelopment && !explicitBetterAuthSecret && !explicitSecretEncryptionKey;

const requiredValue = z
  .string()
  .refine((value) => value.trim().length > 0, "Required");

const betterAuthUrlSchema = requiredValue.refine(
  (value) => URL.canParse(value),
  "BETTER_AUTH_URL must be an absolute URL"
);

function optionalValueWithLocalDefault<T extends z.ZodType<string, string>>(
  schema: T,
  localDefault: z.util.NoUndefined<z.output<T>>
) {
  return localDevelopment ? schema.default(localDefault) : schema.optional();
}

function installationSecretWithLocalDefault<
  T extends z.ZodType<string, string>,
>(schema: T, localDefault: z.util.NoUndefined<z.output<T>>) {
  return useLocalInstallationDefaults
    ? schema.default(localDefault)
    : schema.optional();
}

export const env = createEnv({
  server: {
    // Required
    DATABASE_URL: databaseUrlSchema,

    // Optional with local defaults. A deployment has to set these, or nothing that needs them
    // can run, and `pnpm ctl doctor --production` names them.
    BETTER_AUTH_SECRET: installationSecretWithLocalDefault(
      betterAuthSecretSchema,
      "local-auth-development-secret-not-for-production"
    ),
    BETTER_AUTH_URL: optionalValueWithLocalDefault(
      betterAuthUrlSchema,
      "http://localhost:3000"
    ),
    SECRET_ENCRYPTION_KEY: installationSecretWithLocalDefault(
      secretEncryptionKeySchema,
      localSecretEncryptionKey
    ),

    // Optional
    // The key before SECRET_ENCRYPTION_KEY, while a rotation is under way. `pnpm ctl vault
    // reseal` seals vault items, pay details, connections and the fields kept sealed at rest
    // (`db/sealing/`) under the new one, and names any store it does not cover; this one is
    // destroyed once nothing it names still needs it.
    SECRET_ENCRYPTION_KEY_PREVIOUS: secretEncryptionKeySchema.optional(),
    BLOB_READ_WRITE_TOKEN: requiredValue.optional(),
    BLOB_STORE_ID: requiredValue.optional(),
    // A missing key makes browser work unavailable. It never stops the app.
    KERNEL_API_KEY: requiredValue.optional(),
    LINK_CLIENT_ID: requiredValue.optional(),
    LINK_CLIENT_SECRET: requiredValue.optional(),
    STRIPE_PUBLISHABLE_KEY: requiredValue.optional(),
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("production"),
  },
  experimental__runtimeEnv: {},
  emptyStringAsUndefined: true,
});

function hasValue(value: string | undefined) {
  return value !== undefined && value.trim().length > 0;
}
