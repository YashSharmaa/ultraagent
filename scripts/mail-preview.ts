/**
 * `pnpm mail:preview` (WLM6): the landing site's list's welcome note and its 'ready' note with an
 * invite (WLM34) as they would be sent, each its HTML and its text, written into a folder this names,
 * so the letters can be opened in a browser before any is sent. The words are the control plane's
 * file; the address, the domain and the invite's link are made up. Sends nothing and reads no key.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import controlPlane from "../config/control-plane.ts";
import { closedBeta } from "../config/settings.ts";
import {
  waitlistReadyEmail,
  waitlistWelcomeEmail,
} from "../core/beta/waitlist-welcome.ts";
import { fillName } from "../core/turn/entry.ts";

const { values } = parseArgs({
  options: {
    out: { type: "string", default: join(tmpdir(), "welcome-letter-preview") },
  },
});
const out = resolve(values.out);
// A made-up address: a deployment's mail names its own (`BETTER_AUTH_URL`).
const appOrigin = "https://app.example.com";
const leaveUrl = new URL("/waitlist", appOrigin).href;
const mail = waitlistWelcomeEmail({
  copy: controlPlane.copy,
  name: controlPlane.product.name,
  leaveUrl,
});
const ready = waitlistReadyEmail({
  copy: controlPlane.copy,
  name: controlPlane.product.name,
  link: new URL("/i/inv-abcdefgh2345", appOrigin).href,
  leaveUrl,
  // A link made at noon on 12 December for its usual 168 hours.
  until: Date.parse("2026-12-19T12:00:00Z"),
  // Sent by the sweep at once, so the note names a plain day (WLA36).
  sentAt: Date.parse("2026-12-12T12:00:00Z"),
});
const from = `${fillName(controlPlane, controlPlane.copy.welcomeLetter.fromName)} <${closedBeta.acceptanceSender}@mail.example.com>`;
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "welcome.html"), mail.html);
writeFileSync(
  join(out, "welcome.txt"),
  `From: ${from}\nTo: someone@example.com\nSubject: ${mail.subject}\n\n${mail.text}\n`
);
writeFileSync(join(out, "ready.html"), ready.html);
writeFileSync(
  join(out, "ready.txt"),
  `From: ${from}\nTo: someone@example.com\nSubject: ${ready.subject}\n\n${ready.text}\n`
);
process.stdout.write(
  `The welcome note: ${join(out, "welcome.html")} (open it in a browser) and ${join(out, "welcome.txt")}\n`
);
process.stdout.write(
  `The ready note: ${join(out, "ready.html")} and ${join(out, "ready.txt")}\n`
);
