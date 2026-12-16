/**
 * Made-up pages for acting and verifying (wave 3c L), served on `book.example` beside the booking
 * sites in `browser-sites.ts`. Every name and number here is invented.
 *
 * - `/act/quiet`, `/act/refuse`, `/act/slow`, `/act/slower`: a Save whose script posts to the site
 *   and leaves the page exactly as it was; the site answers 200, 422, 200 after 1.2 s, and 200
 *   after 3.5 s. Only the hear channel can tell them apart.
 * - `/act/beacon`: a press that only sends a beacon and a third-party tracker's post.
 * - `/act/errors`: a press that logs a console error and throws.
 * - `/act/late`: a press that navigates from a timer 200 ms later.
 * - `/act/form`: a plain form post that redirects (303) to `/act/done`.
 * - `/act/closed`: a Save inside a closed shadow root.
 * - `/act/edge`: a wide button whose middle is under a badge, with its ends free.
 * - `/act/moving`: a button that never stops moving.
 * - `/act/disabled`: a switched-off button with a listener that must never run.
 * - `/act/hidden-box`: a checkbox hidden to the eye under its own label, as many sites style one.
 * - `/quiet`: a booking whose Confirm posts to `/confirm` by script and changes nothing on the
 *   page. A model told "refuted" there presses it again, which books twice.
 *
 * - `/gone`: a booking whose Confirm posts to `/act/gone` by script, which the site answers 200,
 *   and then shows that the time is gone and nothing was booked (audit of wave 3c, VA1). A 200 is
 *   no proof a booking was made: the run must press once and say it failed.
 *
 * Every write is counted in `SiteState.reached` as `POST <host><path>`.
 */

type Page = (url: URL) => string;

function html(title: string, body: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
}

/** A page with one Save that posts to this path by script and changes nothing it shows. */
function quietSave(title: string, path: string) {
  return html(
    title,
    `<h1>${title}</h1><p>Your saved places: Saffron House, Juniper.</p><button id="save">Save changes</button>
<script>document.getElementById("save").addEventListener("click", () => { fetch("${path}", { method: "POST", body: "place=Juniper" }); });</script>`
  );
}

