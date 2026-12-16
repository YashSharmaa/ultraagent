/**
 * Test-only pieces for a simulated call: a call agent standing in at the voice seam, a WebSocket
 * the fakes write to, a SIP leg carrying 20 ms mu-law RTP payloads, and a tone to send.
 */
import { callOpening } from "@core/calls/rules";
import { chunkPcm, muLawDecode, muLawEncode } from "@core/ports/call-media";
import type {
  AudioFrame,
  MediaSocket,
  VoiceSeam,
} from "@core/ports/call-media";

export const opening = callOpening({
  agentName: "Ava",
  onBehalfOf: "Sam Lee",
});

export function tone(
  samples: number,
  rate: number,
  hz = 440,
  amplitude = 8000
) {
  return Int16Array.from({ length: samples }, (_, index) =>
    Math.round(amplitude * Math.sin((2 * Math.PI * hz * index) / rate))
  );
}

export function concat(frames: readonly Int16Array[]) {
  const total = frames.reduce((sum, frame) => sum + frame.length, 0);
  const out = new Int16Array(total);
  let offset = 0;
  for (const frame of frames) {
    out.set(frame, offset);
    offset += frame.length;
  }
  return out;
}

/** The largest difference between two signals, over the shorter one. */
export function maxError(left: Int16Array, right: Int16Array) {
  let worst = 0;
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    worst = Math.max(worst, Math.abs((left[index] ?? 0) - (right[index] ?? 0)));
  }
  return worst;
}

/** The call agent: says the opening as soon as the stream opens, and keeps what it heard. */
export class FakeCallAgent implements VoiceSeam {
  readonly calls: {
    provider: string;
    providerCallId: string;
    sampleRate: number;
    said: string[];
    heard: AudioFrame[];
    keys: string[];
    ended?: string;
    hangUp: () => void;
  }[] = [];

  open(call: Parameters<VoiceSeam["open"]>[0]) {
    const heard: AudioFrame[] = [];
    const keys: string[] = [];
    const record: FakeCallAgent["calls"][number] = {
      provider: call.provider,
      providerCallId: call.providerCallId,
      sampleRate: call.sampleRate,
      said: [opening],
      heard,
      keys,
      hangUp: call.hangUp,
    };
    this.calls.push(record);
    // Text to speech stands in as 300 ms of a 300 Hz tone, the opening's audio.
    call.speak({
      pcm16: tone((call.sampleRate * 3) / 10, call.sampleRate, 300),
      sampleRate: call.sampleRate,
    });
    return {
      hear(frame: AudioFrame) {
        record.heard.push(frame);
      },
      key(digit: string) {
        record.keys.push(digit);
      },
      end(reason: string) {
        record.ended ??= reason;
      },
    };
  }

  only() {
    const [call, extra] = this.calls;
    if (call === undefined || extra !== undefined) {
      throw new Error(`Expected one call, saw ${String(this.calls.length)}.`);
    }
    return call;
  }
}

export class FakeSocket implements MediaSocket {
  readonly texts: string[] = [];
  readonly binaries: Uint8Array[] = [];
  closed = false;
  sendText(text: string) {
    if (this.closed) throw new Error("Sent on a closed socket.");
    this.texts.push(text);
  }
  sendBinary(bytes: Uint8Array) {
    if (this.closed) throw new Error("Sent on a closed socket.");
    this.binaries.push(bytes);
  }
  close() {
    this.closed = true;
  }
}

/**
 * The provider's SIP leg to the call agent: RTP payloads of 20 ms mu-law at 8 kHz each way,
 * and a BYE from either side.
 */
export function sipLeg(
  agent: VoiceSeam,
  provider: string,
  providerCallId: string
) {
  const toCallee: Uint8Array[] = [];
  let up = true;
  let byeFromAgent = false;
  const session = agent.open({
    provider,
    providerCallId,
    sampleRate: 8000,
    speak(frame) {
      for (const chunk of chunkPcm(frame.pcm16, 160)) {
        toCallee.push(muLawEncode(chunk));
      }
    },
    hangUp() {
      byeFromAgent = true;
      up = false;
      // Called only once the call is up, after `session` exists.
      session.end("local_hangup");
    },
  });
  return {
    sendFromCallee(pcm16: Int16Array) {
      for (const chunk of chunkPcm(pcm16, 160)) {
        if (!up) return;
        session.hear({
          pcm16: muLawDecode(muLawEncode(chunk)),
          sampleRate: 8000,
        });
      }
    },
    heardByCallee() {
      return concat(toCallee.map((payload) => muLawDecode(payload)));
    },
    /** The provider tore the call down and sent BYE to the agent. */
    bye() {
      if (!up) return;
      up = false;
      session.end("remote_hangup");
    },
    get up() {
      return up;
    },
    get byeFromAgent() {
      return byeFromAgent;
    },
  };
}
