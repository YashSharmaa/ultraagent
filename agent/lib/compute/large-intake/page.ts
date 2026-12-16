/**
 * The page an upload link opens (decision HX19): one file field and one button, and a small script
 * of ours that sends the file in parts and says how far it got. Opening the page spends nothing, so
 * a link preview that fetches it uses nothing up; the script's first request spends the link. The
 * page runs no script but this one, which its policy names by hash, loads nothing from anywhere,
 * and sends only to its own address.
 */
import { createHash } from "node:crypto";

/** Sent by the page's own script and by nothing else: a header no form or other site can send. */
export const pageActionHeader = "x-page-action";
export const sessionHeader = "x-upload-session";

/** The page's one script. It holds no secret: the session it is given lives only in its memory. */
export const uploadScript = `(() => {
  const form = document.getElementById("upload");
  const input = document.getElementById("file");
  const status = document.getElementById("status");
  const base = location.pathname.replace(/\\/$/, "");
  const say = (text) => { status.textContent = text; };
  const ask = { "${pageActionHeader}": "1" };
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const file = input.files && input.files[0];
    if (!file) { say("Choose a file first."); return; }
    form.querySelector("button").disabled = true;
    try {
      const started = await fetch(base + "/start", { method: "POST", headers: ask });
      if (!started.ok) { say("This link has been used or has run out. Ask for a new one in the chat."); return; }
      const { session, partBytes, maxBytes } = await started.json();
      if (file.size === 0) { say("That file is empty."); return; }
      if (file.size > maxBytes) { say("That file is larger than can be sent this way."); return; }
      const headers = { ...ask, "${sessionHeader}": session };
      const parts = Math.ceil(file.size / partBytes);
      for (let index = 0; index < parts; index += 1) {
        const body = file.slice(index * partBytes, Math.min(file.size, (index + 1) * partBytes));
        let tries = 0;
        for (;;) {
          const sent = await fetch(base + "/part/" + index, { method: "PUT", headers: { ...headers, "content-type": "application/octet-stream" }, body });
          if (sent.ok) break;
          tries += 1;
          if (tries >= 3) throw new Error("part");
        }
        say("Sending: " + Math.round(((index + 1) / parts) * 100) + "%");
      }
      const extension = (file.name.split(".").pop() || "").toLowerCase();
      const done = await fetch(base + "/done", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ parts, bytes: file.size, extension }) });
      if (!done.ok) { say("It did not all arrive. Ask for a new link in the chat."); return; }
      form.hidden = true;
      say("Done. Go back to your chat and say what you want done with it.");
    } catch {
      say("That did not work. Ask for a new link in the chat.");
    }
  });
})();`;

const scriptHash = createHash("sha256").update(uploadScript).digest("base64");

/** The page's headers: nothing kept, nothing framed, and no script but its own. */
export const uploadPageHeaders = {
  "cache-control": "private, no-store, no-transform",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": `default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
};

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function uploadPageHtml(input: {
  readonly brand: string;
  readonly open: boolean;
}) {
  const body = input.open
    ? `<h1>Send a large file to your chat</h1><p>Pick one file. It goes straight to your conversation and is kept for 7 days, for the job you asked for, and for nothing else.</p><form id="upload"><input id="file" type="file" required><button type="submit">Send</button></form><p id="status" role="status"></p><script>${uploadScript}</script>`
    : "<h1>This link has gone</h1><p>It has been used, or it ran out. Ask for a new one in the chat.</p>";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Send a file</title><style>body{font:16px/1.5 system-ui;max-width:32rem;margin:15vh auto;padding:0 1rem}input,button{font:inherit;margin:.5rem 0;display:block}button{padding:.6rem 1rem}footer{margin-top:3rem;color:#888;font-size:.8rem}</style></head><body>${body}<footer>${escaped(input.brand)}</footer></body></html>`;
}
