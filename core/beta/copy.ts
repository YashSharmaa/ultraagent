/**
 * What the beta's own lines say to a tester (decisions TV4 and TV6), in the
 * product's voice: sentence case, warm, short. Service lines, never offers (LB3), and each says only
 * what is built: "export" and "delete everything" exist, and more time is a founder's to give, so a
 * line asks them to tell whoever invited them rather than promising an answer. The founders review
 * the words (G1). Edited in `copy.beta` in the config.
 */
import { z } from "zod";

const copyText = z.string().min(1);

export const betaCopySchema = z.strictObject({
  /** Added to the welcome of a tester whose invite has a window. */
  windowWelcome: copyText.default(
    "Your beta runs for {{days}} days. Nothing to pay, nothing to set up."
  ),
  /** A week before the window ends: day 23 of 30. */
  windowSoon: copyText.default(
    "Your beta has a week left, until {{date}}. If you'd like more time, tell whoever invited you. Say export any time for a copy of what I hold, or delete everything to wipe it."
  ),
  /** On the window's last day. */
  windowLast: copyText.default(
    "Today's the last day of your beta. Thank you for trying it. If you'd like more time, tell whoever invited you. Until then, export gets you a copy of what I hold, and delete everything wipes it."
  ),
  /**
   * What someone hears whose invite cannot be spent, in place of the market's plain beta line (P4):
   * to someone holding an invite, "this number isn't on the list" reads as a mistake.
   */
  inviteExpired: copyText.default(
    "That invite has run out. Ask whoever sent it for a new one."
  ),
  inviteUsed: copyText.default(
    "That invite has already been used. Ask whoever sent it for another."
  ),
  inviteRevoked: copyText.default("That invite isn't valid any more."),
  inviteWrongMarket: copyText.default(
    "That invite is for another country than your number's, so I can't use it here. Ask whoever sent it for one for yours."
  ),
  /**
   * The notice before counting testers (beta gate F4, OP-4; decision KB4): said in the welcome of
   * everyone let in where the market stands above `internal` and counts usage, so nobody is counted
   * without being told. No default: a market above `internal` cannot count usage until these words
   * are written (in `config/copy.ts`), which the control plane checks on every load and every
   * `pnpm ctl set`. Each claim is what the code does: counts and codes and never a word (OV8), in
   * their export, and gone on "delete everything". The founders review the words (G1).
   */
  usageNotice: copyText.optional(),
  /** Once their window has ended and a founder has taken their access off (the end flow). */
  ended: copyText.default(
    "Your beta has ended, so I've stopped here. Thank you for trying it. If you'd like more time, tell whoever invited you."
  ),
});

export type BetaCopy = z.infer<typeof betaCopySchema>;

/**
 * Whether a market would count usage above `internal` with no notice to say so first (beta gate F4,
 * decision KB4): the obligation `notice.usage_counts` rests on this. `internal` serves the founders,
 * who turned the counts on themselves (FD1), so it needs none.
 */
export function usageCountsNeedNotice(
  market: {
    readonly status: string;
    readonly features: Readonly<Record<string, boolean | undefined>>;
  },
  copy: Pick<BetaCopy, "usageNotice">
) {
  return (
    (market.status === "beta" || market.status === "live") &&
    market.features.usageCounts === true &&
    (copy.usageNotice?.trim() ?? "") === ""
  );
}
