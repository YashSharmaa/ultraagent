/**
 * Where a code job's machine may reach (decisions HX15 and HX23). Nowhere, by default and as a fact
 * of its network namespace: no route out and no resolver, never merely a missing proxy variable.
 *
 * Two presets are designed, at `internal`, for the founders only, and neither is wired yet (the
 * runner and the gate take deny-all alone, and nothing creates the `oi-egress0` bridge); each would hold only while the project holds
 * nothing of theirs: `packages` (the cell's own read-only mirrors) and `git` (public GitHub over
 * 443 through the egress proxy, which resolves a name once and dials the address it screened). The
 * rule is fetch, then seal: what a job needs from outside comes in first, the way out closes, and
 * only then may their files enter. Any host after that needs the person's yes naming it. Beta and
 * live have no way out at all and install nothing at run time (S-RES-2).
 *
 * Whatever a grant says, the never-list holds: loopback, private and shared ranges, link-local
 * (the cloud's metadata address among them), multicast and reserved ranges, the cell's own network,
 * our own hosts, and any port but 443. Pure: the runner and its proxy enforce what this decides.
 */
import type { MachineEgress } from "../ports/compute";

const egressPresets = ["packages", "git"] as const;
export type EgressPreset = (typeof egressPresets)[number];

/** Before their files enter the machine, or after the way out has closed for good. */
export type EgressPhase = "fetch" | "sealed";

/**
 * Ranges no machine reaches, whatever a grant says, dropped in its own network namespace and again
 * at the egress proxy (S-NET-3). The cell's own network is added by the runner from its config.
 */
export const neverReachable = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "255.255.255.255/32",
  "::/128",
  "::1/128",
  "::ffff:0:0/96",
  "64:ff9b::/96",
  "100::/64",
  "2001:db8::/32",
  "fc00::/7",
  "fe80::/10",
  "ff00::/8",
] as const;

/** The one port a granted host is reached on. SMTP and every other port stay closed. */
export const egressPort = 443;

/** The public hosts the `git` preset opens: GitHub's own, for a public repository. */
const gitHosts = [
  "github.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
] as const;

export type EgressRefusal =
  | "not_internal"
  | "not_founder"
  | "holds_their_files"
  | "sealed"
  | "host_not_allowed";

const hostPattern =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/u;

/**
 * Whether a host may ever be granted: a public DNS name, never an address written out, never one
 * of ours, and never a name that only resolves inside (`.internal`, `.local` and the like). Where
 * it resolves is checked again at connect time by the proxy, which dials only a screened address.
 */
export function grantableHost(host: string, ours: readonly string[]) {
  const name = host.toLowerCase().replace(/\.$/u, "");
  if (!hostPattern.test(name)) return false;
  if (
    /\.(?:internal|local|localhost|lan|home|corp|intranet|arpa|onion)$/u.test(
      name
    )
  ) {
    return false;
  }
  return !ours.some((own) => {
    const mine = own.toLowerCase().replace(/\.$/u, "");
    return name === mine || name.endsWith(`.${mine}`);
  });
}

/** The hosts a preset opens: GitHub's for `git`, and only the cell's own mirrors for `packages`. */
export function presetHosts(preset: EgressPreset, mirrors: readonly string[]) {
  return preset === "git" ? [...gitHosts] : [...mirrors];
}

/**
 * The machine's way out for one job, and why anything asked for was left closed. Presets only in
 * the fetch phase, at `internal`, for a founder, while the project holds nothing of theirs. Hosts
 * only those a founder named and said yes to, each a grantable public name, on 443.
 */
export function decideMachineEgress(input: {
  readonly status: string;
  readonly founder: boolean;
  readonly phase: EgressPhase;
  /** Their files, a connector's data, or anything read for them is in the project. */
  readonly holdsTheirFiles: boolean;
  readonly presets: readonly EgressPreset[];
  /** Hosts the person said yes to, naming each one. */
  readonly approvedHosts: readonly string[];
  /** Our own hosts, which no machine is ever pointed at. */
  readonly ours: readonly string[];
}) {
  const refused = new Set<EgressRefusal>();
  const presets: EgressPreset[] = [];
  if (input.presets.length > 0) {
    if (input.status !== "internal") refused.add("not_internal");
    else if (!input.founder) refused.add("not_founder");
    else if (input.phase === "sealed") refused.add("sealed");
    else if (input.holdsTheirFiles) refused.add("holds_their_files");
    else presets.push(...new Set(input.presets));
  }
  const hosts: string[] = [];
  for (const host of new Set(
    input.approvedHosts.map((name) => name.toLowerCase())
  )) {
    if (input.status !== "internal") {
      // Beta and live have no way out at all (S-RES-2), with or without a yes.
      refused.add("not_internal");
    } else if (!input.founder) {
      // Nor does a closed-beta tester at `internal`: a way out of our runner is the founders'
      // alone while no miner kill is built (CBT2).
      refused.add("not_founder");
    } else if (grantableHost(host, input.ours)) {
      hosts.push(host);
    } else {
      refused.add("host_not_allowed");
    }
  }
  const egress: MachineEgress =
    presets.length === 0 && hosts.length === 0
      ? "deny-all"
      : { presets, hosts: hosts.slice(0, 20) };
  return { egress, refused: [...refused] };
}

/**
 * Whether their files may go into a machine with this way out: only once it is sealed, so a preset
 * that fetched from the web is closed before anything of theirs is there to leave by it.
 */
export function mayBringTheirFiles(egress: MachineEgress) {
  return egress === "deny-all" || egress.presets.length === 0;
}

/**
 * Whether a command that failed on a machine failed for want of the network (decision PPR4): read
 * from the error classes the machine's own system returns, since it has no resolver and no route
 * out (above), never from which program ran. A name that does not resolve comes back as the
 * resolver's error (`EAI_AGAIN`, "Temporary failure in name resolution", "Name or service not
 * known", Node's `ENOTFOUND`, a client's "could not resolve host"), and an address with no route as
 * the kernel's (`ENETUNREACH`, "Network is unreachable", `EHOSTUNREACH`). Read only on a command
 * that failed, and only to tell the code agent, in our words, which way a page's file comes in: a
 * wrong reading costs one line it can ignore. Pure.
 */
const networkRefusal =
  /\b(?:EAI_(?:AGAIN|NONAME|NODATA|FAIL)|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|ENETDOWN)\b|temporary failure in name resolution|name or service not known|name does not resolve|no address associated with hostname|(?:could not|couldn't|unable to|failed to) resolve(?: host| hostname)?\b|network is unreachable|no route to host|getaddrinfo failed/iu;

/**
 * The source a run's record carries where it failed for want of the network (PPR4): what it says is
 * about our machine, never about their job, so no claim stands on it alone (PPR6).
 */
export const noNetworkRunSource = "bash.no_network";

export function refusedTheNetwork(run: {
  readonly exitCode: number | undefined;
  readonly stdout: string;
  readonly stderr: string;
}): boolean {
  if (run.exitCode === undefined || run.exitCode === 0) return false;
  return networkRefusal.test(run.stderr) || networkRefusal.test(run.stdout);
}
