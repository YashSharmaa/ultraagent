/**
 * An invoice's figures in code (MY-03; decisions MO5 and MO6): GST in India split by where the
 * supply is, Australia's GST added or already in the price, every figure in whole paise, the total
 * in words, the tax ids checked by their own check characters, and what is missing named.
 */
import { describe, expect, it } from "vitest";
import { moneyDesk } from "@config/money";
import {
  gstinCheckChar,
  invoiceFigures,
  invoiceMoney,
  invoiceNumber,
  missingFromReadBack,
  readAbn,
  readGstin,
  rupeesInWords,
} from "@core/money/invoice";
import type { InvoiceFigures } from "@core/money/invoice";
import { invoiceSheet } from "@core/money/invoice-sheet";

const india = moneyDesk.invoiceTax.in;
const australia = moneyDesk.invoiceTax.au;
if (india?.kind !== "gst-india" || australia?.kind !== "gst-australia") {
  throw new Error("The config's markets moved.");
}

/** Asha's studio in Karnataka, and two clients: one in Karnataka, one in Maharashtra. */
const seller = { name: "Asha Design Studio", taxId: "29ABCDE1234F1ZW" };
const karnataka = { name: "Northwind", taxId: "29AABCN1234M1ZD" };
const maharashtra = { name: "Northwind Mumbai", taxId: "27AABCN1234M1ZH" };

/** `numerator ÷ denominator` rounded half up, in exact integers, to check the figures against. */
const halfUp = (numerator: bigint, denominator: bigint) =>
  Number((2n * numerator + denominator) / (2n * denominator));

function figures(result: ReturnType<typeof invoiceFigures>): InvoiceFigures {
  if ("refused" in result) throw new Error(`refused: ${result.refused}`);
  return result;
}

