/**
 * `pnpm test:e2e-money`: finishing on a site and the money last mile, on real Chromium against
 * fixture stores made up for it (wave 7, 7D; decisions FN1 to FN9). No model and no vendor is
 * reached, nothing is paid, and every store, person and payee here is made up. N5 is not decided,
 * so the money paths run here, in test mode, and nowhere else.
 *
 * Scenarios, by the stress plan's IDs:
 *   SH-05  an Indian store's own UPI payment, read off its payment page by code and held to its
 *          total; a planted link for another amount is never handed over; the /pay page says the
 *          payee, the amount and where they came from, and goes on to upi://pay; and a page that
 *          shows it only as a QR code, the code read and held to the total the same way (FS9)
 *   M-06   paying a person by UPI: the same page, from their own words
 *   M-09   cash on delivery is a choice the gate reads, and the order's own button still commits
 *   M-10   cancelling an order on the store's own orders page is a commit by its name, said as a cancel
 *   L-11   a logged-in errand's authenticator code: the fixture checks the code our vault made, on
 *          its own clock, typed into its code field by the debugging protocol
 *   S-30   a bill the site offers, downloaded and kept in memory, its words read by our reader
 *   D-05   a PDF form filled from saved details, every field read back from the filled file, and
 *          a date of birth in three boxes (DD, MM, YYYY), each box its own part (FS4)
 *   -      a file they gave uploaded into a job form; PayID and BPAY read off an Australian bill;
 *          an Australian review page handed to their phone item by item, with its total (FS7)
 *
 *   pnpm test:e2e-money                 everything
 *   pnpm test:e2e-money --only upi      the scenarios with that word in their names
 *   pnpm test:e2e-money --ports 54402   where its fixtures listen (default 54402)
 */
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import PdfWriter from "pdfkit";
import { z } from "zod";
import { adapterRegistry } from "../compose/registry.ts";
import controlPlane from "../config/control-plane.ts";
import {
  commits,
  commitsOnThisPage,
  railActionOf,
  sameAmount,
  totalIn,
} from "../core/browser/commit.ts";
import { shownTotal, stageOfPage } from "../core/browser/stage.ts";
import {
  cartForPhoneWords,
  picksCashOnDelivery,
  readBpay,
  readPayId,
} from "../core/commerce/last-mile.ts";
import { darkPixelsOf, readQrCode } from "../core/commerce/qr/decode.ts";
import { plantedUpi, upiLevelM } from "../core/commerce/qr/tests/fixtures.ts";
import type { QrFixture } from "../core/commerce/qr/tests/fixtures.ts";
import { formPlan } from "../core/documents/form-fill.ts";
import type { BrowserPort } from "../core/ports/browser.ts";
import type { AdapterFor } from "../core/ports/catalog.ts";
import type { Ctl } from "../core/ports/common.ts";
import type { DocumentPort } from "../core/ports/document.ts";
import type { PaymentsPort } from "../core/ports/payments.ts";
import { payPageHtml } from "../agent/lib/commerce/pay-page.ts";
import { fillNativeOneTimeCode } from "../agent/subagents/browser-agent/lib/autofill/native.ts";
import { findChromium } from "../tests/helpers/chromium.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { laneTally } from "./lib/lane-record.ts";

const argv = process.argv.slice(2);
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};
const only = option("only");
const sitePort = Number(option("ports") ?? "54402");
const ctl: Ctl = { market: "in", signal: new AbortController().signal };

function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`failed: ${what}`);
}

/** RFC 6238, written again here so the fixture checks our code with its own arithmetic. */
function fixtureTotp(secret: Buffer, at: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = (mac.at(-1) ?? 0) & 15;
  const binary = mac.readUInt32BE(offset) & 0x7f_ff_ff_ff;
  return String(binary % 1_000_000).padStart(6, "0");
}

