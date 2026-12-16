import { z } from "zod";
import { betterAuthSecretSchema, env } from "@shared/environment";
import { secretEncryptionKeySchema } from "@shared/environment/secret-key";

const installationSecretsSchema = z.object({
  betterAuthSecret: betterAuthSecretSchema,
  secretEncryptionKey: secretEncryptionKeySchema,
  /** The key before it, while a rotation is under way (A2D2), for what was keyed under it. */
  previousSecretEncryptionKey: secretEncryptionKeySchema.optional(),
});

/**
 * The two secrets a deployment is given, and nothing makes them up for it: one that went missing
 * and was quietly replaced would leave every vault item it had sealed unreadable. They default
 * only for local development, in `shared/environment`, and production has to set them.
 */
export function getInstallationSecrets() {
  const betterAuthSecret = env.BETTER_AUTH_SECRET;
  const secretEncryptionKey = env.SECRET_ENCRYPTION_KEY;
  if (!betterAuthSecret || !secretEncryptionKey) {
    return Promise.reject(
      new Error(
        "Installation secrets are unavailable. Set both BETTER_AUTH_SECRET and SECRET_ENCRYPTION_KEY."
      )
    );
  }
  const previous = env.SECRET_ENCRYPTION_KEY_PREVIOUS;
  return Promise.resolve(
    installationSecretsSchema.parse({
      betterAuthSecret,
      secretEncryptionKey,
      previousSecretEncryptionKey:
        previous === undefined || previous === "" ? undefined : previous,
    })
  );
}
