/**
 * Stand-ins for eve's sinks in tests (the fix round's cold check, decision PRG265). eve's patched
 * declarations make every place a handle hands a model words a member no code can call (`EveSink`),
 * and the registry's door alone calls each through its `Eve*Sinks` signature, so a test that stands
 * in for eve's handle hands its own function where eve's sink would be, by one cast here. A test
 * reads what a door's turn would hand a session (`turnOf`) through the door's own sender, as eve's
 * receiving channel does: the turn rides in a cross-channel send's target (`carried`), and a turn's
 * words are in private fields that nothing but the door reads.
 */
import type {
  ChannelSource,
  EveAgentSinks,
  EveContinueSinks,
  EveSessionSinks,
  EveSink,
  EveSourceSinks,
  EveTargetSinks,
} from "eve/channels";
import type { ScheduleToFn } from "eve/schedules";
import type { Delivery } from "eve/sessions";
import { vi } from "vitest";
import { z } from "zod";
import { carriedTurn, sendFrom } from "@agent/lib/registry/eve-words";
import type { DoorTurn } from "@agent/lib/registry/eve-words";

/** Each of eve's sinks, as the door calls it by its `Eve*Sinks` signature. */
type SinkFunction =
  | EveTargetSinks["send"]
  | EveSourceSinks["send"]
  | EveSourceSinks["respond"]
  | EveSourceSinks["create"]
  | EveSessionSinks["send"]
  | EveSessionSinks["respond"]
  | EveContinueSinks["continue"]
  | EveAgentSinks["send"];

/** A test's own function where eve's sink would be. */
function standIn<TName extends string>(fn: SinkFunction): EveSink<TName> {
  // SAFETY: a test stands in for eve's own sink, which the patch makes uncallable on eve's handles;
  // the door calls it by the very signature `fn` has, as it calls eve's.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- A test's stand-in for eve's own sink, which the patch makes uncallable on eve's handles.
  return fn as unknown as EveSink<TName>;
}

/** A cross-channel target's `send`, as `to(channel, target)` hands one back. */
export function targetSink(fn: EveTargetSinks["send"]): EveSink<"target.send"> {
  return standIn(fn);
}

/** A route's `send`. */
export function sourceSend(fn: EveSourceSinks["send"]): EveSink<"source.send"> {
  return standIn(fn);
}

/** A route's `respond`. */
export function sourceRespond(
  fn: EveSourceSinks["respond"]
): EveSink<"source.respond"> {
  return standIn(fn);
}

/** A route's `create`. */
export function sourceCreate(
  fn: EveSourceSinks["create"]
): EveSink<"source.create"> {
  return standIn(fn);
}

/** A session handle's `send`. */
export function sessionSend(
  fn: EveSessionSinks["send"]
): EveSink<"session.send"> {
  return standIn(fn);
}

/** A session handle's `respond`. */
export function sessionRespond(
  fn: EveSessionSinks["respond"]
): EveSink<"session.respond"> {
  return standIn(fn);
}

/** A hook's `continue`. */
export function hookContinue(
  fn: EveContinueSinks["continue"]
): EveSink<"hook.continue"> {
  return standIn(fn);
}

/** A workflow agent session's `send`. */
export function agentSend(fn: EveAgentSinks["send"]): EveSink<"agent.send"> {
  return standIn(fn);
}

/** A delivery eve would hand back, for a stand-in sink. */
export function deliveryStandIn(sessionId = "session-1"): Delivery {
  return {
    deliveryId: "delivery-1",
    result: vi.fn<Delivery["result"]>(),
    sessionId,
    stream: vi.fn<Delivery["stream"]>(),
  };
}

