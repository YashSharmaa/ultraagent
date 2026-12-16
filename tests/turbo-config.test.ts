import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const applicationEnvironment = [
  "ANTHROPIC_API_KEY",
  "AUDIT_*",
  "AWS_ACCESS_KEY_ID",
  "AWS_REGION",
  "AWS_SECRET_ACCESS_KEY",
  "AZURE_OPENAI_*",
  "BETTER_AUTH_*",
  "BLOB_*",
  "BRAVE_SEARCH_API_KEY",
  "CONTROL_PLANE_OVERRIDES",
  "DATABASE_URL",
  "EGRESS_TRACE_PROXY",
  "EGRESS_HELPER_PROXY",
  "EVE_TELEMETRY_DISABLED",
  "*_CONNECTOR_UID",
  "JINA_API_KEY",
  "KERNEL_*",
  "LINQ_*",
  "LINK_*",
  "MESSAGING_SWEEP_SECRET",
  "OPENAI_API_KEY",
  "OPENROUTER_API_KEY",
  "TYPESAFE_API_KEY",
  "OPS_ACCESS_TOKEN",
  "STRIPE_PUBLISHABLE_KEY",
  "NODE_ENV",
  "SECRET_ENCRYPTION_KEY",
  "SESSION_WORDS_KEY",
  "SIMULATOR_WEBHOOK_SECRET",
  "SUBJECT_HASH_KEY",
  "TELEGRAM_*",
  "TELEMETRY_*",
  "VERCEL",
  "VERCEL_*",
  "WHATSAPP_*",
  "WORKFLOW_POSTGRES_*",
];
const runtimeEnvironment = applicationEnvironment;

describe("Turbo configuration", () => {
  it("scopes application environment variables to their owning tasks", async () => {
    const turbo = z
      .object({
        tasks: z.object({
          "build:app": z.object({ env: z.array(z.string()) }),
          "dev:app": z.object({ passThroughEnv: z.array(z.string()) }),
          "start:app": z.object({ passThroughEnv: z.array(z.string()) }),
        }),
      })
      .loose()
      .parse(
        JSON.parse(
          await readFile(new URL("../turbo.json", import.meta.url), "utf8")
        )
      );

    expect(turbo).not.toHaveProperty("globalEnv");
    expect(turbo.tasks["build:app"].env).toEqual(
      expect.arrayContaining([...applicationEnvironment, "EVE_NEXT_*"])
    );
    expect(turbo.tasks["build:app"].env).toHaveLength(
      applicationEnvironment.length + 1
    );
    expect(turbo.tasks).not.toHaveProperty("build:vercel");
    expect(turbo.tasks["dev:app"].passThroughEnv).toEqual(runtimeEnvironment);
    expect(turbo.tasks["start:app"].passThroughEnv).toEqual(runtimeEnvironment);
  });
});
