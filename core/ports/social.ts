/**
 * A social network the person connected through its own official API, LinkedIn first (GAP-91,
 * N21): who they are there, and a post in their name, made only after their yes on its exact words.
 * Nothing here reads anyone else's profile, a feed, an inbox or a list of connections: the official
 * self-serve products give a member's own name and a way to post, and that is all this port says.
 * Messages and invitations are read from the network's own notification mail in their mailbox
 * (7G), and anything else happens only in their own session through co-browse, at a human pace,
 * with their yes on each step (`core/ports/browser-live.ts`, `cobrowsePace`). Never scraping, never
 * an unofficial API, and never a send without them.
 */
import type { Ctl } from "./common";
import type { ConnectorAccess } from "./connector";

export const socialVisibilities = ["public", "connections"] as const;
export type SocialVisibility = (typeof socialVisibilities)[number];

/** Who they are on the network, as it says. Their own name, for the question a post asks. */
export interface SocialMember {
  /** The network's own id for them, opaque. Never shown, never kept. */
  readonly id: string;
  readonly name: string;
}

export interface SocialPost {
  /** The network's id for the post. */
  readonly id: string;
  /** A link to it, for the person to open. */
  readonly url: string;
}

export interface SocialPort {
  /** Their own member record, read with their own access. */
  whoAmI(
    request: { readonly access: ConnectorAccess },
    ctl: Ctl
  ): Promise<SocialMember>;
  /**
   * A text post in their name, in exactly these words. Gated as an irreversible action and asked
   * about, with the words shown, before it reaches here. Never retried: a network that may have
   * posted it once is never sent it twice.
   */
  post(
    request: {
      readonly access: ConnectorAccess;
      readonly text: string;
      readonly visibility: SocialVisibility;
    },
    ctl: Ctl
  ): Promise<SocialPost>;
}
