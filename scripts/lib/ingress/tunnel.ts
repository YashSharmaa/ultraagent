/**
 * How a development run's ingress is reached from a phone (decision RH2): which way, the command
 * that opens it, where the public address comes from, and who ends TLS in front of it. Four ways,
 * all pointed at the ingress (`scripts/lib/live-gate.ts`) and never at the server:
 *
 *   quick   cloudflared or ngrok with no account. The name is new on every start, so every link
 *           sent before a restart dies, and no OAuth return can be registered for it.
 *   named   a named Cloudflare tunnel (`--tunnel <name>` or LIVE_TUNNEL_NAME) on a hostname the
 *           operator routes once (`t.<domain>`). The name stays, so links last and Google's and
 *           Microsoft's returns can be registered.
 *   funnel  Tailscale Funnel, on this machine's own `*.ts.net` name. No domain needed.
 *   edge    the droplet edge (`deploy/edge/`): our own Caddy on a small droplet holds TLS for
 *           `t.<domain>` and reaches this machine's ingress over WireGuard. Nothing runs here but the
 *           ingress, listening on the WireGuard address.
 *
 * Pure: it opens nothing. `scripts/live-tunnel.ts` runs what it says.
 */
import { z } from "zod";
import type { IngressEdge } from "./routes";

const tunnelVendors = ["cloudflared", "ngrok", "tailscale", "edge"] as const;
export type TunnelVendor = (typeof tunnelVendors)[number];

export type TunnelMode =
  | { readonly kind: "quick"; readonly vendor: "cloudflared" | "ngrok" }
  | {
      readonly kind: "named";
      readonly vendor: "cloudflared";
      readonly hostname: string;
      readonly tunnel: string;
    }
  | { readonly kind: "funnel"; readonly vendor: "tailscale" }
  | {
      readonly kind: "edge";
      readonly vendor: "edge";
      readonly hostname: string;
      /** The WireGuard address this machine answers on, which the droplet's Caddy proxies to. */
      readonly listen: string;
    };

/** What `LIVE_TUNNEL` or `--via` says. Anything but a known way is off. */
export function tunnelChoice(value: string | undefined): TunnelVendor | "off" {
  const said = (value ?? "").trim().toLowerCase();
  return tunnelVendors.find((vendor) => vendor === said) ?? "off";
}

/** A public DNS name of ours: letters, digits and hyphens, at least one dot, no scheme or path. */
const hostnamePattern =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;

/** Addresses a WireGuard interface on this machine can have: private ranges only, never a wildcard. */
const privateAddress =
  /^(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2})$/u;

/** A named Cloudflare tunnel's own name, as `cloudflared tunnel create` takes it. */
const tunnelNamePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/u;

function isPublicHostname(value: string) {
  return hostnamePattern.test(value) && !value.endsWith(".local");
}

export function isPrivateListenAddress(value: string) {
  return value === "127.0.0.1" || privateAddress.test(value);
}

/**
 * The mode the flags ask for, or why not. `--hostname` turns cloudflared into its named mode,
 * the edge needs a hostname and the WireGuard address, and ngrok and Funnel take neither.
 */
