/**
 * The voice seam: where a phone call's audio meets the call agent (decision TLV3). A provider
 * that streams a call to a WebSocket of ours (Vonage, Bandwidth, Ozonetel) has a media bridge in
 * its adapter folder that turns its wire format into these frames and back; a provider that
 * hands the call over SIP or to a number reaches the call agent's own endpoint instead, and the
 * call agent is the seam there.
 *
 * The seam always speaks first, and what it says first is `callOpening`: an AI assistant,
 * calling for the person. Audio is 16-bit linear PCM, mono, at the rate the provider sends.
 *
 * Pure: G.711 mu-law and 16-bit little-endian packing are arithmetic.
 */

export interface AudioFrame {
  readonly pcm16: Int16Array;
  readonly sampleRate: number;
}

/** The call agent's side of one call. */
export interface CallMediaSession {
  /** Audio from the called party. */
  hear(frame: AudioFrame): void;
  /** A key the called party pressed. */
  key?(digit: string): void;
  /** The stream ended: the other side hung up, or we did. */
  end(reason: "remote_hangup" | "local_hangup" | "stream_closed"): void;
}

export interface VoiceSeam {
  /**
   * A call's stream has started. `speak` sends audio to the called party; `hangUp` asks the
   * provider, over the stream, to end the call.
   */
  open(call: {
    readonly provider: string;
    readonly providerCallId: string;
    readonly sampleRate: number;
    readonly speak: (frame: AudioFrame) => void;
    readonly hangUp: () => void;
  }): CallMediaSession;
}

/** The WebSocket the composition accepted for a provider's media stream. */
export interface MediaSocket {
  sendText(text: string): void;
  sendBinary(bytes: Uint8Array): void;
  close(): void;
}

/** One provider's media bridge for one accepted socket. */
export interface MediaStreamHandler {
  onText(text: string): void;
  onBinary(bytes: Uint8Array): void;
  onClose(): void;
}

export type MediaBridge = (
  socket: MediaSocket,
  seam: VoiceSeam
) => MediaStreamHandler;

// G.711 mu-law -------------------------------------------------------------------------------

const bias = 0x84;
const clip = 32_635;

export function muLawEncodeSample(sample: number) {
  let value = Math.max(-32_768, Math.min(32_767, Math.trunc(sample)));
  const sign = value < 0 ? 0x80 : 0;
  if (value < 0) value = -value;
  if (value > clip) value = clip;
  value += bias;
  let exponent = 7;
  for (let mask = 0x40_00; (value & mask) === 0 && exponent > 0; mask >>= 1) {
    exponent -= 1;
  }
  const mantissa = (value >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

export function muLawDecodeSample(byte: number) {
  const value = ~byte & 0xff;
  const sign = value & 0x80;
  const exponent = (value >> 4) & 0x07;
  const mantissa = value & 0x0f;
  const magnitude = (((mantissa << 3) + bias) << exponent) - bias;
  return sign === 0 ? magnitude : -magnitude;
}

export function muLawEncode(pcm16: Int16Array) {
  return Uint8Array.from(pcm16, muLawEncodeSample);
}

export function muLawDecode(bytes: Uint8Array) {
  return Int16Array.from(bytes, muLawDecodeSample);
}

// 16-bit little-endian -----------------------------------------------------------------------

export function pcm16ToBytes(pcm16: Int16Array) {
  const bytes = new Uint8Array(pcm16.length * 2);
  const view = new DataView(bytes.buffer);
  pcm16.forEach((sample, index) => {
    view.setInt16(index * 2, sample, true);
  });
  return bytes;
}

export function bytesToPcm16(bytes: Uint8Array) {
  const count = Math.floor(bytes.byteLength / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
  const out = new Int16Array(count);
  for (let index = 0; index < count; index += 1) {
    out[index] = view.getInt16(index * 2, true);
  }
  return out;
}

/** Splits audio into frames of `samples` each, padding the last with silence. */
export function chunkPcm(pcm16: Int16Array, samples: number) {
  const frames: Int16Array[] = [];
  for (let start = 0; start < pcm16.length; start += samples) {
    const frame = new Int16Array(samples);
    frame.set(pcm16.subarray(start, start + samples));
    frames.push(frame);
  }
  return frames;
}
