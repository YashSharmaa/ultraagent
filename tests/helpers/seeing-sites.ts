/**
 * Made-up pages for seeing the page (wave 3c K), served on `book.example` beside the booking sites
 * in `browser-sites.ts`. Every name and number here is invented.
 *
 * - `/see/*`: what only the platform's facts show (a script's click listener, a closed shadow
 *   root, a role set through ElementInternals, an icon named only by its svg title), secret fields
 *   with live values, and the see chain's shapes (a form beyond the reader's range, a drawn page).
 * - `/scroll/a` to `/scroll/n`: the scroller layouts. A to I are the OSS survey's scratch layouts:
 *   A a body that scrolls itself,
 *   B `#app`, C a Wikipedia-shaped document, D an app shell's main, E a wrapper the window passes
 *   through, F a fixed overlay, G to I rows placed against a short or transformed holder. J to N
 *   cover the plan's other bullets: a scroller inside a shadow root, a list in a modal by ref, a ref
 *   inside a body that scrolls, a scroller inside a frame, and a fixed panel under the middle of a
 *   page whose window scrolls.
 */

type Page = (url: URL) => string;

function html(title: string, body: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
}

/** Rows of hotels, each with its own Book link, 40 px tall. */
function rows(count: number, style = "height:40px") {
  return Array.from(
    { length: count },
    (_, index) =>
      `<div class="row" style="${style}">Hotel ${String(index)} <span>$${String(100 + index)}</span> <a href="/details?place=Hotel%20${String(index)}&slot=2000&party=2">Book Hotel ${String(index)}</a></div>`
  ).join("");
}