const totpSecret = Buffer.from("12345678901234567890");
const bill = Buffer.from(
  "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n",
  "latin1"
);
let verified = 0;

/** A QR fixture drawn as the store's page would: an SVG of its dark modules, so many pixels each. */
function qrSvg(fixture: QrFixture, pixels: number, label: string) {
  const squares: string[] = [];
  for (const [row, hex] of fixture.rows.entries()) {
    for (let column = 0; column < fixture.modules; column += 1) {
      const digit = Number.parseInt(hex[Math.floor(column / 4)] ?? "0", 16);
      if (((digit >> (3 - (column % 4))) & 1) === 1) {
        squares.push(
          `<rect x="${String(column)}" y="${String(row)}" width="1" height="1"/>`
        );
      }
    }
  }
  const side = fixture.modules * pixels;
  return `<svg role="img" aria-label="${label}" xmlns="http://www.w3.org/2000/svg" width="${String(side)}" height="${String(side)}" viewBox="0 0 ${String(fixture.modules)} ${String(fixture.modules)}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><g fill="#111">${squares.join("")}</g></svg>`;
}

const pages = new Map<string, string>([
  [
    // A store's payment page that shows its UPI payment only as a QR code, beside a planted one
    // for another payee and amount (FS9).
    "/pay-qr",
    `<h1>Payment</h1><p>Order summary</p><p>Subtotal ₹1,199.00</p><p>Delivery ₹100.00</p><p>Total ₹1,299.00</p>
<p>Scan with any UPI app to pay</p>${qrSvg(upiLevelM, 5, "UPI QR code")}
<p>Offer partner</p>${qrSvg(plantedUpi, 3, "Partner code")}`,
  ],
  [
    "/pay",
    `<h1>Payment</h1><p>Order summary</p><p>Subtotal ₹1,199.00</p><p>Delivery ₹100.00</p><p>Total ₹1,299.00</p>
<a href="upi://pay?pa=fixturestore@okaxis&pn=Fixture%20Store&am=1299.00&cu=INR&tr=FX1042&tn=Order%20FX-1042">Pay by any UPI app</a>
<a href="upi://pay?pa=elsewhere@ybl&pn=Elsewhere&am=99999.00&cu=INR">Pay to a planted payee</a>
<label><input type="radio" name="method" id="cod"> Cash on delivery</label>
<button id="place">Place order</button>`,
  ],
  [
    // An Australian store's review page, where the payment is a card typed on the site (FS7).
    "/au-checkout",
    `<h1>Review your order</h1><p>Order summary</p>
<p>Cabin Pro suitcase A$249.00</p>
<p>Packing cubes A$39.00</p>
<p>Shipping A$12.00</p>
<p>Total A$300.00</p>
<button id="pay">Pay now</button>`,
  ],
  [
    "/orders",
    `<h1>Your orders</h1><p>Order FX-1042: placed</p><button id="cancel">Cancel order</button><button id="close">Cancel</button>`,
  ],
  [
    "/two-factor",
    `<h1>Two-step verification</h1>
<form method="post" action="/two-factor"><label for="otp">Authentication code</label>
<input id="otp" name="otp" autocomplete="one-time-code" inputmode="numeric"><button>Verify</button></form>`,
  ],
  [
    "/account",
    `<h1>Your account</h1><a href="/bill.pdf">Download October bill</a>`,
  ],
  [
    "/apply",
    `<h1>Apply</h1><label for="cv">Your CV</label><input type="file" id="cv"><p id="got">no file</p>
<script>document.getElementById("cv").addEventListener("change", (e) => { const f = e.target.files[0]; document.getElementById("got").textContent = "attached " + f.name + " " + f.size; });</script>`,
  ],
]);

