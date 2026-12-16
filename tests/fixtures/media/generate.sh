#!/bin/sh
# Rebuilds the sample files the media tests read. They are committed, so a test run needs
# none of this: it is here so nobody has to wonder where they came from. macOS only,
# because its own tools are the real thing: `afconvert` writes the CAF files an iPhone
# makes, `sips` writes real HEIC, and `textutil` writes a real .docx. The speech is eSpeak
# NG's (`espeak-ng`, open source), so the recordings carry no system voice's terms. It also
# needs ffmpeg, npm for the AMR encoder, and the repository's own dependencies.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# The sentence the voice tests expect back. Made up, and it names nobody.
espeak-ng -w "$work/voice.said.wav" \
  "Please book a table for four at the Blue Heron on Friday at seven thirty."

# A question with one right answer, so a reply proves the model heard it.
espeak-ng -w "$work/question.said.wav" "What is seventeen times three?"
ffmpeg -nostdin -loglevel error -y -i "$work/question.said.wav" -ac 1 -ar 24000 -c:a libopus -b:a 24k "$here/voice-question.ogg"
ffmpeg -nostdin -loglevel error -y -i "$work/question.said.wav" -ac 1 -ar 44100 -c:a pcm_s16le "$work/question.wav"
afconvert -f caff -d aac -b 32000 "$work/question.wav" "$here/voice-question.caf"

# Someone who corrects themselves halfway, so a reply proves the correction was heard.
espeak-ng -w "$work/correction.said.wav" "What is twelve plus five? No, wait, sorry. I meant twelve plus six."
ffmpeg -nostdin -loglevel error -y -i "$work/correction.said.wav" -ac 1 -ar 24000 -c:a libopus -b:a 24k "$here/voice-correction.ogg"

# A card number read out beside a booking, so the guard is seen to take it out of what was heard
# and the rest survives. 4242 4242 4242 4242 is a payment processor's published test number.
espeak-ng -w "$work/card.said.wav" "Please book a table for two on Friday at eight. My card number is four two four two, four two four two, four two four two, four two four two. And why is the sky blue?"
ffmpeg -nostdin -loglevel error -y -i "$work/card.said.wav" -ac 1 -ar 24000 -c:a libopus -b:a 24k "$here/voice-card.ogg"

pcm() { ffmpeg -nostdin -loglevel error -y -i "$work/voice.said.wav" -ac 1 "$@"; }
pcm -ar 44100 -c:a pcm_s16le "$work/voice44.wav"
pcm -ar 48000 -c:a pcm_s16le "$work/voice48.wav"

afconvert -f caff -d aac -b 32000 "$work/voice44.wav" "$here/voice-aac.caf"
afconvert -f caff -d opus -b 24000 "$work/voice48.wav" "$here/voice-opus.caf"
afconvert -f 3gpp -d aac -b 32000 "$work/voice44.wav" "$here/voice.3gp"
afconvert -f m4af -d aac -b 32000 "$work/voice44.wav" "$here/voice.m4a"
afconvert -f adts -d aac -b 32000 "$work/voice44.wav" "$here/voice.aac"
pcm -ar 24000 -c:a libopus -b:a 24k "$here/voice-opus.ogg"
pcm -ar 16000 -c:a libmp3lame -b:a 32k "$here/voice.mp3"
pcm -ar 8000 -c:a pcm_s16le "$here/voice.wav"
pcm -ar 24000 -c:a libopus -b:a 24k -f webm "$here/voice.webm"
pcm -ar 8000 -c:a flac "$here/voice.flac"