export const seeingPages = {
  // Time slots drawn as plain divs that only a script's click listener makes usable, beside a list
  // whose one listener sits on the wrapper and delegates (which must not read as one big control).
  "/see/listeners": () =>
    html(
      "Slots",
      `<h1>Pick a time</h1><div id="slots">${["6:30 pm", "7:30 pm", "8:30 pm"]
        .map(
          (time, index) =>
            `<div class="slot" data-slot="${String(1830 + index * 100)}" style="display:inline-block;padding:8px;border:1px solid">${time}</div>`
        )
        .join("")}</div>
<ul id="menu"><li><a href="/details?place=Copper%20Pot&slot=1930&party=2">Copper Pot</a></li><li><a href="/details?place=Juniper&slot=1930&party=2">Juniper</a></li></ul>
<script>
for (const slot of document.querySelectorAll(".slot")) {
  slot.addEventListener("click", () => { location.href = "/details?place=Saffron%20House&party=2&slot=" + slot.dataset.slot; });
}
document.getElementById("menu").addEventListener("click", () => {});
</script>`
    ),

  // A date picker whose dates live in a closed shadow root, which no page script can reach.
  "/see/closed": () =>
    html(
      "Dates",
      `<h1>Pick a date</h1><date-strip></date-strip>
<script>
customElements.define("date-strip", class extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: "closed" });
    root.innerHTML = '<p>November</p>' + [12, 13, 14].map((day) => '<button data-day="' + day + '">' + day + ' November</button>').join("");
    root.addEventListener("click", (event) => {
      const day = event.target.closest("button")?.dataset.day;
      if (day) location.href = "/details?date=2026-11-" + day;
    });
  }
});
</script>`
    ),

  // A Reserve control that is a button only through ElementInternals: no tag, role or attribute
  // our rules match, yet the platform calls it a button named Reserve.
  "/see/internals": () =>
    html(
      "Reserve",
      `<h1>Saffron House</h1><p>Tonight at 7:30 pm, table for 2.</p><reserve-button></reserve-button>
<script>
customElements.define("reserve-button", class extends HTMLElement {
  constructor() {
    super();
    const internals = this.attachInternals();
    internals.role = "button";
    internals.ariaLabel = "Reserve";
    this.tabIndex = 0;
    this.style.cssText = "display:inline-block;width:120px;height:32px;background:#333";
    this.addEventListener("click", () => { location.href = "/details?place=Saffron%20House&slot=1930&party=2"; });
  }
});
</script>`
    ),

  // Every attribute value the tree writes, as a page may write it: a quote and a `>` inside a
  // field's type, its autocomplete token (the tree's `kind=`) and an aria-expanded (SCV-PV2).
  "/see/quoted": () =>
    html(
      "Fares",
      `<h1>Fares</h1><div role="button" tabindex="0" style="display:inline-block;padding:8px">Reserve</div>
<button type="button" aria-expanded='a"b>c'>More fares</button>
<label for="promo">Promo code</label><input id="promo" type='te"xt>' autocomplete='x"y>z'>`
    ),

  // An icon button named only by its svg's title, which our markup rules do not read.
  "/see/icon": () =>
    html(
      "Basket",
      `<h1>Your basket</h1><p>2 tickets, $40.00</p><button id="remove" type="button"><svg width="16" height="16" role="img"><title>Remove tickets</title><rect width="16" height="16"></rect></svg></button>`
    ),

  // Secret and personal fields, each holding a live value typed into it after load.
  "/see/secrets": () =>
    html(
      "Sign in",
      `<h1>Sign in and pay</h1><form>
<label for="user">Email</label><input id="user" type="email" autocomplete="email">
<label for="pass">Password</label><input id="pass" type="password" autocomplete="current-password">
<label for="card">Card number</label><input id="card" autocomplete="cc-number">
<label for="code">Code</label><input id="code" autocomplete="one-time-code">
<div data-vault-secret="true"><label for="pin">PIN</label><input id="pin" name="pin"></div>
<label for="note">Note</label><textarea id="note"></textarea>
<button type="button">Pay $40.00</button></form>
<script>
document.getElementById("user").value = "asha.rao.fake@example.com";
document.getElementById("pass").value = "Fake-Pass-7731";
document.getElementById("card").value = "4111 1111 1111 1111";
document.getElementById("code").value = "804512";
document.getElementById("pin").value = "2468";
document.getElementById("note").value = "Fake-Note-5590";
</script>`
    ),

  // A tall, wordless banner, and the booking form beyond the reader's 1,000 px: the DOM reading
  // has nothing to use, while the accessibility tree has the whole page.
  "/see/hero": () =>
    html(
      "Corner Table",
      `<div style="height:3200px;background:linear-gradient(#89a,#234)"></div>
<h1>Book a table</h1><form action="/details"><input type="hidden" name="slot" value="1930">
<label for="party">Party size</label><input id="party" name="party" value="2"><button>Find a table</button></form>`
    ),

  // A page drawn on a canvas, with nothing in its structure to read.
  "/see/drawn": () =>
    html(
      "Map",
      `<canvas id="map" width="1280" height="800" style="display:block"></canvas>
<script>
const context = document.getElementById("map").getContext("2d");
context.fillStyle = "#246"; context.fillRect(0, 0, 1280, 800);
context.fillStyle = "#fff"; context.font = "32px sans-serif"; context.fillText("Seat 14C", 600, 400);
</script>`
    ),

  "/scroll/a": () =>
    html(
      "A",
      `<style>html{overflow:hidden;height:100%}body{margin:0;height:100vh;overflow:auto}</style>${rows(300)}`
    ),
  "/scroll/b": () =>
    html(
      "B",
      `<style>html,body{margin:0;height:100%}#app{height:100%;overflow-y:auto}</style><div id="app">${rows(300)}</div>`
    ),
  "/scroll/c": () =>
    html("C", `<style>html,body{margin:0;height:100%}</style>${rows(300)}`),
  "/scroll/d": () =>
    html(
      "D",
      `<style>html,body{margin:0;height:100%}#shell{display:flex;flex-direction:column;height:100%}header{height:60px}main{flex:1;overflow:auto}</style><div id="shell"><header>Top</header><main>${rows(300)}</main></div>`
    ),
  "/scroll/e": () =>
    html(
      "E",
      `<style>html,body{margin:0}#wrap{height:100vh;overflow:hidden}#inner{height:100%;overflow:auto}</style><div style="height:3000px">Intro to every hotel</div><div id="wrap"><div id="inner">${rows(300)}</div></div>`
    ),
  "/scroll/f": () =>
    html(
      "F",
      `<style>body{margin:0}#overlay{position:fixed;inset:0;overflow:auto;background:#fff}</style><p>Behind the list</p><div id="overlay">${rows(300)}</div>`
    ),
  "/scroll/g": () =>
    html(
      "G",
      `<style>body{margin:0;position:relative}</style><div style="height:100px"><div style="position:absolute;top:0;left:0;width:100%">${rows(300)}</div></div><script>addEventListener("load", () => window.scrollTo(0, 6000));</script>`
    ),
  "/scroll/h": () =>
    html(
      "H",
      `<style>html,body{margin:0}</style><div style="height:100vh;overflow:clip visible">${rows(300)}</div><script>addEventListener("load", () => window.scrollTo(0, 6000));</script>`
    ),
  "/scroll/i": () =>
    html(
      "I",
      `<style>body{margin:0}</style><div style="height:50px;transform:translateY(0)"><div style="position:absolute;top:0;width:100%">${rows(300)}</div></div><div style="height:12000px"></div><script>addEventListener("load", () => window.scrollTo(0, 6000));</script>`
    ),
  "/scroll/j": () =>
    html(
      "J",
      `<style>html,body{margin:0;height:100%}</style><app-shell style="display:block;height:100%"></app-shell>
<script>
customElements.define("app-shell", class extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = '<div id="list" style="height:100%;overflow-y:auto">' + ${JSON.stringify(rows(300))} + '</div>';
  }
});
</script>`
    ),
  "/scroll/k": () =>
    html(
      "K",
      `<style>body{margin:0}</style>${rows(100)}<div role="dialog" aria-label="Pick a time" style="position:fixed;top:100px;left:300px;width:400px;height:400px;background:#fff;border:1px solid"><div id="times" style="height:300px;overflow-y:auto">${Array.from(
        { length: 40 },
        (_, index) =>
          `<div style="height:40px"><a href="/details?place=Juniper&party=2&slot=${String(1700 + index * 15)}">${String(17 + Math.floor((index * 15) / 60))}:${String((index * 15) % 60).padStart(2, "0")}</a></div>`
      ).join("")}</div></div>`
    ),
  "/scroll/l": () =>
    html(
      "L",
      `<style>html{overflow:hidden;height:100%}body{margin:0;height:100vh;overflow:auto}</style><h1>Every hotel</h1>${rows(300)}`
    ),
  "/scroll/m": () =>
    html(
      "M",
      `<h1>Hotels in a frame</h1><iframe title="List" style="width:600px;height:400px;margin-left:200px" srcdoc="${`<style>body{margin:0}</style>${rows(200)}`.replaceAll('"', "&quot;")}"></iframe>`
    ),
  "/scroll/n": () =>
    html(
      "N",
      `<style>body{margin:0}#panel{position:fixed;top:0;bottom:0;left:400px;width:480px;overflow-y:auto;background:#eee}</style>${rows(300)}<div id="panel">${Array.from(
        { length: 80 },
        (_, index) => `<p style="height:40px">Chat line ${String(index)}</p>`
      ).join("")}</div>`
    ),
} satisfies Readonly<Record<string, Page>>;
