/**
 * A generated picture says so in a form software can read: IPTC's digital source type for media
 * made by a trained model, in the picture's own XMP, plus a plain text line. Several regimes read
 * this as the machine-readable mark they want (EU AI Act Art 50(2), Viet Nam's Decree 142, Korea's
 * Basic Act for what leaves the service, India's synthetic media rule), and it costs nothing to put
 * on every one. Whether it is enough anywhere is a reading for counsel. The visible half is the
 * caption it goes out with.
 *
 * Pure byte work on a PNG: the chunks go in after the header, and nothing in the pixels changes.
 * It sits on the image port itself, so a picture from any adapter is marked before anyone has it.
 */

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10] as const;

/** IPTC's code for media created by a trained algorithmic model. */
const trainedAlgorithmicMedia =
  "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia";

function crcTable() {
  return Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xed_b8_83_20 ^ (value >>> 1) : value >>> 1;
    }
    return value >>> 0;
  });
}

function crc32(bytes: Uint8Array, table: readonly number[]) {
  let crc = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    crc = (table[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

function u32(value: number) {
  return [
    (value >>> 24) & 255,
    (value >>> 16) & 255,
    (value >>> 8) & 255,
    value & 255,
  ];
}

function chunk(type: string, data: Uint8Array, table: readonly number[]) {
  const typed = new Uint8Array([...new TextEncoder().encode(type), ...data]);
  return new Uint8Array([
    ...u32(data.length),
    ...typed,
    ...u32(crc32(typed, table)),
  ]);
}

function latin1(text: string) {
  return Uint8Array.from(
    { length: text.length },
    (_, at) => text.charCodeAt(at) & 0xff
  );
}

function xmpPacket() {
  return [
    '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    `<rdf:Description rdf:about="" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" Iptc4xmpExt:DigitalSourceType="${trainedAlgorithmicMedia}"/>`,
    "</rdf:RDF></x:xmpmeta>",
    '<?xpacket end="r"?>',
  ].join("");
}

function isPng(bytes: Uint8Array) {
  return pngSignature.every((byte, index) => bytes[index] === byte);
}

/** The same picture, saying it was made by a model, and by what. Undefined for anything not a PNG. */
export function markAsGenerated(bytes: Uint8Array) {
  if (!isPng(bytes) || bytes.length < 33) return undefined;
  // The signature, then IHDR: 4 length, 4 type, 13 data, 4 crc.
  const headerEnd = 8 + 25;
  const table = crcTable();
  const encoder = new TextEncoder();
  const itxt = new Uint8Array([
    ...latin1("XML:com.adobe.xmp"),
    0,
    0,
    0,
    0,
    0,
    ...encoder.encode(xmpPacket()),
  ]);
  const text = new Uint8Array([
    ...latin1("Description"),
    0,
    ...latin1("AI-generated image."),
  ]);
  const inserted = [chunk("iTXt", itxt, table), chunk("tEXt", text, table)];
  const size = inserted.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(bytes.length + size);
  out.set(bytes.subarray(0, headerEnd), 0);
  let at = headerEnd;
  for (const part of inserted) {
    out.set(part, at);
    at += part.length;
  }
  out.set(bytes.subarray(headerEnd), at);
  return out;
}

/** Whether a PNG carries our mark. For a check, and for anyone asking later. */
export function carriesGeneratedMark(bytes: Uint8Array) {
  if (!isPng(bytes)) return false;
  const text = new TextDecoder("latin1").decode(bytes.subarray(0, 8192));
  return text.includes(trainedAlgorithmicMedia);
}