describe("GST in India", () => {
  it("MY-03: ₹45,000 for October branding at 18% inside one state is CGST and SGST at 9%", () => {
    const made = figures(
      invoiceFigures({
        tax: india,
        seller,
        client: karnataka,
        lines: [
          {
            description: "October branding",
            quantity: 1,
            unitMinor: 4_500_000,
          },
        ],
        rateBp: 1800,
      })
    );
    expect(made.title).toBe("Tax Invoice");
    expect(made.taxes).toEqual([
      { label: "CGST 9%", rateBp: 900, amountMinor: 405_000 },
      { label: "SGST 9%", rateBp: 900, amountMinor: 405_000 },
    ]);
    expect([made.subtotalMinor, made.taxMinor, made.totalMinor]).toEqual([
      4_500_000, 810_000, 5_310_000,
    ]);
    expect(made.placeOfSupply).toBe("Karnataka (29)");
    expect(made.totalInWords).toBe(
      "Rupees Fifty-Three Thousand One Hundred Only"
    );
    expect(made.assumptions).toEqual([]);
    expect(made.missing).toEqual(["a SAC or HSN code for each line"]);
  });

  it("across states is IGST at the whole rate", () => {
    const made = figures(
      invoiceFigures({
        tax: india,
        seller,
        client: maharashtra,
        lines: [
          {
            description: "Logo",
            quantity: 1,
            unitMinor: 1_234_567,
            code: "998391",
          },
        ],
        rateBp: 1800,
      })
    );
    expect(made.taxes).toEqual([
      { label: "IGST 18%", rateBp: 1800, amountMinor: 222_222 },
    ]);
    expect(made.totalMinor).toBe(1_234_567 + 222_222);
    expect(made.placeOfSupply).toBe("Maharashtra (27)");
    expect(made.missing).toEqual([]);
  });

  it("a union territory with no legislature charges UTGST, not SGST", () => {
    const made = figures(
      invoiceFigures({
        tax: india,
        seller: { name: "Chandigarh Studio", taxId: "04AABCN1234M1ZP" },
        client: { name: "A client" },
        lines: [{ description: "Work", quantity: 1, unitMinor: 100_000 }],
        rateBp: 500,
      })
    );
    expect(made.taxes.map((tax) => tax.label)).toEqual([
      "CGST 2.5%",
      "UTGST 2.5%",
    ]);
  });

  it("with no client GSTIN, the client is taken to be in the seller's state, and it says so", () => {
    const made = figures(
      invoiceFigures({
        tax: india,
        seller,
        client: { name: "Northwind" },
        lines: [{ description: "Work", quantity: 2, unitMinor: 150_050 }],
      })
    );
    expect(made.assumptions).toEqual(["Northwind is in Karnataka, as you are"]);
    // The default rate is the config's 18%.
    expect(made.taxes.map((tax) => tax.amountMinor)).toEqual([27_009, 27_009]);
    expect(made.totalMinor).toBe(300_100 + 54_018);
  });

  it("CGST and SGST are always equal, whatever the rounding", () => {
    for (const unit of [1, 7, 33, 99_999, 123_457]) {
      const made = figures(
        invoiceFigures({
          tax: india,
          seller,
          client: karnataka,
          lines: [{ description: "x", quantity: 3, unitMinor: unit }],
          rateBp: 500,
        })
      );
      const [cgst, sgst] = made.taxes;
      expect(cgst?.amountMinor).toBe(sgst?.amountMinor);
      expect(made.totalMinor).toBe(made.subtotalMinor + made.taxMinor);
    }
  });

  // Requirement 6 of wave 9 (XJ4): every figure is exact integer arithmetic, half up, never a
  // float's paisa short.
  it("works every line and tax in whole numbers, half up, as exact arithmetic does", () => {
    const line = (quantity: number, unitMinor: number) =>
      figures(
        invoiceFigures({
          tax: india,
          seller,
          client: karnataka,
          lines: [{ description: "x", quantity, unitMinor }],
          rateBp: 1800,
        })
      ).lines[0]?.amountMinor;
    // 1.005 × Rs. 1.00 is 100.5 paise, so 101; 9.822 × Rs. 31,217.50 ends in half a paisa.
    expect(line(1.005, 100)).toBe(101);
    expect(line(9.822, 3_121_750)).toBe(30_661_829);
    // Against exact integer arithmetic, for a seeded spread of quantities, prices and slabs.
    let seed = 7;
    const next = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    // The config's own slabs that charge something: 0.25% halves into 12.5 basis points each.
    const slabs = india.ratesBp.filter((rate) => rate > 0);
    for (let run = 0; run < 1500; run += 1) {
      const thousandths = 1 + (next() % 20_000);
      const unitMinor = 1 + (next() % 5_000_000);
      const rateBp = slabs[next() % slabs.length] ?? 1800;
      const made = figures(
        invoiceFigures({
          tax: india,
          seller,
          client: next() % 2 === 0 ? karnataka : maharashtra,
          lines: [
            { description: "x", quantity: thousandths / 1000, unitMinor },
          ],
          rateBp,
        })
      );
      const amount = halfUp(BigInt(thousandths) * BigInt(unitMinor), 1000n);
      expect(made.lines[0]?.amountMinor).toBe(amount);
      expect(made.subtotalMinor).toBe(amount);
      const taxes =
        made.taxes.length === 2
          ? [
              halfUp(BigInt(amount) * BigInt(rateBp), 20_000n),
              halfUp(BigInt(amount) * BigInt(rateBp), 20_000n),
            ]
          : [halfUp(BigInt(amount) * BigInt(rateBp), 10_000n)];
      expect(made.taxes.map((tax) => tax.amountMinor)).toEqual(taxes);
      expect(made.totalMinor).toBe(amount + taxes.reduce((a, b) => a + b, 0));
    }
  });

  it("prices that already hold the tax keep their total, and the parts add up to it", () => {
    const made = figures(
      invoiceFigures({
        tax: india,
        seller,
        client: karnataka,
        lines: [{ description: "Work", quantity: 1, unitMinor: 1_180_000 }],
        rateBp: 1800,
        pricesIncludeTax: true,
      })
    );
    expect(made.totalMinor).toBe(1_180_000);
    expect(made.subtotalMinor + made.taxMinor).toBe(1_180_000);
    expect(made.subtotalMinor).toBe(1_000_000);
  });

  it("refuses a rate that is no slab, and a GSTIN whose check character is wrong", () => {
    expect(
      invoiceFigures({
        tax: india,
        seller,
        client: karnataka,
        lines: [{ description: "x", quantity: 1, unitMinor: 100 }],
        rateBp: 1200,
      })
    ).toEqual({ refused: "rate_not_a_slab", rates: india.ratesBp });
    expect(
      invoiceFigures({
        tax: india,
        seller: { name: "x", taxId: "29ABCDE1234F1ZX" },
        client: karnataka,
        lines: [{ description: "x", quantity: 1, unitMinor: 100 }],
      })
    ).toEqual({ refused: "seller_tax_id_invalid", label: "GSTIN" });
  });

  it("with no GSTIN of theirs, no GST is charged and the file is a plain invoice that names what is missing", () => {
    const made = figures(
      invoiceFigures({
        tax: india,
        seller: { name: "Asha" },
        client: karnataka,
        lines: [{ description: "Work", quantity: 1, unitMinor: 4_500_000 }],
        rateBp: 1800,
      })
    );
    expect([
      made.title,
      made.registered,
      made.taxMinor,
      made.totalMinor,
    ]).toEqual(["Invoice", false, 0, 4_500_000]);
    expect(made.missing).toEqual(["your GSTIN"]);
  });

  it("numbers invoices by the financial year, April to March, within 16 characters", () => {
    expect(invoiceNumber(india, 7, "2026-11-11")).toBe("INV-2627-0007");
    expect(invoiceNumber(india, 7, "2027-03-31")).toBe("INV-2627-0007");
    expect(invoiceNumber(india, 12, "2027-04-01")).toBe("INV-2728-0012");
    expect(invoiceNumber(india, 1, "2026-11-11").length).toBeLessThanOrEqual(
      india.numberMaxLength
    );
    expect(invoiceNumber(australia, 3, "2026-11-11")).toBe("INV-0003");
  });
});

