/**
 * The host an app's own client record names, as a run of its errand is told it (registry batch 3,
 * PRG113): a read of what the record holds, trimmed, and only where it is a host name, with a port
 * if it has one. Anything else reads as nothing, so the trusted slot it fills can hold no sentence
 * (its own module since the registry release, decision PRG210). Pure.
 */
const hostPattern = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::\d{1,5})?$/iu;

export function appHostOf(app: string) {
  const host = app.trim();
  return hostPattern.test(host) ? host : undefined;
}
