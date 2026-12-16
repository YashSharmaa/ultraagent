/**
 * MY-03 on the real document adapter (decision MO6): "Invoice Northwind ₹45,000 for October
 * branding, 18% GST" made as a PDF from our own template, every figure read back from the file by
 * the adapter's reader (pdf.js, which had no part in writing it), and the UPI QR code taken back out
 * of the page's own drawing and read by our QR reader to the rail's exact link.
 */
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { createLocalDocumentsPort } from "@adapters/document/local-documents/port";
import { createUpiLinkPort } from "@adapters/payments/upi-link/port";
import { moneyDesk } from "@config/money";
import { readQrCode } from "@core/commerce/qr/decode";
import { makeQrCode } from "@core/commerce/qr/encode";
import { invoiceFigures, missingFromReadBack } from "@core/money/invoice";
import { invoiceSheet } from "@core/money/invoice-sheet";

const port = createLocalDocumentsPort();
const ctl = { market: "in", signal: new AbortController().signal };

/** The squares a PDF's page draws, from its decompressed content streams. */
function squaresIn(bytes: Uint8Array) {
  const pdf = Buffer.from(bytes).toString("latin1");
  const squares: { x: number; y: number; side: number }[] = [];
  for (const match of pdf.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/gu)) {
    let text: string;
    try {
      text = inflateSync(Buffer.from(match[1] ?? "", "latin1")).toString(
        "latin1"
      );
    } catch {
      continue;
    }
    for (const rect of text.matchAll(
      /(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?) (\d+(?:\.\d+)?) (\d+(?:\.\d+)?) re/gu
    )) {
      const [x, y, w, h] = rect.slice(1, 5).map(Number);
      if (w !== undefined && w === h && w > 0 && w < 5) {
        squares.push({ x: x ?? 0, y: y ?? 0, side: w });
      }
    }
  }
  return squares;
}

describe("a GST invoice as a PDF", () => {
  it("says every figure it must, and its QR code reads as the rail's own UPI link", async () => {
    const tax = moneyDesk.invoiceTax.in;
    if (tax?.kind !== "gst-india") throw new Error("India's tax moved.");
    const figures = invoiceFigures({
      tax,
      seller: { name: "Asha Design Studio", taxId: "29ABCDE1234F1ZW" },
      client: { name: "Northwind", taxId: "29AABCN1234M1ZD" },
      lines: [
        { description: "October branding", quantity: 1, unitMinor: 4_500_000 },
      ],
      rateBp: 1800,
    });
    if ("refused" in figures) throw new Error(figures.refused);
    const link = createUpiLinkPort().handOffLink?.({
      payeeAddress: "asha@okhdfc",
      payeeName: "Asha Design Studio",
      amountMinor: figures.totalMinor,
      currency: "INR",
      note: "INV-2627-0007",
    });
    expect(link).toBe(
      "upi://pay?pa=asha%40okhdfc&pn=Asha+Design+Studio&am=53100.00&cu=INR&tn=INV-2627-0007"
    );
    const qr = makeQrCode(link ?? "");
    const { sheet, mustSay } = invoiceSheet({
      figures,
      number: "INV-2627-0007",
      issuedOn: "2026-11-11",
      dueOn: "2026-11-26",
      parties: {
        seller: {
          name: "Asha Design Studio",
          address: ["12 Church Street", "Bengaluru 560001"],
          upi: "asha@okhdfc",
        },
        client: { name: "Northwind", email: "accounts@northwind.example" },
      },
      qr,
      footer: tax.footer,
    });
    const made = await port.renderInvoice?.(
      {
        sheet,
        author: "Testbot",
        createdAt: Date.parse("2026-11-11T10:00:00Z"),
      },
      ctl
    );
    expect(made?.format).toBe("pdf");
    expect(made?.lostCharacters).toBe(0);
    const back = await port.readBack(
      { format: "pdf", bytes: made?.bytes ?? new Uint8Array() },
      ctl
    );
    expect(back.pages).toBe(1);
    expect(missingFromReadBack(mustSay, back.text)).toEqual([]);
    expect(back.text).toContain("Place of supply");
    expect(back.text).toContain("Whether tax is payable on reverse charge: No");

    // The code, out of the page's own squares: one module each, on a grid.
    const squares = squaresIn(made?.bytes ?? new Uint8Array());
    const side = squares[0]?.side ?? 0;
    expect(squares.length).toBeGreaterThan(200);
    const left = Math.min(...squares.map((square) => square.x));
    const top = Math.min(...squares.map((square) => square.y));
    const modules = new Set(
      squares.map(
        (square) =>
          `${String(Math.round((square.x - left) / side))},${String(Math.round((square.y - top) / side))}`
      )
    );
    // Reading starts at the finder's corner; the quiet zone is added back.
    const scale = 3;
    const quietZone = 4;
    const size = (qr?.size ?? 0) + quietZone * 2;
    const read = readQrCode({
      width: size * scale,
      height: size * scale,
      dark: (x, y) =>
        modules.has(
          `${String(Math.floor(x / scale) - quietZone)},${String(Math.floor(y / scale) - quietZone)}`
        ),
    });
    expect(read).toBe(link);
  });
});