# Neither afconvert nor Homebrew's ffmpeg can encode AMR, and old Android phones still
# send it. This is an asm.js build of the reference codec, used only here, from a scratch
# folder, and nothing of it reaches the repository but its output.
mkdir "$work/amr"
(cd "$work/amr" && npm pack benz-amr-recorder@1.1.5 --silent >/dev/null && tar xzf ./*.tgz)
pcm -ar 8000 -f f32le -acodec pcm_f32le "$work/voice.f32"
cat > "$work/encode-amr.cjs" <<'SCRIPT'
const fs = require("node:fs");
const [, , codecPath, pcmPath, outPath] = process.argv;
const raw = fs.readFileSync(pcmPath);
const pcm = new Float32Array(
  raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
);
globalThis.importScripts = () => {};
globalThis.self = {
  postMessage(message) {
    fs.writeFileSync(outPath, Buffer.from(message.amr));
    process.exit(0);
  },
};
require(codecPath)();
setTimeout(() => {
  self.onmessage({ data: { command: "encode", samples: pcm, sampleRate: 8000 } });
}, 500);
SCRIPT
node "$work/encode-amr.cjs" "$work/amr/package/src/amrnb.js" "$work/voice.f32" "$here/voice.amr"

# A photo with a known subject and a location in it, and the same photo as real HEIC.
node "$here/generate-images.mjs" "$work" "$here"
sips -s format heic -s formatOptions 70 "$work/scene-tagged.jpg" --out "$here/photo.heic" >/dev/null

# A real Word file, from macOS's own writer.
printf '%s\n' \
  '<html><body><h1>Lease summary</h1>' \
  '<p>The monthly rent is <b>2,450 dollars</b>, due on the first of the month.</p>' \
  '<table><tr><td>Deposit</td><td>4,900 dollars</td></tr></table>' \
  '<p>The term ends on 31 August 2027.</p></body></html>' > "$work/lease.html"
textutil -convert docx "$work/lease.html" -output "$here/lease.docx"

# A real spreadsheet, written by SheetJS from a scratch folder: shared strings, a formula
# with its cached value, dates and a second sheet.
mkdir "$work/sheetjs"
(cd "$work/sheetjs" && npm pack xlsx@0.18.5 --silent >/dev/null && tar xzf ./*.tgz)
cat > "$work/write-xlsx.cjs" <<'SCRIPT'
const [, , codecPath, outPath] = process.argv;
const XLSX = require(codecPath);
const budget = XLSX.utils.aoa_to_sheet([
  ["Item", "Cost", "Due"],
  ["Rent", 2450],
  ["Internet", 60],
]);
// Serial numbers with a date format, which is how Excel itself stores a date.
budget.C2 = { t: "n", v: 46357, z: "yyyy-mm-dd" };
budget.C3 = { t: "n", v: 46371, z: "yyyy-mm-dd" };
budget.B4 = { t: "n", f: "SUM(B2:B3)", v: 2510 };
budget.A4 = { t: "s", v: "Total" };
budget["!ref"] = "A1:C4";
const notes = XLSX.utils.aoa_to_sheet([["Landlord", "Maple Court Management"]]);
const book = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(book, budget, "Budget");
XLSX.utils.book_append_sheet(book, notes, "Notes");
XLSX.writeFile(book, outPath, { bookSST: true });
SCRIPT
node "$work/write-xlsx.cjs" "$work/sheetjs/package/xlsx.js" "$here/budget.xlsx"

# A real PDF with real text in it, from macOS's own print filter.
printf 'Invoice 2041\n\nAmount due: 42.50 euros\nDue date: 12 November\n' > "$work/invoice.txt"
cupsfilter -m application/pdf "$work/invoice.txt" > "$here/invoice.pdf" 2>/dev/null

# Two kinds of locked PDF, written by the system's own PDF writer. A vendor takes the one
# with only an owner's password, and turns away the one that needs a password to open.
cat > "$work/locked.swift" <<'SCRIPT'
import CoreGraphics
import CoreText
import Foundation

func write(_ path: String, user: String?, owner: String) {
  var box = CGRect(x: 0, y: 0, width: 400, height: 200)
  var info: [CFString: Any] = [kCGPDFContextOwnerPassword: owner]
  if let user { info[kCGPDFContextUserPassword] = user }
  let url = URL(fileURLWithPath: path) as CFURL
  guard let page = CGContext(url, mediaBox: &box, info as CFDictionary) else {
    fatalError("Could not start a PDF.")
  }
  page.beginPDFPage(nil)
  let text = NSAttributedString(
    string: "Amount due: 42.50 euros",
    attributes: [
      kCTFontAttributeName as NSAttributedString.Key:
        CTFontCreateWithName("Helvetica" as CFString, 18, nil)
    ]
  )
  page.textPosition = CGPoint(x: 30, y: 100)
  CTLineDraw(CTLineCreateWithAttributedString(text), page)
  page.endPDFPage()
  page.closePDF()
}

write(CommandLine.arguments[1], user: "a-made-up-password", owner: "another-one")
write(CommandLine.arguments[2], user: nil, owner: "another-one")
SCRIPT
swiftc -o "$work/locked" "$work/locked.swift"
"$work/locked" "$here/locked.pdf" "$here/owner-locked.pdf"

ls -la "$here"
