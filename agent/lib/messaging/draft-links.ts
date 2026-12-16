/**
 * Words for them to send from their own WhatsApp (decision BD9, bet C5's bridge): a button that opens
 * WhatsApp with the words already in, made by the channel they are on (`draftLink`, since only an
 * adapter may name WhatsApp's address), with a copy button beside it where the words fit one. We send
 * nothing to anyone else: they press send themselves, in their own app. Where the chat has no
 * buttons, the link goes as its own message, which a phone opens with a tap.
 */
import { productionComposition } from "@compose/production";
import { buttonLimits } from "@core/ports/channel";
import type { Button } from "@core/ports/channel";
import type { TurnAttributes } from "./attributes";
import { sendOwed } from "./delivery";

export async function offerDraftLink(input: {
  readonly turn: TurnAttributes;
  readonly key: string;
  /** E.164, or left out for them to pick who in WhatsApp. */
  readonly to?: string | undefined;
  readonly text: string;
}): Promise<{ readonly shown: boolean; readonly link?: string | undefined }> {
  const { turn } = input;
  const stack = productionComposition.stackFor(turn.market);
  const ctl = {
    market: turn.market,
    signal: AbortSignal.timeout(15_000),
    correlationHash: turn.subjectHash,
  };
  const link = await stack.channel
    .draftLink?.(
      turn.conversation,
      { app: "whatsapp", to: input.to, text: input.text },
      ctl
    )
    .catch(() => undefined);
  if (link === undefined) return { shown: false };
  const { plane } = await productionComposition.source.effective();
  const copy = plane.copy.touches;
  const buttons: Button[] = [
    { kind: "url", label: copy.draftOnWhatsApp, value: link },
  ];
  // A copy button holds at most 256 characters, so longer words are copied from the bubble itself.
  if (input.text.length <= buttonLimits.copyChars) {
    buttons.push({ kind: "copy", label: copy.copyButton, value: input.text });
  }
  const sent = await sendOwed({
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.market,
    subjectHash: turn.subjectHash,
    turnKey: turn.turnKey,
    key: input.key,
    body: input.text,
    bubbles: [input.text],
    buttons: [buttons],
  });
  return { shown: sent === "landed", link };
}
