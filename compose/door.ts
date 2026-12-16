/**
 * The way in. A webhook has no market until it has been read, so it enters here, at
 * the deployment level, and everything a person is then allowed to do goes through
 * their market's gated stack. All a door may say on its own is fixed text: a decline,
 * or a step of getting in, and nothing a model wrote can pass this way.
 */
import { decideDoor } from "@core/control-plane/door";
import { adapterIsKilled } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import type { ChannelId } from "@core/control-plane/types";
import type {
  ChannelEntry,
  ChannelPort,
  ChoiceOption,
  ConversationRef,
  InboundWebhook,
  Outcome,
  SayOptions,
  WebhookReceipt,
} from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { channelDeadline } from "./gated-ports/channel";
import type { AuditLedger } from "./ledger";
import type { SendRecorder } from "./sends";
import type { Composition } from "./stack";

/** A channel that says nothing about the way in asks nothing special of it. */
const plainEntry: ChannelEntry = {
  consentFirst: false,
  numberProof: "asked",
  lanes: false,
};

export interface ChannelDoor {
  readonly adapter: string;
  /** What this channel's provider asks of the way in. */
  readonly entry: ChannelEntry;
  receive(webhook: InboundWebhook, ctl: Ctl): Promise<WebhookReceipt>;
  /**
   * One line to someone no market can serve. Nothing else can pass this way. When the
   * person's market is known, its kill switches hold here too.
   */
  decline(
    conversation: ConversationRef,
    text: string,
    idempotencyKey: string,
    ctl: Ctl
  ): Promise<readonly Outcome[]>;
  /** One fixed line on the way in that is not a decline. Its kill switches are the same. */
  tell(
    conversation: ConversationRef,
    text: string,
    options: Pick<SayOptions, "idempotencyKey" | "dismissPrompt" | "buttons">,
    ctl: Ctl
  ): Promise<readonly Outcome[]>;
  /** The question that decides whether someone gets in: consent, or their number. */
  ask(
    conversation: ConversationRef,
    prompt: string,
    options: readonly ChoiceOption[],
    idempotencyKey: string,
    ctl: Ctl
  ): Promise<Outcome>;
  /** A link someone on another channel could follow to find us here, if it has one. */
  reachLink?(ctl: Ctl): Promise<string | undefined>;
  /**
   * A link that opens the bot's own app in their chat carrying `payload`, signed by the channel as
   * opened by that account, where the channel has one set up (SXSY4-3).
   */
  appLink?(payload: string, ctl: Ctl): Promise<string | undefined>;
  /** A link that opens this channel's own share sheet with a link in it, if it has one (KX2). */
  readonly shareLink?: (link: string, text: string) => string;
  /**
   * Take the agent out of a group. It only ever holds less after this, so it needs no market and
   * no kill switch: leaving is how a group that should not have us stops having us.
   */
  leaveGroup?(conversation: ConversationRef, ctl: Ctl): Promise<boolean>;
}

/** Built by the composition, which is the only thing holding raw channel adapters. */
export function buildDoor(input: {
  readonly adapter: string;
  readonly port: ChannelPort;
  readonly world: () => Promise<PolicyWorld>;
  /** Every send by this door, and every call its webhooks made. */
  readonly sends?: SendRecorder | undefined;
  readonly ledger?: AuditLedger | undefined;
}): ChannelDoor {
  const { adapter, port, world, sends, ledger } = input;
  const noted = <TOutcomes extends Outcome | readonly Outcome[]>(
    kind: string,
    conversation: ConversationRef,
    text: string,
    ctl: Ctl,
    outcomes: TOutcomes
  ) => {
    sends?.note({
      kind,
      channel: conversation.channel,
      adapter,
      outcomes: [outcomes].flat(),
      texts: [text],
      ctl,
    });
    return outcomes;
  };
  const killedFor = async (ctl: Ctl) => {
    const current = await world();
    return adapterIsKilled(current.plane, ctl.market, adapter);
  };
  return {
    adapter,
    entry: port.entry ?? plainEntry,
    reachLink: port.reachLink
      ? (ctl) => port.reachLink?.(ctl) ?? Promise.resolve(undefined)
      : undefined,
    appLink: port.appLink
      ? (payload, ctl) =>
          port.appLink?.(payload, ctl) ?? Promise.resolve(undefined)
      : undefined,
    shareLink: port.shareLink,
    leaveGroup: port.leaveGroup
      ? (conversation, ctl) =>
          port.leaveGroup?.(conversation, channelDeadline(ctl)) ??
          Promise.resolve(false)
      : undefined,
    receive: (webhook, ctl) => port.receiveWebhook(webhook, ctl),
    async decline(conversation, text, idempotencyKey, ctl) {
      if (await killedFor(ctl)) return [{ mode: "blocked", reason: "market" }];
      const outcomes = await port.say(
        conversation,
        [{ text }],
        // Whatever was asked on the way here has had its answer.
        { idempotencyKey, asDecline: true, dismissPrompt: true },
        channelDeadline(ctl)
      );
      // Nothing about who: section 13 says a declined person leaves a hash and no more.
      void ledger?.record({
        type: "gate.decline_sent",
        actor: { kind: "system" },
        channel: conversation.channel,
        adapter,
        traceId: ctl.trace?.traceId,
        reasonCode: "decline",
      });
      return noted("decline", conversation, text, ctl, outcomes);
    },
    async tell(conversation, text, options, ctl) {
      if (await killedFor(ctl)) return [{ mode: "blocked", reason: "market" }];
      return noted(
        "tell",
        conversation,
        text,
        ctl,
        await port.say(conversation, [{ text }], options, channelDeadline(ctl))
      );
    },
    async ask(conversation, prompt, options, idempotencyKey, ctl) {
      if (await killedFor(ctl)) return { mode: "blocked", reason: "market" };
      return noted(
        "ask",
        conversation,
        prompt,
        ctl,
        await port.askChoice(
          conversation,
          prompt,
          options,
          idempotencyKey,
          channelDeadline(ctl)
        )
      );
    },
  };
}

export function openDoor(
  composition: Composition,
  channel: ChannelId
): Promise<ChannelDoor | undefined> {
  return composition.openDoor(channel);
}

/** Whether a channel's door is open right now, with no adapter handed out. */
export async function doorIsOpen(composition: Composition, channel: ChannelId) {
  return decideDoor(await composition.world(), channel).open;
}
