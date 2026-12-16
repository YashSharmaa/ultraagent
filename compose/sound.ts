/**
 * The ElevenLabs sound port on its own declared variables, ungated, for the final gate's live run
 * alone (`scripts/lib/scenarios/b5/live.ts`), as `elevenlabsVoiceFor` serves `voice:roundtrip`
 * (VOX2): the words it sends are ours and nobody's data, so no sign-off is claimed. Everything a
 * person asks for goes through the gated port in the stack instead (decisions MNS1 to MNS4).
 */
import { elevenlabsSoundDefinition } from "@adapters/sound/elevenlabs/definition";
import type { AdapterDeps } from "@core/ports/common";

export function elevenlabsSoundFor(input: {
  readonly readEnv: (name: string) => string | undefined;
  readonly fetch: typeof fetch;
  readonly now: () => number;
  /** Where a live run records what it made, so the clearing job deletes it too (DVC1). */
  readonly vendorItems?: AdapterDeps["vendorItems"];
}) {
  const env: Record<string, string> = {};
  for (const name of [
    ...elevenlabsSoundDefinition.requiredEnv,
    ...elevenlabsSoundDefinition.optionalEnv,
  ]) {
    const value = input.readEnv(name);
    if (value !== undefined) env[name] = value;
  }
  const availability = elevenlabsSoundDefinition.availability(env);
  if (!availability.available) {
    return { available: false as const, missingEnv: availability.missingEnv };
  }
  return {
    available: true as const,
    port: elevenlabsSoundDefinition.create({
      env,
      fetch: input.fetch,
      now: input.now,
      vendorItems: input.vendorItems,
      routeFor: () => ({ model: "unused" }),
    }),
  };
}
