/**
 * The prompt registry's ledger at the model's door (registry batch 7b, design 3.6, decision
 * PRG246). The door puts the digest of each paragraph it hands a session on the ledger, and the
 * route model works out the same digest of each user-role text on a call, so the gate can count a
 * text that never came through the door: one a forged type carried (an array widened, a type
 * predicate), which no type check and no lint can see. A digest, never the words: since the fix
 * round's cold check (decision PRG266) HMAC-SHA-256 under the ledger's own key, made from
 * `SESSION_WORDS_KEY` alone (the convergence cold check, H7: no other key, the subject key a
 * host carries from development among them), which lives in neither the database nor
 * the config, so a row holds no unkeyed hash of a person's paragraph that a guess at their words
 * could be checked against. Written here since core may hold no Node builtin, so the door and the route work it out
 * the same way; the key is handed in, never read here.
 */

/** What every ledger digest looks like: `swk-` and 64 lower-case hex, keyed (PRG266). */
export const sessionWordsDigestForm = /^swk-[0-9a-f]{64}$/u;

/** SHA-256's round constants (FIPS 180-4, 4.2.2). */
const rounds: readonly number[] = [
  0x42_8a_2f_98, 0x71_37_44_91, 0xb5_c0_fb_cf, 0xe9_b5_db_a5, 0x39_56_c2_5b,
  0x59_f1_11_f1, 0x92_3f_82_a4, 0xab_1c_5e_d5, 0xd8_07_aa_98, 0x12_83_5b_01,
  0x24_31_85_be, 0x55_0c_7d_c3, 0x72_be_5d_74, 0x80_de_b1_fe, 0x9b_dc_06_a7,
  0xc1_9b_f1_74, 0xe4_9b_69_c1, 0xef_be_47_86, 0x0f_c1_9d_c6, 0x24_0c_a1_cc,
  0x2d_e9_2c_6f, 0x4a_74_84_aa, 0x5c_b0_a9_dc, 0x76_f9_88_da, 0x98_3e_51_52,
  0xa8_31_c6_6d, 0xb0_03_27_c8, 0xbf_59_7f_c7, 0xc6_e0_0b_f3, 0xd5_a7_91_47,
  0x06_ca_63_51, 0x14_29_29_67, 0x27_b7_0a_85, 0x2e_1b_21_38, 0x4d_2c_6d_fc,
  0x53_38_0d_13, 0x65_0a_73_54, 0x76_6a_0a_bb, 0x81_c2_c9_2e, 0x92_72_2c_85,
  0xa2_bf_e8_a1, 0xa8_1a_66_4b, 0xc2_4b_8b_70, 0xc7_6c_51_a3, 0xd1_92_e8_19,
  0xd6_99_06_24, 0xf4_0e_35_85, 0x10_6a_a0_70, 0x19_a4_c1_16, 0x1e_37_6c_08,
  0x27_48_77_4c, 0x34_b0_bc_b5, 0x39_1c_0c_b3, 0x4e_d8_aa_4a, 0x5b_9c_ca_4f,
  0x68_2e_6f_f3, 0x74_8f_82_ee, 0x78_a5_63_6f, 0x84_c8_78_14, 0x8c_c7_02_08,
  0x90_be_ff_fa, 0xa4_50_6c_eb, 0xbe_f9_a3_f7, 0xc6_71_78_f2,
];

/** SHA-256's first hash value (FIPS 180-4, 5.3.3). */
const start: readonly number[] = [
  0x6a_09_e6_67, 0xbb_67_ae_85, 0x3c_6e_f3_72, 0xa5_4f_f5_3a, 0x51_0e_52_7f,
  0x9b_05_68_8c, 0x1f_83_d9_ab, 0x5b_e0_cd_19,
];

function rotate(word: number, by: number) {
  return (word >>> by) | (word << (32 - by));
}

/** The message padded to whole 64-byte blocks, its bit length last (FIPS 180-4, 5.1.1). */
function padded(bytes: Uint8Array) {
  const length = Math.ceil((bytes.length + 9) / 64) * 64;
  const out = new Uint8Array(length);
  out.set(bytes);
  out[bytes.length] = 0x80;
  const view = new DataView(out.buffer);
  const bits = bytes.length * 8;
  view.setUint32(length - 8, Math.floor(bits / 0x1_00_00_00_00));
  view.setUint32(length - 4, bits >>> 0);
  return view;
}

