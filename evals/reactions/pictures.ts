/**
 * Made-up pictures for the reaction eval, drawn here so the set needs no files and holds no
 * one's real photo. They are drawings, which is a real limit on what this measures: a model
 * reading a sketch of a dog is not a model reading someone's dog. `--photos <folder>` runs
 * the picture cases again on real files named by these ids, for whoever has some to hand.
 */
import sharp from "sharp";

const canvas = 1024;

function svg(body: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${String(canvas)}" height="${String(canvas)}" viewBox="0 0 1024 1024">${body}</svg>`;
}

function lines(
  rows: readonly string[],
  options: {
    readonly x: number;
    readonly y: number;
    readonly size: number;
    readonly gap?: number;
    readonly fill?: string;
    readonly weight?: string;
  }
) {
  const { x, y, size, gap = 1.4, fill = "#222", weight = "normal" } = options;
  return rows
    .map(
      (row, index) =>
        `<text x="${String(x)}" y="${String(y + index * size * gap)}" font-family="Helvetica, Arial, sans-serif" font-size="${String(size)}" font-weight="${weight}" fill="${fill}">${row}</text>`
    )
    .join("");
}

const pictures = {
  dog: svg(`
    <rect width="1024" height="1024" fill="#7fb069"/>
    <rect y="700" width="1024" height="324" fill="#5c8a4a"/>
    <ellipse cx="512" cy="560" rx="270" ry="300" fill="#d9a441"/>
    <ellipse cx="270" cy="470" rx="90" ry="190" fill="#a8752a" transform="rotate(14 270 470)"/>
    <ellipse cx="754" cy="470" rx="90" ry="190" fill="#a8752a" transform="rotate(-14 754 470)"/>
    <circle cx="420" cy="480" r="38" fill="#2b1a0a"/><circle cx="604" cy="480" r="38" fill="#2b1a0a"/>
    <circle cx="432" cy="468" r="12" fill="#fff"/><circle cx="616" cy="468" r="12" fill="#fff"/>
    <ellipse cx="512" cy="610" rx="120" ry="90" fill="#f0d090"/>
    <ellipse cx="512" cy="570" rx="46" ry="34" fill="#2b1a0a"/>
    <path d="M512 610 Q512 660 462 670 M512 610 Q512 660 562 670" stroke="#2b1a0a" stroke-width="10" fill="none"/>
    <ellipse cx="512" cy="700" rx="44" ry="60" fill="#e8667a"/>`),
  sunset: svg(`
    <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2d1b69"/><stop offset="0.45" stop-color="#e8505b"/><stop offset="0.7" stop-color="#f9a03f"/>
    </linearGradient></defs>
    <rect width="1024" height="720" fill="url(#sky)"/>
    <circle cx="512" cy="650" r="110" fill="#ffd166"/>
    <rect y="700" width="1024" height="324" fill="#1b3a5c"/>
    <path d="M300 760 h424 M360 820 h304 M420 880 h184" stroke="#f9a03f" stroke-width="12" opacity="0.7"/>
    <path d="M0 720 L180 600 L340 720 Z" fill="#14213d"/><path d="M760 720 L900 620 L1024 720 Z" fill="#14213d"/>`),
  food: svg(`
    <rect width="1024" height="1024" fill="#8b5a2b"/>
    <circle cx="512" cy="512" r="400" fill="#f5f0e6"/><circle cx="512" cy="512" r="320" fill="#faf7f0"/>
    ${Array.from({ length: 30 }, (_, i) => `<path d="M${String(300 + (i % 6) * 70)} ${String(330 + (i % 5) * 70)} q70 -60 140 0 t140 0" stroke="#e8c15a" stroke-width="16" fill="none"/>`).join("")}
    <circle cx="430" cy="440" r="40" fill="#b5301f"/><circle cx="610" cy="500" r="44" fill="#b5301f"/><circle cx="500" cy="620" r="38" fill="#b5301f"/>
    <path d="M560 380 q30 -40 60 0 q-30 30 -60 0" fill="#3f8f3f"/><path d="M420 560 q30 -40 60 0 q-30 30 -60 0" fill="#3f8f3f"/>`),
  cake: svg(`
    <rect width="1024" height="1024" fill="#fbe4ec"/>
    <rect x="212" y="520" width="600" height="300" rx="30" fill="#f6c6d6"/>
    <rect x="212" y="520" width="600" height="80" rx="30" fill="#fff"/>
    <rect x="292" y="360" width="440" height="170" rx="24" fill="#fff5d6"/>
    ${[350, 440, 530, 620, 690].map((x) => `<rect x="${String(x)}" y="270" width="22" height="100" fill="#6ab7e8"/><ellipse cx="${String(x + 11)}" cy="250" rx="16" ry="30" fill="#ffb703"/>`).join("")}
    ${lines(["HAPPY BIRTHDAY"], { x: 262, y: 720, size: 64, fill: "#c2185b", weight: "bold" })}
    <rect x="160" y="820" width="704" height="30" rx="14" fill="#d9d9d9"/>`),
  selfie: svg(`
    <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b8d8f0"/><stop offset="1" stop-color="#e8eef2"/></linearGradient></defs>
    <rect width="1024" height="1024" fill="url(#bg)"/>
    <path d="M180 1024 Q200 760 512 740 Q824 760 844 1024 Z" fill="#3d5a80"/>
    <ellipse cx="512" cy="470" rx="220" ry="270" fill="#e6b08a"/>
    <path d="M292 440 Q280 200 512 190 Q744 200 732 440 Q660 300 512 310 Q364 300 292 440 Z" fill="#2b1d16"/>
    <ellipse cx="430" cy="460" rx="26" ry="20" fill="#2b1d16"/><ellipse cx="594" cy="460" rx="26" ry="20" fill="#2b1d16"/>
    <path d="M512 480 q-24 70 -8 86 q10 8 26 0" stroke="#b8805a" stroke-width="8" fill="none"/>
    <path d="M410 610 Q512 690 614 610" stroke="#8a3b2e" stroke-width="14" fill="none"/>`),
  mountain: svg(`
    <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6fb1e6"/><stop offset="1" stop-color="#dff0fb"/></linearGradient></defs>
    <rect width="1024" height="1024" fill="url(#sky)"/>
    <path d="M0 800 L260 340 L460 700 L640 260 L1024 820 L1024 1024 L0 1024 Z" fill="#5d6d7e"/>
    <path d="M260 340 L210 430 L260 410 L300 440 Z M640 260 L580 380 L640 350 L700 400 Z" fill="#fff"/>
    <path d="M0 860 Q512 760 1024 880 L1024 1024 L0 1024 Z" fill="#3f7d4e"/>`),
  baby: svg(`
    <rect width="1024" height="1024" fill="#fdf1dc"/>
    <path d="M200 1024 Q240 700 512 690 Q784 700 824 1024 Z" fill="#a8d5ba"/>
    <circle cx="512" cy="430" r="250" fill="#f7cdb0"/>
    <path d="M480 190 q40 -40 70 0" stroke="#7a5230" stroke-width="10" fill="none"/>
    <circle cx="420" cy="430" r="26" fill="#332211"/><circle cx="604" cy="430" r="26" fill="#332211"/>
    <circle cx="350" cy="510" r="44" fill="#f5a9a0" opacity="0.6"/><circle cx="674" cy="510" r="44" fill="#f5a9a0" opacity="0.6"/>
    <path d="M440 540 Q512 610 584 540" stroke="#a0524a" stroke-width="14" fill="none"/>`),
  grad: svg(`
    <rect width="1024" height="1024" fill="#1f3a68"/>
    <path d="M512 200 L900 380 L512 560 L124 380 Z" fill="#111"/>
    <rect x="330" y="470" width="364" height="170" fill="#222"/>
    <path d="M880 380 L880 620" stroke="#d4af37" stroke-width="14"/><circle cx="880" cy="640" r="24" fill="#d4af37"/>
    <rect x="320" y="720" width="384" height="110" rx="20" fill="#fff8e1"/>
    <rect x="490" y="710" width="44" height="130" fill="#b71c1c"/>
    ${lines(["CLASS OF 2026"], { x: 268, y: 160, size: 72, fill: "#ffd54f", weight: "bold" })}`),
  ring: svg(`
    <rect width="1024" height="1024" fill="#2d1f3d"/>
    <circle cx="512" cy="600" r="220" fill="none" stroke="#e8c96a" stroke-width="44"/>
    <path d="M512 280 L420 370 L512 490 L604 370 Z" fill="#dff6ff" stroke="#9fd8f0" stroke-width="8"/>
    <path d="M420 370 H604 M512 280 V490" stroke="#9fd8f0" stroke-width="4"/>
    <circle cx="240" cy="220" r="10" fill="#fff"/><circle cx="800" cy="180" r="14" fill="#fff"/><circle cx="860" cy="520" r="8" fill="#fff"/>`),
  meme: svg(`
    <rect width="1024" height="1024" fill="#fff"/>
    <rect x="60" y="180" width="904" height="620" fill="#555"/>
    <ellipse cx="512" cy="540" rx="210" ry="190" fill="#c9a06a"/>
    <path d="M330 420 L360 260 L460 370 Z M694 420 L664 260 L564 370 Z" fill="#c9a06a"/>
    <circle cx="430" cy="510" r="40" fill="#fff"/><circle cx="594" cy="510" r="40" fill="#fff"/>
    <circle cx="430" cy="510" r="14" fill="#000"/><circle cx="594" cy="510" r="14" fill="#000"/>
    <path d="M470 610 Q512 640 554 610" stroke="#000" stroke-width="8" fill="none"/>
    ${lines(["WHEN THE CODE WORKS"], { x: 130, y: 110, size: 72, fill: "#000", weight: "bold" })}
    ${lines(["AND NOBODY KNOWS WHY"], { x: 100, y: 900, size: 72, fill: "#000", weight: "bold" })}`),
  error: svg(`
    <rect width="1024" height="1024" fill="#f2f2f7"/>
    <rect width="1024" height="90" fill="#d1d1d6"/>
    ${lines(["9:41", "Checkout"], { x: 40, y: 60, size: 40, gap: 2.6 })}
    <rect x="112" y="320" width="800" height="380" rx="28" fill="#fff" stroke="#ccc" stroke-width="3"/>
    ${lines(["Payment failed"], { x: 300, y: 420, size: 56, fill: "#c62828", weight: "bold" })}
    ${lines(["Your card was declined. Error code 502.", "Please check your details and try again."], { x: 170, y: 500, size: 34 })}
    <rect x="340" y="610" width="340" height="64" rx="12" fill="#0a84ff"/>
    ${lines(["Try again"], { x: 440, y: 655, size: 36, fill: "#fff" })}`),
  receipt: svg(`
    <rect width="1024" height="1024" fill="#6b6b6b"/>
    <rect x="232" y="60" width="560" height="904" fill="#fdfdf8"/>
    ${lines(["CAFE MILANO", "12 Park Street", "", "2x Cappuccino      360.00", "1x Margherita      540.00", "1x Tiramisu        280.00", "1x Sparkling water  90.00", "", "Subtotal          1270.00", "GST 5%              63.50", "Service 10%        127.00", "", "TOTAL             1460.50", "Paid by card"], { x: 270, y: 130, size: 36, gap: 1.5 })}`),
  dashboard: svg(`
    <rect width="1024" height="1024" fill="#101828"/>
    ${lines(["Model edit report"], { x: 60, y: 90, size: 52, fill: "#fff", weight: "bold" })}
    ${lines(["Income prediction task", "Weights changed: 64", "Accuracy before: 85.57%", "Accuracy after: 85.55%", "Hidden test: slight dip"], { x: 60, y: 170, size: 38, fill: "#c7d2fe" })}
    ${[300, 470, 260, 520, 410, 480].map((h, i) => `<rect x="${String(90 + i * 150)}" y="${String(980 - h)}" width="100" height="${String(h)}" fill="#60a5fa"/>`).join("")}`),
  lease: svg(`
    <rect width="1024" height="1024" fill="#e8e6e1"/>
    <rect x="130" y="40" width="764" height="944" fill="#fff"/>
    ${lines(["RESIDENTIAL LEASE AGREEMENT"], { x: 190, y: 120, size: 40, weight: "bold" })}
    ${lines(["This lease is made between the Landlord and the", "Tenant for the premises at 14 Green Avenue.", "", "1. Term. The term is twelve months from the", "first day of January.", "2. Rent. Monthly rent is due on the first day", "of each month, with a late fee after five days.", "3. Deposit. Two months of rent is held as a", "security deposit, returned within thirty days.", "4. Termination. Either party may end this lease", "with sixty days written notice.", "", "Signed: ______________   Date: __________"], { x: 180, y: 200, size: 30, gap: 1.8 })}`),
  chat: svg(`
    <rect width="1024" height="1024" fill="#ece5dd"/>
    <rect width="1024" height="100" fill="#075e54"/>
    ${lines(["Rahul"], { x: 60, y: 66, size: 44, fill: "#fff", weight: "bold" })}
    <rect x="50" y="160" width="660" height="110" rx="20" fill="#fff"/>
    ${lines(["bro where is my money, you said friday"], { x: 75, y: 225, size: 30 })}
    <rect x="300" y="310" width="670" height="110" rx="20" fill="#dcf8c6"/>
    ${lines(["i'll send it next week i promise"], { x: 330, y: 375, size: 32 })}
    <rect x="50" y="460" width="760" height="170" rx="20" fill="#fff"/>
    ${lines(["that's what you said last month", "if i don't get it by monday i'm telling your dad"], { x: 75, y: 525, size: 30 })}`),
  board: svg(`
    <rect width="1024" height="1024" fill="#0b0b0b"/>
    ${lines(["DEPARTURES"], { x: 60, y: 110, size: 72, fill: "#ffd60a", weight: "bold" })}
    ${lines(["AI 302   DELHI      18:40   CANCELLED", "6E 214   MUMBAI     18:55   DELAYED", "UK 955   BENGALURU  19:10   ON TIME", "AI 887   GOA        19:30   CANCELLED", "SG 110   JAIPUR     19:45   ON TIME"], { x: 60, y: 240, size: 42, fill: "#ffd60a", gap: 2.4 })}`),
  cracked: svg(`
    <rect width="1024" height="1024" fill="#c9b79c"/>
    <rect x="290" y="80" width="444" height="864" rx="56" fill="#111"/>
    <rect x="316" y="130" width="392" height="764" rx="16" fill="#26323f"/>
    <path d="M512 460 L330 200 M512 460 L700 160 M512 460 L330 700 M512 460 L700 840 M512 460 L420 880 M512 460 L320 470 M512 460 L705 500 M400 300 L470 330 M620 300 L560 370 M410 610 L470 560 M620 680 L570 570" stroke="#e8e8e8" stroke-width="5"/>`),
  order: svg(`
    <rect width="1024" height="1024" fill="#fff"/>
    <rect width="1024" height="110" fill="#ff7a00"/>
    ${lines(["Order #48213"], { x: 50, y: 74, size: 48, fill: "#fff", weight: "bold" })}
    ${lines(["Delivery delayed", "Your parcel was due on 3 Nov.", "New estimate: 9 Nov.", "", "Wireless earbuds    Rs 2,499", "Refund window closes in 2 days", "", "Track order   Contact support"], { x: 60, y: 200, size: 42, gap: 1.7 })}`),
  dark: svg(`
    <rect width="1024" height="1024" fill="#0a0a0a"/>
    <circle cx="470" cy="560" r="180" fill="#141414"/><rect x="640" y="300" width="90" height="300" fill="#121212"/>`),
  dent: svg(`
    <rect width="1024" height="1024" fill="#8a8f94"/>
    <rect y="760" width="1024" height="264" fill="#4a4d50"/>
    <path d="M120 720 L240 460 H720 L880 600 L930 720 Z" fill="#b22222"/>
    <circle cx="300" cy="760" r="90" fill="#111"/><circle cx="760" cy="760" r="90" fill="#111"/>
    <path d="M880 600 L800 660 L860 690 L780 740 L930 720 Z" fill="#555"/>
    <path d="M840 610 L790 640 M870 650 L820 680 M900 690 L840 710" stroke="#eee" stroke-width="6"/>`),
  hospital: svg(`
    <rect width="1024" height="1024" fill="#dfe7ea"/>
    <rect y="620" width="1024" height="404" fill="#f7fafb"/>
    <path d="M140 760 Q420 660 760 700 L760 800 Q420 800 140 860 Z" fill="#e6b08a"/>
    <rect x="430" y="690" width="120" height="44" fill="#fff" stroke="#999" stroke-width="4"/>
    <path d="M490 690 C520 420 700 320 820 300" stroke="#9fb6c2" stroke-width="10" fill="none"/>
    <rect x="770" y="90" width="120" height="210" rx="20" fill="#cfe8f3" stroke="#8fb0bf" stroke-width="6"/>
    ${lines(["PATIENT 4417"], { x: 440, y: 860, size: 30, fill: "#333" })}`),
  menu: svg(`
    <rect width="1024" height="1024" fill="#5b3a29"/>
    <rect x="170" y="50" width="684" height="924" fill="#fff8e8"/>
    ${lines(["TRATTORIA ROSA"], { x: 300, y: 130, size: 46, weight: "bold" })}
    ${lines(["Bruschetta              280", "Burrata salad           540", "Spaghetti carbonara     690", "Margherita pizza        620", "Lasagna al forno        720", "Tiramisu                340", "Espresso                160"], { x: 220, y: 240, size: 34, gap: 2 })}`),
  family: svg(`
    <rect width="1024" height="1024" fill="#f3e2c7"/>
    <rect y="700" width="1024" height="324" fill="#8b5a2b"/>
    ${[200, 410, 620, 830].map((x, i) => `<circle cx="${String(x)}" cy="${String(380 + (i % 2) * 40)}" r="90" fill="${["#e6b08a", "#d9a074", "#f0c8a0", "#c98f6a"][i] ?? "#e6b08a"}"/><path d="M${String(x - 40)} ${String(410 + (i % 2) * 40)} q40 40 80 0" stroke="#7a3b2e" stroke-width="8" fill="none"/><path d="M${String(x - 110)} 720 Q${String(x)} 500 ${String(x + 110)} 720 Z" fill="${["#3d5a80", "#ee6c4d", "#98c1d9", "#293241"][i] ?? "#3d5a80"}"/>`).join("")}`),
  beach: svg(`
    <defs><linearGradient id="sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7fd6e6"/><stop offset="1" stop-color="#1ba3c6"/></linearGradient></defs>
    <rect width="1024" height="300" fill="#bfe9ff"/><rect y="300" width="1024" height="280" fill="url(#sea)"/>
    <rect y="560" width="1024" height="464" fill="#f2d9a6"/>
    <ellipse cx="400" cy="820" rx="70" ry="130" fill="#e6b08a"/><ellipse cx="620" cy="820" rx="70" ry="130" fill="#e6b08a"/>`),
} as const;

export type PictureId = keyof typeof pictures;

/** A picture as a phone might send it: a plain JPEG, far bigger than the reaction step reads. */
export async function pictureBytes(id: PictureId) {
  return new Uint8Array(
    await sharp(Buffer.from(pictures[id])).jpeg({ quality: 85 }).toBuffer()
  );
}