/** A route's handle as eve's `from(address)` hands one back, its sinks the test's own. */
export function sourceStandIn(
  sinks: {
    readonly send?: EveSourceSinks["send"];
    readonly respond?: EveSourceSinks["respond"];
    readonly create?: EveSourceSinks["create"];
  } = {}
): ChannelSource {
  return {
    cancel: vi.fn<ChannelSource["cancel"]>(),
    clear: vi.fn<ChannelSource["clear"]>(),
    compact: vi.fn<ChannelSource["compact"]>(),
    end: vi.fn<ChannelSource["end"]>(),
    create: sourceCreate(sinks.create ?? vi.fn<EveSourceSinks["create"]>()),
    respond: sourceRespond(sinks.respond ?? vi.fn<EveSourceSinks["respond"]>()),
    send: sourceSend(sinks.send ?? vi.fn<EveSourceSinks["send"]>()),
  };
}

/** One text a session is handed, as words: a string, or each text part's words in order. */
function textOfMessage(message: Parameters<EveSourceSinks["send"]>[0]): string {
  const words = z.string().safeParse(message);
  if (words.success) return words.data;
  return z
    .array(z.looseObject({ type: z.string(), text: z.string().optional() }))
    .parse(message)
    .flatMap((part) => (part.type === "text" ? [part.text ?? ""] : []))
    .join("\n\n");
}

/** What a turn the door made would hand a session: its message as eve takes it, its words and notes. */
export interface TurnRead {
  readonly message: Parameters<EveSourceSinks["send"]>[0];
  readonly text: string;
  readonly context: readonly string[];
  /** Whether the notes eve is handed are frozen, so no string is pushed into them on the way. */
  readonly contextFrozen: boolean;
}

/**
 * What a door's turn hands a session, read by handing it to the door's own `sendFrom` with a
 * stand-in route, as eve's receiving channel does; undefined where the value is no door's turn.
 */
export async function turnOf(
  turn: DoorTurn | undefined
): Promise<TurnRead | undefined> {
  if (turn === undefined) return undefined;
  let read: TurnRead | undefined;
  const source = sourceStandIn({
    send: (message, options) => {
      read = {
        message,
        text: textOfMessage(message),
        context: z.array(z.string()).parse(options.context ?? []),
        contextFrozen:
          options.context === undefined || Object.isFrozen(options.context),
      };
      return Promise.resolve(deliveryStandIn());
    },
  });
  await sendFrom(source, turn, { auth: null });
  return read;
}

/** A cross-channel send's target, as a test reads it: the turn it carried, and its ids and flags. */
const targetSchema = z
  .object({ carried: carriedTurn })
  .catchall(z.union([z.string(), z.number(), z.boolean()]));

/** One send through a stand-in `to`: its target as written (the carried turn apart), and that turn. */
export interface TargetSend {
  readonly channel: Parameters<ScheduleToFn>[0];
  readonly target: Readonly<Record<string, string | number | boolean>>;
  readonly turn: TurnRead | undefined;
  readonly message: Parameters<EveTargetSinks["send"]>[0];
  readonly options: Parameters<EveTargetSinks["send"]>[1];
}

/**
 * A stand-in for eve's `to(channel, target)`: each send recorded with its target as its caller
 * wrote it, the turn it carried (`carried`, the door's) read apart as words, and eve's own message,
 * which the door leaves empty; `reply` answers each as eve would.
 */
export function toStandIn(
  reply: (sent: TargetSend) => Delivery | Promise<Delivery> = () =>
    deliveryStandIn()
) {
  const sends: TargetSend[] = [];
  const send = vi.fn<(sent: TargetSend) => Promise<Delivery>>(async (sent) =>
    reply(sent)
  );
  const to = vi.fn<ScheduleToFn>((channel, target) => ({
    send: targetSink(async (message, options) => {
      const { carried, ...written } = targetSchema.parse(target);
      const sent: TargetSend = {
        channel,
        target: written,
        turn: await turnOf(carried),
        message,
        options,
      };
      sends.push(sent);
      return send(sent);
    }),
  }));
  return { to, send, sends };
}