/** SHA-256 of `bytes`, as its 32 bytes. */
function sha256(bytes: Uint8Array): Uint8Array {
  const view = padded(bytes);
  const hash = Uint32Array.from(start);
  const schedule = new Uint32Array(64);
  for (let block = 0; block < view.byteLength; block += 64) {
    for (let index = 0; index < 16; index += 1) {
      schedule[index] = view.getUint32(block + index * 4);
    }
    for (let index = 16; index < 64; index += 1) {
      const early = schedule[index - 15] ?? 0;
      const late = schedule[index - 2] ?? 0;
      const small0 = rotate(early, 7) ^ rotate(early, 18) ^ (early >>> 3);
      const small1 = rotate(late, 17) ^ rotate(late, 19) ^ (late >>> 10);
      schedule[index] =
        ((schedule[index - 16] ?? 0) +
          small0 +
          (schedule[index - 7] ?? 0) +
          small1) >>>
        0;
    }
    let [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0] = hash;
    for (let index = 0; index < 64; index += 1) {
      const big1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
      const choice = (e & f) ^ (~e & g);
      const first =
        (h + big1 + choice + (rounds[index] ?? 0) + (schedule[index] ?? 0)) >>>
        0;
      const big0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const second = (big0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + first) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (first + second) >>> 0;
    }
    const added = [a, b, c, d, e, f, g, h];
    for (let index = 0; index < 8; index += 1) {
      hash[index] = ((hash[index] ?? 0) + (added[index] ?? 0)) >>> 0;
    }
  }
  const out = new Uint8Array(32);
  const written = new DataView(out.buffer);
  for (let index = 0; index < 8; index += 1) {
    written.setUint32(index * 4, hash[index] ?? 0);
  }
  return out;
}

/** Bytes as lower-case hex. */
function hexOf(bytes: Uint8Array) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** SHA-256's block, which HMAC pads its key to (RFC 2104). */
const blockBytes = 64;

/** HMAC-SHA-256 of `message` under `key` (RFC 2104; FIPS 198-1), as 64 lower-case hex. */
export function hmacSha256Hex(key: Uint8Array, message: Uint8Array) {
  const fitted = key.length > blockBytes ? sha256(key) : key;
  const inner = new Uint8Array(blockBytes + message.length);
  const outer = new Uint8Array(blockBytes + 32);
  for (let index = 0; index < blockBytes; index += 1) {
    const byte = fitted[index] ?? 0;
    inner[index] = byte ^ 0x36;
    outer[index] = byte ^ 0x5c;
  }
  inner.set(message, blockBytes);
  outer.set(sha256(inner), blockBytes);
  return hexOf(sha256(outer));
}

/** The ledger's key, as the composition and the door hand it in: at least 32 bytes. */
function checkedKey(key: Uint8Array) {
  if (key.length < 32) {
    throw new TypeError("The ledger's key is at least 32 bytes.");
  }
  return key;
}

/**
 * The ledger's digest of one text a session is handed: HMAC-SHA-256 under the ledger's key over the
 * words' UTF-8, `swk-` and 64 hex (PRG266). The same words under the same key always give the same
 * digest, and the digest gives back no word, nor lets one be checked, without the key.
 */
export function sessionWordsDigest(key: Uint8Array, words: string) {
  return `swk-${hmacSha256Hex(checkedKey(key), new TextEncoder().encode(words))}`;
}

/** A blank line, white space and all, between two paragraphs. */
const blankLine = /\n\s*\n/u;

/**
 * The paragraphs a text a session is handed is read by (registry batch 7b's cold check, decision
 * PRG257): its words split at each blank line, each trimmed, none empty. eve joins two string
 * messages one turn takes at once with a blank line (`appendMessage`: a steer while a worker is busy,
 * a person's burst), so a digest of the whole text would miss such a turn; paragraph by paragraph,
 * the door's words and the turn eve built of them read the same, and a paragraph the door never
 * handed is one a forged type carried. The door and the route model each read a text by this.
 */
export function sessionParagraphs(words: string): readonly string[] {
  return words
    .split(blankLine)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== "");
}

/** Each paragraph's digest, once: what the door puts on the ledger, and what the route reads. */
export function sessionParagraphDigests(
  key: Uint8Array,
  words: string
): readonly string[] {
  return [
    ...new Set(
      sessionParagraphs(words).map((paragraph) =>
        sessionWordsDigest(key, paragraph)
      )
    ),
  ];
}
