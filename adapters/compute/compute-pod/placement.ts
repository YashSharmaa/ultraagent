/**
 * Which runner holds which machine (HX35; review SR23): N runners behind the one port, each
 * machine on the runner that ranks highest for its name by rendezvous hashing. The same name always
 * lands on the same runner, so its project's ciphertext cache is warm there, and adding or losing a
 * runner moves only the machines that ranked it first. The client and every runner's service rank
 * with this one function, so a runner can refuse a claim that is not its own (two runners never
 * both make one name).
 */
import { createHash } from "node:crypto";

export interface RunnerAddress {
  /** Eight hex characters from the runner's address: in every machine id it hands out. */
  readonly tag: string;
  readonly url: string;
}

/** A runner's tag: stable for as long as its address is. */
export function runnerTagOf(url: string) {
  return createHash("sha256")
    .update(url.replace(/\/+$/u, "").toLowerCase())
    .digest("hex")
    .slice(0, 8);
}

/** The runners named in a comma-separated list of addresses, each with its tag. */
export function runnersFrom(list: string): readonly RunnerAddress[] {
  const seen = new Set<string>();
  return list
    .split(",")
    .map((url) => url.trim().replace(/\/+$/u, ""))
    .filter((url) => {
      if (url === "" || seen.has(url)) return false;
      seen.add(url);
      return true;
    })
    .map((url) => ({ tag: runnerTagOf(url), url }));
}

function score(tag: string, name: string) {
  return createHash("sha256").update(`${tag}\n${name}`).digest("hex");
}

/** Tags in the order a machine name prefers them, best first. */
export function placementOrder<T extends { readonly tag: string }>(
  name: string,
  runners: readonly T[]
): readonly T[] {
  return runners
    .map((runner) => ({ runner, at: score(runner.tag, name) }))
    .toSorted((left, right) =>
      left.at < right.at ? 1 : left.at > right.at ? -1 : 0
    )
    .map((entry) => entry.runner);
}

/**
 * Whether a runner may make this machine: it ranks first for the name, or second, which is where a
 * claim goes while the first does not answer. With no fleet named, every name is its own.
 */
export function placedOn(
  name: string,
  self: string,
  fleet: readonly string[]
): boolean {
  if (fleet.length === 0) return true;
  const order = placementOrder(
    name,
    [...new Set([...fleet, self])].map((tag) => ({ tag }))
  );
  return order.slice(0, 2).some((runner) => runner.tag === self);
}