export function tunnelModeOf(input: {
  readonly via: TunnelVendor;
  readonly hostname?: string | undefined;
  readonly tunnel?: string | undefined;
  readonly listen?: string | undefined;
}): TunnelMode | { readonly refused: string } {
  const hostname = input.hostname?.trim().toLowerCase();
  if (hostname !== undefined && !isPublicHostname(hostname)) {
    return {
      refused: `--hostname takes a public name such as t.example.com, not ${input.hostname ?? ""}.`,
    };
  }
  if (input.via === "cloudflared") {
    if (hostname === undefined) return { kind: "quick", vendor: "cloudflared" };
    const tunnel = input.tunnel?.trim() ?? "";
    if (tunnel === "") {
      return {
        refused:
          "--hostname needs a named tunnel: pass --tunnel <name> or set LIVE_TUNNEL_NAME.",
      };
    }
    if (!tunnelNamePattern.test(tunnel)) {
      return { refused: `--tunnel takes a tunnel's name, not ${tunnel}.` };
    }
    return { kind: "named", vendor: "cloudflared", hostname, tunnel };
  }
  if (input.via === "ngrok") {
    return hostname === undefined
      ? { kind: "quick", vendor: "ngrok" }
      : {
          refused:
            "A fixed name goes through cloudflared (--via cloudflared --hostname) or the droplet edge (--via edge).",
        };
  }
  if (input.via === "tailscale") {
    return hostname === undefined
      ? { kind: "funnel", vendor: "tailscale" }
      : {
          refused:
            "Funnel's name is this machine's own *.ts.net name, from Tailscale. Leave --hostname out.",
        };
  }
  if (hostname === undefined) {
    return {
      refused:
        "The droplet edge needs the name it holds TLS for: --hostname t.<domain>.",
    };
  }
  const listen = input.listen?.trim();
  if (listen === undefined || !isPrivateListenAddress(listen)) {
    return {
      refused:
        "The droplet edge reaches this machine over WireGuard: --listen takes its WireGuard address, such as 10.88.0.2.",
    };
  }
  return { kind: "edge", vendor: "edge", hostname, listen };
}

/** The process that opens the tunnel, pointed at the ingress. The edge runs none here. */
export function tunnelCommand(
  mode: TunnelMode,
  ingressPort: number
): readonly string[] | undefined {
  const local = `http://127.0.0.1:${String(ingressPort)}`;
  if (mode.kind === "quick") {
    return mode.vendor === "cloudflared"
      ? ["tunnel", "--no-autoupdate", "--url", local]
      : ["http", local, "--log", "stdout", "--log-format", "json"];
  }
  if (mode.kind === "named") {
    return ["tunnel", "--no-autoupdate", "run", "--url", local, mode.tunnel];
  }
  return mode.kind === "funnel" ? ["funnel", String(ingressPort)] : undefined;
}

/** Where the public address comes from: printed by the vendor, asked of Tailscale, or fixed. */
export function fixedOriginOf(mode: TunnelMode) {
  return mode.kind === "named" || mode.kind === "edge"
    ? `https://${mode.hostname}`
    : undefined;
}

/**
 * Who ends TLS in front of the ingress. Only our own Caddy on the droplet counts as ours. Funnel
 * relays TLS to this machine by Tailscale's own account, which nobody here has checked, so it is
 * treated as a vendor's until someone does, and the vault stays closed behind it.
 */
export function edgeOf(mode: TunnelMode): IngressEdge {
  return mode.kind === "edge" ? "own" : "vendor";
}

/** A quick tunnel's name is new on every start, so a link sent before a restart is dead after. */
export function linksDieOnRestart(mode: TunnelMode) {
  return mode.kind === "quick";
}

const cloudflaredUrl = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/u;
const ngrokUrl = /"url":"(https:\/\/[^"\s]+)"/u;

/** The public https origin a quick tunnel printed, if this text holds it. */
export function publicOriginIn(vendor: "cloudflared" | "ngrok", text: string) {
  const found =
    vendor === "cloudflared"
      ? cloudflaredUrl.exec(text)?.[0]
      : ngrokUrl.exec(text)?.[1];
  if (!found) return undefined;
  try {
    const url = new URL(found);
    return url.protocol === "https:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/** What `tailscale status --json` says of this machine, as far as its name goes. */
const tailscaleStatusSchema = z.looseObject({
  Self: z.looseObject({ DNSName: z.string() }),
});

/** This machine's Funnel address, from what `tailscale status --json` prints. */
export function funnelOriginIn(statusJson: string) {
  try {
    const status = tailscaleStatusSchema.safeParse(JSON.parse(statusJson));
    if (!status.success) return undefined;
    const host = status.data.Self.DNSName.replace(/\.$/u, "").toLowerCase();
    return host.endsWith(".ts.net") && isPublicHostname(host)
      ? `https://${host}`
      : undefined;
  } catch {
    return undefined;
  }
}