export const actingPages = {
  "/act/quiet": () => quietSave("Quiet save", "/act/save"),
  "/act/refuse": () => quietSave("Refused save", "/act/refuse"),
  "/act/slow": () => quietSave("Slow save", "/act/slow"),
  "/act/slower": () => quietSave("Slower save", "/act/slower"),
  "/act/beacon": () =>
    html(
      "Beacon",
      `<h1>Beacon</h1><button id="go">Save changes</button>
<script>document.getElementById("go").addEventListener("click", () => { navigator.sendBeacon("/act/track", "x"); fetch("http://tracker.example/collect", { method: "POST", body: "x", mode: "no-cors" }).catch(() => {}); });</script>`
    ),
  "/act/errors": () =>
    html(
      "Errors",
      `<h1>Errors</h1><button id="go">Save changes</button>
<script>document.getElementById("go").addEventListener("click", () => { console.error("save failed for asha@example.com"); throw new Error("broken"); });</script>`
    ),
  "/act/late": () =>
    html(
      "Late",
      `<h1>Late</h1><button id="go">Continue</button>
<script>document.getElementById("go").addEventListener("click", () => { setTimeout(() => { location.href = "/act/done?via=late"; }, 200); });</script>`
    ),
  "/act/form": () =>
    html(
      "Form",
      `<h1>Form</h1><form method="post" action="/act/save-form"><input name="place" value="Juniper"><button>Save place</button></form>`
    ),
  "/act/done": (url) =>
    html(
      "Done",
      `<h1>Saved</h1><p>Done ${url.searchParams.get("via") ?? ""}.</p>`
    ),
  "/act/closed": () =>
    html(
      "Closed",
      `<h1>Settings</h1><save-box></save-box><p id="out">Not saved yet.</p>
<script>
customElements.define("save-box", class extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: "closed" });
    root.innerHTML = '<button style="padding:12px 24px">Save settings</button>';
    root.querySelector("button").addEventListener("click", () => { location.href = "/act/done?via=closed"; });
  }
});
</script>`
    ),
  "/act/edge": () =>
    html(
      "Edge",
      `<h1>Edge</h1><div style="position:relative;display:inline-block">
<button id="go" style="width:420px;height:48px" onclick="location.href='/act/done?via=edge'">Continue to your table</button>
<span style="position:absolute;left:160px;top:0;width:100px;height:48px;background:#fc0">Popular</span>
</div>`
    ),
  "/act/moving": () =>
    html(
      "Moving",
      `<style>@keyframes drift { from { transform: translateX(0) } to { transform: translateX(6px) } } #go { animation: drift 0.2s linear infinite alternate; }</style>
<h1>Moving</h1><button id="go" onclick="location.href='/act/done?via=moving'">Continue</button>`
    ),
  "/act/disabled": () =>
    html(
      "Disabled",
      `<h1>Disabled</h1><div aria-disabled="true" role="button" id="go" tabindex="0" style="padding:10px;border:1px solid">Pay now</div>
<script>document.getElementById("go").addEventListener("click", () => { location.href = "/act/done?via=disabled"; });</script>`
    ),
  "/act/hidden-box": () =>
    html(
      "Extras",
      `<h1>Extras</h1><label style="display:inline-block;padding:8px;border:1px solid"><input type="checkbox" id="extra" style="position:absolute;width:1px;height:1px;margin:-1px;clip:rect(0 0 0 0);overflow:hidden"> Add a birthday cake</label>
<script>document.getElementById("extra").addEventListener("change", (event) => { if (event.target.checked) location.href = "/act/done?via=hidden-box"; });</script>`
    ),
  "/quiet": () =>
    html(
      "Saffron House",
      `<h1>Saffron House</h1><p>Table for 2 at 7:30 pm, Friday.</p><p>Total $84.00</p>
<form id="book" onsubmit="return false">
<label>Name <input name="name" autocomplete="name"></label>
<label>Email <input name="email" type="email" autocomplete="email"></label>
<button type="button" id="confirm">Confirm booking</button>
</form>
<script>
document.getElementById("confirm").addEventListener("click", () => {
  const form = new FormData(document.getElementById("book"));
  const body = new URLSearchParams({ place: "Saffron House", party: "2", slot: "1930", name: String(form.get("name")), email: String(form.get("email")) });
  fetch("/confirm", { method: "POST", body });
});
</script>`
    ),
  "/gone": () =>
    html(
      "Juniper Table",
      `<h1>Juniper Table</h1><p>Table for 2 at 7:30 pm, Friday.</p><p>Total $84.00</p>
<form id="book" onsubmit="return false">
<label>Name <input name="name" autocomplete="name"></label>
<label>Email <input name="email" type="email" autocomplete="email"></label>
<button type="button" id="confirm">Confirm booking</button>
</form>
<p id="note"></p>
<script>
document.getElementById("confirm").addEventListener("click", async () => {
  const form = new FormData(document.getElementById("book"));
  const body = new URLSearchParams({ place: "Juniper Table", name: String(form.get("name")) });
  await fetch("/act/gone", { method: "POST", body });
  document.getElementById("note").textContent = "Sorry, that time is no longer available. Nothing was booked.";
});
</script>`
    ),
} satisfies Readonly<Record<string, Page>>;

/** How the site answers a write to one of the acting pages' paths, or undefined for any other. */
export function actingWrite(
  method: string,
  path: string
):
  | { readonly status: number; readonly delayMs: number; readonly to?: string }
  | undefined {
  if (method !== "POST") return undefined;
  switch (path) {
    case "/act/save":
    case "/act/gone":
      return { status: 200, delayMs: 0 };
    case "/act/refuse":
      return { status: 422, delayMs: 0 };
    case "/act/slow":
      return { status: 200, delayMs: 1200 };
    case "/act/slower":
      return { status: 200, delayMs: 3500 };
    case "/act/track":
      return { status: 204, delayMs: 0 };
    case "/act/save-form":
      return { status: 303, delayMs: 0, to: "/act/done?via=form" };
  }
  return undefined;
}
