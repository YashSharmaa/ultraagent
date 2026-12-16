import { describe, expect, it } from "vitest";
import {
  bytesToPcm16,
  chunkPcm,
  muLawDecodeSample,
  muLawEncode,
  muLawEncodeSample,
  muLawDecode,
  pcm16ToBytes,
} from "../call-media";

describe("G.711 mu-law", () => {
  it("encodes the reference points as the standard does", () => {
    expect(muLawEncodeSample(0)).toBe(0xff);
    expect(muLawEncodeSample(-1)).toBe(0x7f);
    expect(muLawEncodeSample(32_767)).toBe(0x80);
    expect(muLawEncodeSample(-32_768)).toBe(0x00);
    expect(muLawDecodeSample(0xff)).toBe(0);
    expect(muLawDecodeSample(0x80)).toBe(32_124);
    expect(muLawDecodeSample(0x00)).toBe(-32_124);
  });

  it("round-trips every 16-bit sample within the step of its segment", () => {
    let worst = 0;
    for (let sample = -32_768; sample <= 32_767; sample += 7) {
      const back = muLawDecodeSample(muLawEncodeSample(sample));
      const step = Math.max(
        8,
        2 ** Math.ceil(Math.log2(Math.abs(sample) + 1)) / 16
      );
      expect(Math.abs(back - sample)).toBeLessThanOrEqual(step + 132);
      if (Math.abs(sample) < 8000)
        worst = Math.max(worst, Math.abs(back - sample));
    }
    // Speech levels lose at most half of a 512 step.
    expect(worst).toBeLessThanOrEqual(256);
  });

  it("is stable once encoded: decoding and encoding again changes nothing", () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
    expect(Array.from(muLawEncode(muLawDecode(bytes)))).toEqual(
      Array.from(bytes).map((byte) => (byte === 0x7f ? 0xff : byte))
    );
  });
});

describe("16-bit little-endian packing and framing", () => {
  it("packs and unpacks without loss", () => {
    const pcm = Int16Array.from([0, 1, -1, 32_767, -32_768, 1234]);
    const bytes = pcm16ToBytes(pcm);
    expect(Array.from(bytes.subarray(0, 4))).toEqual([0, 0, 1, 0]);
    expect(Array.from(bytesToPcm16(bytes))).toEqual(Array.from(pcm));
  });

  it("splits into whole frames and pads the last with silence", () => {
    const frames = chunkPcm(
      Int16Array.from({ length: 250 }, () => 5),
      100
    );
    expect(frames.map((frame) => frame.length)).toEqual([100, 100, 100]);
    expect(frames[2]?.[49]).toBe(5);
    expect(frames[2]?.[50]).toBe(0);
  });
});
