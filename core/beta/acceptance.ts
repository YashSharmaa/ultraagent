/**
 * The acceptance email's words, filled (FD2, CBT9; the onboarding polish, OB-2): the product's
 * name, a link straight to the sign-up page, the chat app it runs in and the steps there for the
 * ways in the page offers their market (`appsOpenIn` in `core/portal/routing.ts`, the page's own
 * rule), the masked number, how long the place waits and what happens once they start, and the
 * line about Google's unverified screen the chat itself says. Fixed words from `copy.closedBeta`;
 * nothing about the person but their masked number. Pure.
 */
import type { ControlPlane } from "../control-plane/types";
import type { PortalApp } from "../portal/routing";

export function acceptanceEmail(input: {
  readonly copy: Pick<ControlPlane["copy"], "closedBeta" | "connect">;
  readonly name: string;
  /** The sign-up page's own address, on the app's origin. */
  readonly link: string;
  readonly masked: string;
  /** The ways into the chat their market offers here, as the page would show them. */
  readonly apps: readonly PortalApp[];
  /** How long the place waits to be used. */
  readonly days: number;
  /** A window's days, counted from the day they start; none where their access has no end. */
  readonly window?: number | undefined;
}) {
  const words = input.copy.closedBeta;
  const way =
    input.apps.includes("imessage") && input.apps.includes("telegram")
      ? words.ways.both
      : input.apps.includes("imessage")
        ? words.ways.imessage
        : words.ways.telegram;
  const access =
    input.window === undefined
      ? words.accessOpen
      : words.accessWindow.replaceAll("{{window}}", String(input.window));
  const values: readonly (readonly [string, string])[] = [
    ["{{runsIn}}", way.runsIn],
    ["{{steps}}", way.steps],
    ["{{kept}}", words.kept],
    ["{{access}}", access],
    ["{{google}}", input.copy.connect.googleUnverified],
    ["{{link}}", input.link],
    ["{{masked}}", input.masked],
    ["{{days}}", String(input.days)],
    ["{{name}}", input.name],
  ];
  const fill = (text: string) =>
    values.reduce(
      (filled, [key, value]) => filled.replaceAll(key, value),
      text
    );
  return {
    subject: fill(words.acceptedSubject),
    text: fill(words.acceptedBody),
  };
}