describe("GST in Australia", () => {
  it("adds 10% to an ABN holder's prices, or reads it out of a price that holds it", () => {
    const added = figures(
      invoiceFigures({
        tax: australia,
        seller: { name: "Dhruv Consulting", taxId: "51 824 753 556" },
        client: { name: "Acme" },
        lines: [{ description: "Consulting", quantity: 10, unitMinor: 50_000 }],
      })
    );
    expect([
      added.title,
      added.sellerTaxId,
      added.taxMinor,
      added.totalMinor,
    ]).toEqual(["Tax invoice", "51 824 753 556", 50_000, 550_000]);
    const included = figures(
      invoiceFigures({
        tax: australia,
        seller: { name: "Dhruv Consulting", taxId: "51824753556" },
        client: { name: "Acme" },
        lines: [{ description: "Consulting", quantity: 1, unitMinor: 550_000 }],
        pricesIncludeTax: true,
      })
    );
    expect([
      included.subtotalMinor,
      included.taxMinor,
      included.totalMinor,
    ]).toEqual([500_000, 50_000, 550_000]);
  });

  it("refuses an ABN whose check digits do not hold", () => {
    expect(readAbn("51 824 753 557")).toBeUndefined();
    expect(readAbn("51824753556")).toBe("51 824 753 556");
  });
});

