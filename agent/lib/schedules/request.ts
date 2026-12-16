import { readFile } from "node:fs/promises";
import { z } from "zod";
import { env } from "@shared/environment";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { agentOrigin } from "@shared/environment/origin";

const eveDevServerSchema = z.object({
  appRoot: z.string(),
  origin: z.url(),
});

interface ScheduledRunRequestBodies {
  "/internal/tasks/tick": Record<string, never>;
  "/internal/scheduled-run/report": { runId: string };
  "/internal/scheduled-run/respond": {
    answer: string;
    leaseToken: string;
    runId: string;
  };
}

export async function postScheduledRunRoute<
  Route extends keyof ScheduledRunRequestBodies,
>(route: Route, body: ScheduledRunRequestBodies[Route]) {
  const headers = new Headers({ "content-type": "application/json" });
  // There is no platform identity to show, so this proves it is itself with its own secret.
  const secret = readEnvironmentVariable("MESSAGING_SWEEP_SECRET");
  if (secret) headers.set("authorization", `Bearer ${secret}`);
  const origin = await scheduledRunOrigin();
  return fetch(new URL(route, origin), {
    body: JSON.stringify(body),
    headers,
    method: "POST",
    redirect: "error",
  });
}

async function scheduledRunOrigin() {
  if (env.NODE_ENV === "development") {
    try {
      const registry = eveDevServerSchema.parse(
        JSON.parse(await readFile(".eve/next-dev-server.json", "utf8"))
      );
      if (registry.appRoot === process.cwd()) {
        return new URL(registry.origin).origin;
      }
    } catch {
      // Standalone development does not create the Next.js server registry.
    }
  }
  return agentOrigin();
}

export async function postScheduledReport(runId: string) {
  const response = await postScheduledRunRoute(
    "/internal/scheduled-run/report",
    { runId }
  );
  if (response.status !== 202) {
    throw new Error(
      `Scheduled report callback failed (${String(response.status)}).`
    );
  }
}