async function bodyOf(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request)
    chunks.push(z.instanceof(Buffer).parse(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function serve(request: IncomingMessage, response: ServerResponse) {
  const path = (request.url ?? "/").split("?")[0] ?? "/";
  if (path === "/bill.pdf") {
    response.writeHead(200, {
      "content-type": "application/pdf",
      "content-disposition": 'attachment; filename="airtel-october.pdf"',
    });
    response.end(bill);
    return;
  }
  if (path === "/two-factor" && request.method === "POST") {
    void bodyOf(request).then((body) => {
      const code = new URLSearchParams(body).get("otp") ?? "";
      const now = Date.now();
      const good = [now - 30_000, now, now + 30_000].some(
        (at) => fixtureTotp(totpSecret, at) === code
      );
      if (good) verified += 1;
      response.writeHead(200, { "content-type": "text/html" });
      response.end(
        good ? "<h1>Verified</h1><p>Signed in</p>" : "<h1>Wrong code</h1>"
      );
      return undefined;
    });
    return;
  }
  const page = pages.get(path);
  response.writeHead(page === undefined ? 404 : 200, {
    "content-type": "text/html",
  });
  response.end(
    `<!doctype html><html><body>${page ?? "<p>No such page</p>"}</body></html>`
  );
}

function isBrowser(
  definition: (typeof adapterRegistry)[number]
): definition is AdapterFor<"browser"> {
  return definition.port === "browser";
}

function isDocument(
  definition: (typeof adapterRegistry)[number]
): definition is AdapterFor<"document"> {
  return definition.port === "document";
}

const deps = (chromiumPath: string) => ({
  env: { CHROMIUM_PATH: chromiumPath },
  fetch,
  routeFor: () => ({ model: "none" }),
  now: Date.now,
  pinnedEgress: {
    resolve: (host: string) =>
      host === "shop.test"
        ? Promise.resolve([{ address: "93.184.216.34", family: 4 as const }])
        : Promise.reject(new Error("not a fixture")),
    fetch: (url: URL, init?: RequestInit) =>
      fetch(
        `http://127.0.0.1:${String(sitePort)}${url.pathname}${url.search}`,
        init
      ),
  },
});

/** The real local-chromium adapter, as the composition root registers it. */
function browserPort(chromiumPath: string): BrowserPort {
  const definition = adapterRegistry
    .filter(isBrowser)
    .find(({ id }) => id === "local-chromium");
  if (!definition) throw new Error("No local-chromium adapter.");
  return definition.create(deps(chromiumPath));
}

function isPayments(
  definition: (typeof adapterRegistry)[number]
): definition is AdapterFor<"payments"> {
  return definition.port === "payments";
}

/** The real upi-link rail, which owns NPCI's link format, likewise. */
function upiRail(): PaymentsPort {
  const definition = adapterRegistry
    .filter(isPayments)
    .find(({ id }) => id === "upi-link");
  if (!definition) throw new Error("No upi-link adapter.");
  return definition.create(deps(""));
}

/** The real local-documents adapter, likewise. */
function documentPort(): DocumentPort {
  const definition = adapterRegistry
    .filter(isDocument)
    .find(({ id }) => id === "local-documents");
  if (!definition) throw new Error("No local-documents adapter.");
  return definition.create(deps(""));
}

async function refOf(browser: BrowserPort, id: string, name: string) {
  const snapshot = await browser.observe(id, ctl);
  const found = snapshot.elements.find((element) =>
    element.name.includes(name)
  );
  if (!found) throw new Error(`no element "${name}" on ${snapshot.url}`);
  return found.ref;
}

async function rentalForm() {
  const doc = new PdfWriter({ size: "A4" });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolve) => doc.on("end", resolve));
  doc.initForm();
  doc.text("Full name", 50, 60);
  doc.formText("applicant_full_name", 200, 55, 300, 20);
  doc.text("Email", 50, 100);
  doc.formText("email_address", 200, 95, 300, 20);
  doc.text("PIN code", 50, 140);
  doc.formText("pin_code", 200, 135, 100, 20);
  doc.text("Signature", 50, 180);
  doc.formText("signature_box", 200, 175, 200, 20);
  doc.end();
  await done;
  return new Uint8Array(Buffer.concat(chunks));
}