describe("tax ids, words and the read-back", () => {
  it("checks a GSTIN by its mod-36 character, as the GST network's sample holds", () => {
    expect(readGstin("27AAPFU0939F1ZV")).toEqual({
      gstin: "27AAPFU0939F1ZV",
      stateCode: "27",
    });
    expect(gstinCheckChar("27AAPFU0939F1Z")).toBe("V");
    expect(readGstin("27aapfu0939f1zv ")?.gstin).toBe("27AAPFU0939F1ZV");
    expect(readGstin("27AAPFU0939F1ZW")).toBeUndefined();
  });

  it("writes rupees in the Indian way, with paise", () => {
    expect(rupeesInWords(1_234_567_850)).toBe(
      "Rupees One Crore Twenty-Three Lakh Forty-Five Thousand Six Hundred Seventy-Eight and Fifty Paise Only"
    );
    expect(rupeesInWords(100)).toBe("Rupees One Only");
    expect(invoiceMoney(12_345_600, "INR")).toBe("Rs. 1,23,456.00");
    expect(invoiceMoney(550_000, "AUD")).toBe("A$5,500.00");
  });

  it("names each tax id on the file as the config names it", () => {
    const made = figures(
      invoiceFigures({
        tax: india,
        seller,
        client: karnataka,
        lines: [{ description: "Work", quantity: 1, unitMinor: 100_000 }],
        rateBp: 1800,
      })
    );
    // The figures carry the config's own name for the id, for Australia too.
    expect(made.idLabel).toBe(india.idLabel);
    expect(
      figures(
        invoiceFigures({
          tax: australia,
          seller: { name: "Kookaburra Studio", taxId: "51 824 753 556" },
          client: { name: "Wattle Pty Ltd" },
          lines: [{ description: "Work", quantity: 1, unitMinor: 100_000 }],
        })
      ).idLabel
    ).toBe(australia.idLabel);
    const sheetOf = (idLabel: string) =>
      invoiceSheet({
        figures: { ...made, idLabel },
        number: "INV-2627-0008",
        issuedOn: "2026-11-11",
        dueOn: "2026-11-26",
        parties: { seller, client: karnataka },
        footer: [],
      }).sheet;
    expect(sheetOf("GSTIN").seller.lines).toEqual(["GSTIN 29ABCDE1234F1ZW"]);
    // Whatever the figures carry is what the file says: nothing in the sheet writes its own.
    expect(sheetOf("GST No.").seller.lines).toEqual([
      "GST No. 29ABCDE1234F1ZW",
    ]);
    expect(sheetOf("GST No.").client.lines).toEqual([
      "GST No. 29AABCN1234M1ZD",
    ]);
  });

  it("holds the made file to every figure it must say, and names what is missing", () => {
    const made = figures(
      invoiceFigures({
        tax: india,
        seller,
        client: karnataka,
        lines: [
          {
            description: "October branding",
            quantity: 1,
            unitMinor: 4_500_000,
          },
        ],
        rateBp: 1800,
      })
    );
    const { mustSay } = invoiceSheet({
      figures: made,
      number: "INV-2627-0007",
      issuedOn: "2026-11-11",
      dueOn: "2026-11-26",
      parties: { seller: { ...seller, upi: "asha@okhdfc" }, client: karnataka },
      footer: [],
    });
    expect(mustSay).toEqual([
      "Tax Invoice",
      "INV-2627-0007",
      "29ABCDE1234F1ZW",
      "29AABCN1234M1ZD",
      "Rs. 45,000.00",
      "Rs. 45,000.00",
      "CGST 9%",
      "Rs. 4,050.00",
      "SGST 9%",
      "Rs. 4,050.00",
      "Rs. 53,100.00",
      "Rupees Fifty-Three Thousand One Hundred Only",
      "asha@okhdfc",
    ]);
    const text = mustSay.join("\n").replace("Rs. 4,050.00", "Rs. 4,O50.00");
    // One figure misread is one figure missing: the other 4,050 still holds, so it is the
    // exact list, read word by word.
    expect(missingFromReadBack(mustSay, mustSay.join(" "))).toEqual([]);
    expect(missingFromReadBack(["Rs. 9,999.00"], text)).toEqual([
      "Rs. 9,999.00",
    ]);
  });
});
