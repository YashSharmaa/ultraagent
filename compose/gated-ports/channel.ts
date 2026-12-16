import type { ChannelId } from "@core/control-plane/types";
import type { ChannelPort } from "@core/ports/channel";
import { PortDeniedError, PortUnsupportedError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { SpanName } from "@core/ports/telemetry";
import type { PortGate } from "../gate";

/** A person is waiting on what comes after this. No provider call may hold it up for long. */
const channelCallMs = 15_000;
/** Moving a whole file takes as long as it takes, and nothing else is waiting on it. */
const channelTransferMs = 120_000;
/**
 * A job's result (`unhurried`): nobody's turn waits on it, and a call cut off after its request
 * was written leaves it unknown whether it landed, which costs a resend that may say it twice
 * (RW2). On 2026-11-30 one sendMessage of a result went unanswered for the whole 15 s and was
 * stopped, after Telegram had taken it (decision OWN42); every send of 14 days that ended well
 * had its answer within 4 s. Within the result's lease (`resultLeaseMs`, 5 minutes).
 */
const channelResultMs = 60_000;

/** How long a `say` may wait for its channel: a result's longer, a reply's short (OWN42). */
export function sayLimitMs(options: { readonly unhurried?: true | undefined }) {
  return options.unhurried === true ? channelResultMs : channelCallMs;
}

/** The caller's limits, tightened to this one call. Real adapters inherit this. */
export function channelDeadline(ctl: Ctl, limitMs = channelCallMs): Ctl {
  return {
    ...ctl,
    signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
  };
}

function onChannel(channel: ChannelId, span: SpanName | "none" = "none") {
  return { channel, span };
}

/** The channel of a conversation picks the chain, so a toggle applies per channel. */
export function gatedChannelPort(gate: PortGate): ChannelPort {
  return {
    capabilities: (conversation, ctl) =>
      gate.call("channel", onChannel(conversation.channel), ctl, (port) =>
        port.capabilities(conversation, channelDeadline(ctl))
      ),
    policy: (conversation, ctl) =>
      gate.call("channel", onChannel(conversation.channel), ctl, (port) =>
        port.policy(conversation, channelDeadline(ctl))
      ),
    dataPath: (conversation, ctl) =>
      gate.call("channel", onChannel(conversation.channel), ctl, (port) =>
        port.dataPath(conversation, channelDeadline(ctl))
      ),
    acknowledge: (conversation, on, tone, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel, "ack.react"),
        ctl,
        (port) => port.acknowledge(conversation, on, tone, channelDeadline(ctl))
      ),
    markSeen: (conversation, on, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel, "presence.signal"),
        ctl,
        (port) => port.markSeen(conversation, on, channelDeadline(ctl))
      ),
    showWorking: (conversation, kind, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel, "presence.signal"),
        ctl,
        (port) => port.showWorking(conversation, kind, channelDeadline(ctl))
      ),
    stopWorking: (conversation, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel, "presence.signal"),
        ctl,
        (port) => port.stopWorking(conversation, channelDeadline(ctl))
      ),
    // Only the door can speak as a decline. Everything here is a person's own market.
    say: (conversation, bubbles, { asDecline: _door, ...options }, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel, "delivery.say"),
        ctl,
        async (port, adapter, watched, note) => {
          const outcomes = await port.say(
            conversation,
            bubbles,
            options,
            channelDeadline(watched, sayLimitMs(options))
          );
          note({ bubble_count: outcomes.length });
          gate.sends.note({
            kind: "say",
            channel: conversation.channel,
            adapter,
            outcomes,
            texts: bubbles.map((bubble) => bubble.text),
            ctl: watched,
          });
          return outcomes;
        }
      ),
    // As the person, in a chat of theirs. The tool has their yes to these words already.
    sayOnBehalf: (on, ctl) =>
      gate.call(
        "channel",
        onChannel(on.channel, "delivery.say"),
        ctl,
        async (port, adapter, watched) => {
          if (!port.sayOnBehalf) {
            throw new PortUnsupportedError(adapter, "replying for someone");
          }
          const outcome = await port.sayOnBehalf(on, channelDeadline(watched));
          gate.sends.note({
            kind: "say",
            channel: on.channel,
            adapter,
            outcomes: [outcome],
            texts: [on.text],
            ctl: watched,
          });
          return outcome;
        }
      ),
    react: (conversation, on, emoji, op, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel, "ack.react"),
        ctl,
        (port) => port.react(conversation, on, emoji, op, channelDeadline(ctl))
      ),
    sendFile: (conversation, file, options, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel, "delivery.say"),
        ctl,
        async (port, adapter, watched) => {
          const outcome = await port.sendFile(
            conversation,
            file,
            options,
            channelDeadline(watched, channelTransferMs)
          );
          gate.sends.note({
            kind: "file",
            channel: conversation.channel,
            adapter,
            outcomes: [outcome],
            ctl: watched,
          });
          return outcome;
        }
      ),
    // A vendor's GIF by its address, fetched by the channel itself (MCH6). A channel that cannot
    // fetch one says so, and the caller sends nothing.
    sendAnimationLink: (conversation, url, options, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel, "delivery.say"),
        ctl,
        async (port, adapter, watched) => {
          if (!port.sendAnimationLink) {
            throw new PortUnsupportedError(adapter, "linked animations");
          }
          const outcome = await port.sendAnimationLink(
            conversation,
            url,
            options,
            channelDeadline(watched)
          );
          gate.sends.note({
            kind: "file",
            channel: conversation.channel,
            adapter,
            outcomes: [outcome],
            ctl: watched,
          });
          return outcome;
        }
      ),
    // Pictures that go together as one group (CD3). A channel with no albums says so, and the
    // caller sends them one at a time.
    sendAlbum: (conversation, files, options, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel, "delivery.say"),
        ctl,
        async (port, adapter, watched) => {
          if (!port.sendAlbum) {
            throw new PortUnsupportedError(adapter, "albums");
          }
          const outcome = await port.sendAlbum(
            conversation,
            files,
            options,
            channelDeadline(watched, channelTransferMs)
          );
          gate.sends.note({
            kind: "file",
            channel: conversation.channel,
            adapter,
            outcomes: [outcome],
            ctl: watched,
          });
          return outcome;
        }
      ),
    sendVoice: (conversation, audio, options, ctl) =>
      gate.call(
        "channel",
        {
          ...onChannel(conversation.channel, "delivery.say"),
          features: ["voiceReplies"],
        },
        ctl,
        async (port, adapter, watched) => {
          const outcome = await port.sendVoice(
            conversation,
            audio,
            options,
            channelDeadline(watched, channelTransferMs)
          );
          gate.sends.note({
            kind: "voice",
            channel: conversation.channel,
            adapter,
            outcomes: [outcome],
            ctl: watched,
          });
          return outcome;
        }
      ),
    askChoice: (conversation, prompt, options, idempotencyKey, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel, "delivery.say"),
        ctl,
        async (port, adapter, watched) => {
          const outcome = await port.askChoice(
            conversation,
            prompt,
            options,
            idempotencyKey,
            channelDeadline(watched)
          );
          gate.sends.note({
            kind: "ask",
            channel: conversation.channel,
            adapter,
            outcomes: [outcome],
            texts: [prompt],
            ctl: watched,
          });
          return outcome;
        }
      ),
    handoff: (conversation, purpose, url, idempotencyKey, ctl, words) =>
      gate.call(
        "channel",
        onChannel(conversation.channel, "delivery.say"),
        ctl,
        async (port, adapter, watched) => {
          const outcome = await port.handoff(
            conversation,
            purpose,
            url,
            idempotencyKey,
            channelDeadline(watched),
            words
          );
          gate.sends.note({
            kind: "handoff",
            channel: conversation.channel,
            adapter,
            outcomes: [outcome],
            ctl: watched,
          });
          return outcome;
        }
      ),
    // What a living message now says is on the record like a send, by a keyed commitment (LM6).
    edit: (message, text, ctl, options) =>
      gate.call(
        "channel",
        onChannel(message.conversation.channel, "delivery.say"),
        ctl,
        async (port, adapter, watched) => {
          const outcome = await port.edit(
            message,
            text,
            channelDeadline(watched),
            options
          );
          gate.sends.note({
            kind: "edit",
            channel: message.conversation.channel,
            adapter,
            outcomes: [outcome],
            texts: [text],
            ctl: watched,
          });
          return outcome;
        }
      ),
    // A picture changed in place (LM2). A channel with no such thing says so, and its caller
    // sends a new picture instead.
    editMedia: (message, file, options, ctl) =>
      gate.call(
        "channel",
        onChannel(message.conversation.channel, "delivery.say"),
        ctl,
        async (port, adapter, watched) => {
          if (!port.editMedia) {
            throw new PortUnsupportedError(adapter, "changing a picture");
          }
          const outcome = await port.editMedia(
            message,
            file,
            options,
            channelDeadline(watched, channelTransferMs)
          );
          gate.sends.note({
            kind: "edit_media",
            channel: message.conversation.channel,
            adapter,
            outcomes: [outcome],
            ctl: watched,
          });
          return outcome;
        }
      ),
    // A pin is quiet and says nothing new, so it is not a send (LM3).
    pin: (message, ctl) =>
      gate.call(
        "channel",
        onChannel(message.conversation.channel),
        ctl,
        async (port, _adapter, watched) =>
          port.pin
            ? port.pin(message, channelDeadline(watched))
            : {
                mode: "skipped" as const,
                reason: "this channel has no pins",
              }
      ),
    unpin: (message, ctl) =>
      gate.call(
        "channel",
        onChannel(message.conversation.channel),
        ctl,
        async (port, _adapter, watched) =>
          port.unpin
            ? port.unpin(message, channelDeadline(watched))
            : {
                mode: "skipped" as const,
                reason: "this channel has no pins",
              }
      ),
    unsend: (message, ctl) =>
      gate.call(
        "channel",
        onChannel(message.conversation.channel, "delivery.say"),
        ctl,
        (port) => port.unsend(message, channelDeadline(ctl))
      ),
    // Several of ours taken back at once, as forgetting asks (BD10). A channel that cannot says
    // every one was kept, so the caller can tell them so.
    unsendMany: (conversation, messageIds, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel, "delivery.say"),
        ctl,
        async (port, _adapter, watched) =>
          port.unsendMany
            ? port.unsendMany(
                conversation,
                messageIds,
                channelDeadline(watched, channelTransferMs)
              )
            : { unsent: 0, kept: messageIds.length }
      ),
    // A group's own vote (GR8): a send to the room, noted as one. A channel with none says so.
    askPoll: (conversation, poll, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel, "delivery.say"),
        ctl,
        async (port, adapter, watched) => {
          if (!port.askPoll) {
            return {
              outcome: {
                mode: "skipped" as const,
                reason: "this channel has no polls",
              },
            };
          }
          const sent = await port.askPoll(
            conversation,
            poll,
            channelDeadline(watched)
          );
          gate.sends.note({
            kind: "say",
            channel: conversation.channel,
            adapter,
            outcomes: [sent.outcome],
            texts: [poll.question, ...poll.options],
            ctl: watched,
          });
          return sent;
        }
      ),
    // Closing a vote says nothing new, so it is not a send.
    stopPoll: (message, ctl) =>
      gate.call(
        "channel",
        onChannel(message.conversation.channel),
        ctl,
        async (port, _adapter, watched) =>
          port.stopPoll
            ? port.stopPoll(message, channelDeadline(watched))
            : undefined
      ),
    // A line in a group only one person there sees (GR10): a send all the same.
    sayPrivately: (conversation, to, text, options, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel, "delivery.say"),
        ctl,
        async (port, adapter, watched) => {
          if (!port.sayPrivately) {
            return {
              mode: "skipped" as const,
              reason: "this channel has no private lines in a group",
            };
          }
          const outcome = await port.sayPrivately(
            conversation,
            to,
            text,
            options,
            channelDeadline(watched)
          );
          gate.sends.note({
            kind: "say",
            channel: conversation.channel,
            adapter,
            outcomes: [outcome],
            texts: [text],
            ctl: watched,
          });
          return outcome;
        }
      ),
    // A topic for one errand (BD5). It says nothing in the chat itself, so it is not a send.
    openThread: (conversation, title, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel),
        ctl,
        async (port, _adapter, watched) =>
          port.openThread
            ? port.openThread(conversation, title, channelDeadline(watched))
            : {
                outcome: {
                  mode: "skipped" as const,
                  reason: "this channel has no topics",
                },
              }
      ),
    renameThread: (conversation, threadId, title, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel),
        ctl,
        async (port, _adapter, watched) =>
          port.renameThread
            ? port.renameThread(
                conversation,
                threadId,
                title,
                channelDeadline(watched)
              )
            : {
                mode: "skipped" as const,
                reason: "this channel has no topics",
              }
      ),
    // A link that opens their own app with the words ready (BD9). It sends nothing.
    draftLink: (conversation, draft, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel),
        ctl,
        async (port, _adapter, watched) =>
          port.draftLink
            ? port.draftLink(conversation, draft, channelDeadline(watched))
            : undefined
      ),
    // A walking link to a point, from the channel's own maps (LOC4). It sends nothing.
    placeLink: (conversation, point, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel),
        ctl,
        async (port, _adapter, watched) =>
          port.placeLink
            ? port.placeLink(conversation, point, channelDeadline(watched))
            : undefined
      ),
    // A Mini App's signed opening, checked by the adapter that holds the bot's token (BW12).
    verifyAppOpen: (proof, ctl) =>
      gate.call(
        "channel",
        onChannel(proof.channel),
        ctl,
        async (port, adapter, watched) => {
          if (!port.verifyAppOpen) {
            throw new PortUnsupportedError(
              adapter,
              "opening a page in its app"
            );
          }
          return port.verifyAppOpen(proof, channelDeadline(watched));
        }
      ),
    appFrameOrigins: (channel, ctl) =>
      gate.call(
        "channel",
        onChannel(channel),
        ctl,
        async (port, _adapter, watched) =>
          port.appFrameOrigins
            ? port.appFrameOrigins(channel, channelDeadline(watched))
            : []
      ),
    // A chat's menu button that opens the app (9D). Quiet, like a pin: it says nothing new.
    setMenuButton: (conversation, button, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel),
        ctl,
        async (port, _adapter, watched) =>
          port.setMenuButton
            ? port.setMenuButton(conversation, button, channelDeadline(watched))
            : {
                mode: "skipped" as const,
                reason: "this channel has no menu button",
              }
      ),
    shareIdentity: (conversation, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel),
        ctl,
        async (port, adapter, watched) => {
          if (!port.shareIdentity) {
            return {
              mode: "skipped" as const,
              reason: "this channel has no way to offer a name",
            };
          }
          const outcome = await port.shareIdentity(
            conversation,
            channelDeadline(watched)
          );
          // It lands on someone's phone like any other message, so it has a row like one.
          gate.sends.note({
            kind: "share_identity",
            channel: conversation.channel,
            adapter,
            outcomes: [outcome],
            ctl: watched,
          });
          return outcome;
        }
      ),
    // We start this one, so it is not an answer to anyone. No row, no message: it can reach
    // someone who did not ask, and it cannot be called back.
    initiate: (target, intent, ctl) =>
      gate.call(
        "channel",
        onChannel(target.channel, "delivery.say"),
        ctl,
        async (port, adapter, watched) => {
          await gate.ledger.require({
            type: "send.proactive",
            actor: { kind: "agent" },
            subject: ctl.correlationHash,
            target: { kind: "address", id: target.address },
            market: ctl.market,
            channel: target.channel,
            adapter,
            effectClass: "irreversible",
            traceId: ctl.trace?.traceId,
            policyVersion: await gate.policyVersion(),
            reasonCode: intent.purpose,
            dedupeKey: `send.proactive:${intent.idempotencyKey}`,
          });
          const outcome = await port.initiate(
            target,
            intent,
            channelDeadline(watched)
          );
          gate.sends.note({
            kind: "initiate",
            channel: target.channel,
            adapter,
            outcomes: [outcome],
            texts: intent.text === undefined ? undefined : [intent.text],
            ctl: watched,
          });
          return outcome;
        }
      ),
    fetchAttachment: (conversation, attachment, ctl) =>
      gate.call(
        "channel",
        onChannel(conversation.channel, "media.normalize"),
        ctl,
        (port) =>
          port.fetchAttachment
            ? port.fetchAttachment(
                conversation,
                attachment,
                channelDeadline(ctl, channelTransferMs)
              )
            : Promise.resolve(undefined)
      ),
    // Webhooks arrive before anyone's market is known, so they enter through the
    // door (compose/door.ts). A market's own stack has no business reading them.
    receiveWebhook: () =>
      Promise.reject(
        new PortDeniedError([
          {
            step: "toggle",
            code: "channel.webhook_not_market_scoped",
            detail: "Webhooks enter through the channel door.",
          },
        ])
      ),
    onEvent: (handler, ctl) =>
      gate.everyAdapter("channel", {}, ctl, (port) =>
        port.onEvent(async (event) => {
          // Re-checked per event, so switching a channel off stops inbound too.
          const decision = await gate.decide(
            { port: "channel", channel: event.conversation.channel },
            ctl,
            { asDeployment: true }
          );
          if (decision.outcome === "allow") await handler(event);
        }, ctl)
      ),
  };
}