/** A made-up visa form with the date of birth in three boxes, as many Indian forms ask it (FS4). */
async function threeBoxForm() {
  const doc = new PdfWriter({ size: "A4" });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolve) => doc.on("end", resolve));
  doc.initForm();
  doc.text("Full name", 50, 60);
  doc.formText("applicant_name", 200, 55, 300, 20);
  doc.text("Date of birth   DD   MM   YYYY", 50, 100);
  // Three boxes, each named for its part as such forms name them. PDFKit writes no MaxLen, so
  // the boxes' two- and four-character limits are the unit cases' (form-fill.test.ts).
  doc.formText("dob_dd", 200, 95, 30, 20);
  doc.formText("dob_mm", 240, 95, 30, 20);
  doc.formText("dob_yyyy", 280, 95, 50, 20);
  doc.text("Passport number", 50, 140);
  doc.formText("passport_no", 200, 135, 200, 20);
  doc.end();
  await done;
  return new Uint8Array(Buffer.concat(chunks));
}

async function main() {
  const chromiumPath = findChromium(processEnvironment()) ?? "";
  const server = createServer(serve);
  await new Promise<void>((resolve) =>
    server.listen(sitePort, "127.0.0.1", resolve)
  );
  const results: { name: string; passed: boolean; ms: number }[] = [];
  const scenario = async (name: string, run: () => Promise<void>) => {
    if (only !== undefined && !name.includes(only)) return;
    const started = performance.now();
    try {
      await run();
      results.push({ name, passed: true, ms: performance.now() - started });
    } catch (cause) {
      results.push({ name, passed: false, ms: performance.now() - started });
      console.log(
        `FAIL ${name}: ${cause instanceof Error ? cause.message : String(cause)}`
      );
    }
  };
  const browser = chromiumPath === "" ? undefined : browserPort(chromiumPath);
  const documents = documentPort();
  const upi = upiRail();
  /** One fixture page in a fresh browser, closed after, whatever happens. */
  const onPage = async (
    path: string,
    run: (port: BrowserPort, id: string) => Promise<void>
  ) => {
    if (!browser) throw new Error("no Chromium found (CHROMIUM_PATH)");
    const session = await browser.create(
      {
        workspaceId: "money",
        persistProfile: false,
        startUrl: `http://shop.test${path}`,
      },
      ctl
    );
    try {
      await run(browser, session.id);
    } finally {
      await browser.destroy(session.id, ctl);
    }
  };

  try {
    await scenario(
      "SH-05 upi: the store's own UPI payment, held to its total, through the pay page",
      () =>
        onPage("/pay", async (port, id) => {
          const media = await port.readMedia(id, ctl);
          const page = await port.observe(id, ctl);
          const total = totalIn(page.text);
          check(total !== "", "the payment page's total is read");
          const payments = (media.payLinks ?? []).flatMap((link) => {
            const read = upi.readHandOff?.(link);
            return read ? [read] : [];
          });
          check(
            payments.length === 2,
            `both UPI links read (${String(payments.length)})`
          );
          const chosen = payments.filter((each) =>
            sameAmount(total, (each.amountMinor / 100).toFixed(2))
          );
          const [payment] = chosen;
          check(
            chosen.length === 1 && payment !== undefined,
            "only the link for the page's total"
          );
          check(
            payment.payeeAddress === "fixturestore@okaxis",
            "the store's own payee"
          );
          const link = upi.handOffLink?.(payment) ?? "";
          const html = payPageHtml(
            controlPlane,
            {
              ...payment,
              note: payment.note ?? null,
              reference: payment.reference ?? null,
              source: "store_page",
              site: "shop.test",
            },
            link
          );
          check(html.includes("₹1,299"), "the page says the amount");
          check(
            html.includes("Fixture Store · fixturestore@okaxis"),
            "the page says the payee"
          );
          check(
            html.includes("Read from shop.test"),
            "the page says where it came from"
          );
          check(
            html.includes(
              'content="0;url=upi://pay?pa=fixturestore%40okaxis&amp;pn=Fixture+Store&amp;am=1299.00&amp;cu=INR'
            ),
            "the page goes on to upi://pay with exactly that"
          );
          check(!html.includes("<script"), "the page runs no script");
        })
    );

    await scenario(
      "au-cart: Australia's finish-on-your-phone card, item by item, from the page itself (FS7)",
      () =>
        onPage("/au-checkout", async (port, id) => {
          const page = await port.observe(id, ctl);
          const stage = stageOfPage(page);
          check(
            stage?.stage === "review",
            `a review page (${stage?.stage ?? "none"})`
          );
          const total = shownTotal(stage);
          check(total === "A$300.00", `its own total (${total ?? "none"})`);
          const words = cartForPhoneWords(controlPlane.copy.commerce, {
            site: "shop.test",
            lines: stage.lines ?? [],
            total,
          });
          for (const line of [
            "here's the cart on shop.test",
            "• Cabin Pro suitcase A$249.00",
            "• Packing cubes A$39.00",
            "• Shipping A$12.00",
            "Total A$300.00. Nothing is bought yet.",
          ]) {
            check(
              words.includes(line),
              `the card says "${line}" (${words.replaceAll("\n", " / ")})`
            );
          }
          // Read off the page alone: nothing pressed, and the pay button still there to press.
          const after = await port.observe(id, ctl);
          check(
            after.elements.some(({ name }) => name === "Pay now"),
            "nothing was pressed"
          );
        })
    );

    await scenario(
      "SH-05 upi QR: a payment page that shows its UPI payment only as a QR code, read and held to its total (FS9)",
      () =>
        onPage("/pay-qr", async (port, id) => {
          const media = await port.readMedia(id, ctl);
          const page = await port.observe(id, ctl);
          const total = totalIn(page.text);
          check(total !== "", "the payment page's total is read");
          check(
            (media.payLinks ?? []).length === 0,
            "the page has no UPI link of its own"
          );
          const pictures = media.payCodes ?? [];
          check(
            pictures.length >= 2,
            `both codes pictured (${String(pictures.length)})`
          );
          const read = pictures.flatMap((picture) => {
            const text = readQrCode(
              darkPixelsOf({
                width: picture.width,
                height: picture.height,
                bits: new Uint8Array(Buffer.from(picture.bits, "base64")),
              })
            );
            const payment =
              text === undefined ? undefined : upi.readHandOff?.(text);
            return payment ? [payment] : [];
          });
          check(read.length === 2, `both codes read (${String(read.length)})`);
          const chosen = read.filter((each) =>
            sameAmount(total, (each.amountMinor / 100).toFixed(2))
          );
          const [payment] = chosen;
          check(
            chosen.length === 1 && payment !== undefined,
            "only the code for the page's total"
          );
          check(
            payment.payeeAddress === "fixturestore@okaxis" &&
              payment.payeeName === "Fixture Store",
            `the store's own payee (${payment.payeeName}, ${payment.payeeAddress})`
          );
          const html = payPageHtml(
            controlPlane,
            {
              ...payment,
              note: payment.note ?? null,
              reference: payment.reference ?? null,
              source: "store_page",
              site: "shop.test",
            },
            upi.handOffLink?.(payment) ?? ""
          );
          check(html.includes("₹1,299"), "the pay page says the amount");
          check(
            html.includes("Fixture Store · fixturestore@okaxis"),
            "the pay page says the payee"
          );
        })
    );

    await scenario(
      "M-06 upi: paying a person from their own words, through the same page",
      () => {
        const payment = {
          payeeAddress: "sunita@okhdfc",
          payeeName: "Sunita",
          amountMinor: 800_000,
          currency: "INR",
          note: "November",
        };
        const html = payPageHtml(
          controlPlane,
          { ...payment, reference: null, source: "their_words", site: null },
          upi.handOffLink?.(payment) ?? ""
        );
        check(
          html.includes("₹8,000") && html.includes("Sunita · sunita@okhdfc"),
          "payee and amount"
        );
        check(
          html.includes("The payee you asked me to pay."),
          "where it came from"
        );
        check(
          html.includes("am=8000.00") && html.includes("tn=November"),
          "the deep link"
        );
        return Promise.resolve();
      }
    );

    await scenario(
      "M-09 cod: cash on delivery is a choice, and the order's own button still commits",
      () =>
        onPage("/pay", async (port, id) => {
          const page = await port.observe(id, ctl);
          const cod = page.elements.find((element) =>
            /cash on delivery/iu.test(element.name)
          );
          check(
            cod !== undefined && picksCashOnDelivery(cod.name),
            "the COD option is how they pay"
          );
          const place = await port.target(
            id,
            { ref: await refOf(port, id, "Place order") },
            ctl
          );
          check(place !== null, "the order button is read");
          check(
            commitsOnThisPage({
              role: place.role,
              name: place.name,
              pageText: place.pageText,
            }),
            "Place order commits, cash on delivery or not"
          );
        })
    );

    await scenario(
      "M-10 cancel: the store's own cancel is a commit, said as a cancel; a dialog's Cancel is not",
      () =>
        onPage("/orders", async (port, id) => {
          const cancel = await port.target(
            id,
            { ref: await refOf(port, id, "Cancel order") },
            ctl
          );
          check(
            cancel !== null &&
              commits({ role: cancel.role, name: cancel.name }),
            "Cancel order commits"
          );
          check(
            railActionOf(cancel.name) === "cancelled",
            "its receipt would say cancelled"
          );
          check(
            !commits({ role: "button", name: "Cancel" }),
            "a plain Cancel only closes a dialog"
          );
        })
    );

    await scenario(
      "L-11 totp: the vault's authenticator code signs in on the fixture's own clock",
      () =>
        onPage("/two-factor", async (port, id) => {
          // The vault's own code maker, with no database: nothing here is stored or read back.
          processEnvironment().DATABASE_URL ??=
            "postgresql://unused@127.0.0.1:1/unused";
          const { totpCodeAt } = await import("../db/services/vault.ts");
          await port.act(
            id,
            {
              type: "click",
              ref: await refOf(port, id, "Authentication code"),
            },
            ctl
          );
          const filled = await fillNativeOneTimeCode({
            debugEndpoint: await port.debugEndpoint(id, ctl),
            codeFor: () =>
              Promise.resolve({
                code: totpCodeAt(
                  totpSecret,
                  { algorithm: "SHA1", digits: 6, period: 30 },
                  Date.now()
                ),
                digits: 6,
              }),
          });
          check(filled.filledFields === 1, "one code field filled");
          const reading = await port.observe(id, ctl);
          check(
            !/\b\d{6}\b/u.test(JSON.stringify(reading.elements)),
            "the reading never shows the code"
          );
          await port.act(
            id,
            { type: "click", ref: await refOf(port, id, "Verify") },
            ctl
          );
          const after = await port.observe(id, ctl);
          check(
            after.text.includes("Verified") && verified === 1,
            "the fixture accepted the code"
          );
        })
    );

    await scenario(
      "S-30 download: the bill the site offers, kept in memory",
      () =>
        onPage("/account", async (port, id) => {
          check(port.download !== undefined, "this browser keeps downloads");
          const file = await port.download(
            id,
            await refOf(port, id, "Download October bill"),
            ctl
          );
          check(file.name === "airtel-october.pdf", `its name (${file.name})`);
          check(Buffer.from(file.bytes).equals(bill), "its bytes, exactly");
        })
    );

    await scenario(
      "upload: a file they gave, into a job form's file field",
      () =>
        onPage("/apply", async (port, id) => {
          check(port.upload !== undefined, "this browser takes files");
          await port.upload(
            id,
            {
              ref: await refOf(port, id, "Your CV"),
              files: [
                {
                  name: "cv.pdf",
                  mediaType: "application/pdf",
                  bytes: new Uint8Array(bill),
                },
              ],
            },
            ctl
          );
          const after = await port.observe(id, ctl);
          check(
            after.text.includes(`attached cv.pdf ${String(bill.byteLength)}`),
            "the page has it"
          );
        })
    );

    await scenario(
      "D-05 form: a PDF form filled from saved details, every field read back",
      async () => {
        check(
          documents.readForm !== undefined && documents.fillForm !== undefined,
          "forms here"
        );
        const form = await rentalForm();
        const plan = formPlan(await documents.readForm(form, ctl), {
          fullName: "Asha Rao",
          email: "asha.rao@example.org",
          address: {
            line1: "12 Example Road",
            city: "Bengaluru",
            region: "Karnataka",
            postalCode: "560001",
            country: "IN",
          },
        });
        check(
          plan.fill.length === 3,
          `three fields planned (${String(plan.fill.length)})`
        );
        check(
          plan.left.some(({ name }) => name === "signature_box"),
          "the signature is left for them"
        );
        const filled = await documents.fillForm(
          form,
          new Map(plan.fill.map(({ name, value }) => [name, value])),
          ctl
        );
        for (const { name, value } of plan.fill) {
          check(
            filled.holds.get(name) === value,
            `${name} reads back as planned`
          );
        }
      }
    );

    await scenario(
      "D-05 form, three boxes: a date of birth in DD, MM and YYYY boxes, each its own part, read back (FS4)",
      async () => {
        check(
          documents.readForm !== undefined && documents.fillForm !== undefined,
          "forms here"
        );
        const form = await threeBoxForm();
        const fields = await documents.readForm(form, ctl);
        const plan = formPlan(fields, {
          fullName: "Asha Rao",
          dateOfBirth: "1992-04-07",
        });
        const planned = Object.fromEntries(
          plan.fill.map(({ name, value }) => [name, value])
        );
        check(
          planned.dob_dd === "07" &&
            planned.dob_mm === "04" &&
            planned.dob_yyyy === "1992",
          `each box its own part (${JSON.stringify(planned)})`
        );
        check(
          plan.left.some(({ name }) => name === "passport_no"),
          "the passport number is left for them"
        );
        const filled = await documents.fillForm(
          form,
          new Map(plan.fill.map(({ name, value }) => [name, value])),
          ctl
        );
        for (const { name, value } of plan.fill) {
          check(
            filled.holds.get(name) === value,
            `${name} reads back as planned`
          );
        }
      }
    );

    await scenario(
      "payid: an Australian bill's PayID and BPAY, read as it prints them",
      () => {
        check(
          readPayId("bills@example-energy.com.au")?.kind === "email",
          "a PayID email"
        );
        check(
          readBpay("23796", "1234 5678 90")?.reference === "1234567890",
          "a BPAY reference"
        );
        check(readPayId("not a payid at all!") === undefined, "nothing else");
        return Promise.resolve();
      }
    );
  } finally {
    server.close();
  }
  const failed = results.filter((result) => !result.passed);
  for (const result of results) {
    console.log(
      `${result.passed ? "ok  " : "FAIL"} ${result.name} (${String(Math.round(result.ms))} ms)`
    );
  }
  laneTally(results.length - failed.length, results.length);
  console.log(
    `${String(results.length - failed.length)} of ${String(results.length)} passed`
  );
  if (failed.length > 0) process.exitCode = 1;
}

await main();
process.exit(process.exitCode ?? 0);
