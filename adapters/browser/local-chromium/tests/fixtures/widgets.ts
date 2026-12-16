/**
 * Made-up pages for the field ladder's tests (BW27 to BW29), written here, modelled on how sites
 * build these widgets and copied from none: fields that take text only once pressed, a face drawn
 * over a hidden select, a styled checkbox, a city field that takes only a chosen suggestion (an ARIA
 * combobox, a plain list of boxes, a list in a portal at the end of the page, and one whose list
 * loads late), and three shapes of date field (native, typed in the page's format, a calendar grid
 * walked month by month). Each page's script is ours and runs only in the test's own Chromium.
 */

const head = (title: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>
body{font-family:sans-serif;margin:24px}
.cover{position:fixed;inset:0;background:rgba(0,0,0,.4)}
.drop{border:1px solid #888;background:#fff;width:320px}
.drop>div{padding:6px;cursor:pointer}
.portal{position:absolute;border:1px solid #888;background:#fff;width:320px}
.portal>div{padding:6px;cursor:pointer}
.face{display:inline-block;border:1px solid #888;padding:6px;min-width:160px;cursor:pointer}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.box{display:inline-block;padding:6px;border:1px solid #888}
.cal{border:1px solid #888;padding:8px;width:320px}
.cal button.day{width:40px}
</style></head><body>`;

/** Fields that take nothing at once: each says why by code, or takes its text by the ladder. */
export const fieldsPage = `${head("Passenger details")}
<h1>Passenger details</h1>
<form onsubmit="return false">
<label>First name <input id="first" readonly placeholder="Tap to type"></label>
<div id="cityface" role="textbox" tabindex="0" aria-label="Home city">Tap to enter your city</div>
<div id="notes" contenteditable="true" aria-label="Notes" style="border:1px solid #888;min-height:24px"></div>
<label>Promo code <input id="promo"></label>
<button type="button" id="nopromo">I have no promo code</button>
<label>Locked <input id="locked" disabled></label>
<label>Under the box <input id="under"></label>
<button type="button" id="plain">Just a button</button>
</form>
<p id="said"></p>
<script>
const first = document.getElementById("first");
first.addEventListener("pointerdown", () => first.removeAttribute("readonly"));
const face = document.getElementById("cityface");
face.addEventListener("click", () => {
  const input = document.createElement("input");
  input.id = "city";
  input.setAttribute("aria-label", "Home city");
  face.replaceWith(input);
  input.focus();
});
document.getElementById("nopromo").addEventListener("click", () => {
  document.getElementById("promo").style.visibility = "hidden";
});
// A loading box the page lays over one field, as a fare panel does while it refreshes.
const under = document.getElementById("under");
const cover = document.createElement("div");
cover.className = "loading";
cover.textContent = "Loading fares";
const rect = under.getBoundingClientRect();
cover.style.position = "absolute";
cover.style.background = "#eee";
cover.style.left = rect.left + scrollX - 4 + "px";
cover.style.top = rect.top + scrollY - 4 + "px";
cover.style.width = rect.width + 8 + "px";
cover.style.height = rect.height + 8 + "px";
document.body.append(cover);
</script></body></html>`;

/** A cabin select drawn by the site over a hidden native one, and a styled checkbox. */
export const choicesPage = `${head("Cabin")}
<h1>Choose a cabin</h1>
<select id="native" style="display:none" aria-label="Cabin (native)">
<option value="Y">Economy</option><option value="W">Premium economy</option><option value="J">Business</option>
</select>
<div class="face" id="face" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="cabins" aria-label="Cabin" tabindex="0">Economy</div>
<ul role="listbox" id="cabins" hidden>
<li role="option" data-value="Y">Economy</li>
<li role="option" data-value="W">Premium economy</li>
<li role="option" data-value="J">Business</li>
</ul>
<p><label>Bags <select id="bags">
<option>No bag</option><option>One bag</option><option>Two bags</option>
</select></label>
<span class="face" id="bagsface" hidden>No bag</span>
<button type="button" id="compact">Compact view</button></p>
<p><label class="box"><input type="checkbox" id="terms" class="sr"> I have read the fare rules</label></p>
<p id="said"></p>
<script>
const face = document.getElementById("face");
const list = document.getElementById("cabins");
const native = document.getElementById("native");
face.addEventListener("click", () => {
  const open = list.hidden;
  list.hidden = !open;
  face.setAttribute("aria-expanded", String(open));
});
list.addEventListener("click", (event) => {
  const option = event.target.closest("[role=option]");
  if (!option) return;
  for (const other of list.children) other.removeAttribute("aria-selected");
  option.setAttribute("aria-selected", "true");
  face.textContent = option.textContent;
  native.value = option.dataset.value;
  list.hidden = true;
  face.setAttribute("aria-expanded", "false");
});
const bags = document.getElementById("bags");
const bagsFace = document.getElementById("bagsface");
bags.addEventListener("change", () => {
  bagsFace.textContent = "Bags: " + bags.selectedOptions[0].textContent;
});
// The site's own face goes over the native select, which stays in the page, hidden.
document.getElementById("compact").addEventListener("click", () => {
  bags.style.display = "none";
  bagsFace.hidden = false;
});
</script></body></html>`;

const cities = [
  ["DEL", "Delhi (DEL) Indira Gandhi International"],
  ["DSB", "Delhi Cantt (DSB) Railway Airfield"],
  ["DEN", "Denver (DEN) International"],
  ["SYD", "Sydney (SYD) Kingsford Smith"],
  ["BOM", "Mumbai (BOM) Chhatrapati Shivaji"],
] as const;

/**
 * A departure city field that rejects free text and takes only a chosen suggestion, as an
 * airline's search does: Search says "Please enter the correct departure city!" unless a city was
 * picked from the list. `how` is the list's shape; `lateMs` how long the list takes to come.
 */
export function cityPage(how: "aria" | "rows" | "portal", lateMs = 0): string {
  const field =
    how === "aria"
      ? `<input id="from" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="from-list" aria-label="Departure city" autocomplete="off"><ul role="listbox" id="from-list" hidden></ul>`
      : `<input id="from" aria-label="Departure city" autocomplete="off"><div id="from-list"></div>`;
  return `${head("Book a flight")}
<h1>Book a flight</h1>
<form id="search" onsubmit="return false">
<label>From ${field}</label>
<button type="submit" id="go">Search</button>
</form>
<p id="said" role="status"></p>
<script>
const cities = ${JSON.stringify(cities)};
const how = ${JSON.stringify(how)};
const lateMs = ${String(lateMs)};
const field = document.getElementById("from");
let list = document.getElementById("from-list");
let chosen = "";
let active = -1;
if (how === "portal") {
  list.remove();
  list = document.createElement("div");
  list.className = "portal";
  list.id = "from-portal";
  list.hidden = true;
  document.body.append(list);
}
if (how === "rows") list.className = "drop";
const rows = () => [...list.children];
const close = () => {
  list.replaceChildren();
  list.hidden = true;
  active = -1;
  if (how === "aria") field.setAttribute("aria-expanded", "false");
};
const pick = (row) => {
  field.value = row.textContent;
  chosen = row.dataset.code;
  close();
};
const draw = (typed) => {
  const wanted = typed.trim().toLowerCase();
  list.replaceChildren();
  if (wanted === "") { close(); return; }
  for (const [code, name] of cities) {
    if (!name.toLowerCase().includes(wanted)) continue;
    const row = document.createElement(how === "aria" ? "li" : "div");
    if (how === "aria") row.setAttribute("role", "option");
    row.dataset.code = code;
    row.textContent = name;
    list.append(row);
  }
  list.hidden = list.children.length === 0;
  if (how === "aria") field.setAttribute("aria-expanded", String(!list.hidden));
  if (how === "portal") {
    const box = field.getBoundingClientRect();
    list.style.left = box.left + scrollX + "px";
    list.style.top = box.bottom + scrollY + 2 + "px";
  }
};
field.addEventListener("input", () => {
  chosen = "";
  const typed = field.value;
  if (lateMs > 0) setTimeout(() => { if (field.value === typed) draw(typed); }, lateMs);
  else draw(typed);
});
// One listener on the list for every row's press, as a framework's root listener is.
list.addEventListener("click", (event) => {
  const row = event.target.closest("[data-code]");
  if (row) pick(row);
});
field.addEventListener("keydown", (event) => {
  const all = rows();
  if (event.key === "ArrowDown" && all.length > 0) {
    active = Math.min(all.length - 1, active + 1);
    for (const [at, row] of all.entries()) row.toggleAttribute("aria-selected", at === active);
    event.preventDefault();
  } else if (event.key === "Enter" && active >= 0 && all[active]) {
    pick(all[active]);
    event.preventDefault();
  }
});
document.getElementById("search").addEventListener("submit", () => {
  document.getElementById("said").textContent = chosen === ""
    ? "Please enter the correct departure city!"
    : "Searching flights from " + chosen;
});
</script></body></html>`;
}

/** Three date fields: a native one, one typed as DD/MM/YYYY, and a check-in field with a calendar. */
export const datesPage = `${head("Dates")}
<h1>When are you travelling?</h1>
<label>Return <input type="date" id="native" aria-label="Return date"></label>
<label>Travel date <input id="typed" placeholder="DD/MM/YYYY"></label>
<label>Check-in <input id="checkin" readonly aria-label="Check-in date" placeholder="Choose a day"></label>
<div id="cal" class="cal" role="dialog" aria-label="Choose a check-in day" hidden>
<button type="button" id="back" aria-label="Previous month">‹</button>
<span id="month" class="month-title"></span>
<button type="button" id="next" aria-label="Next month">›</button>
<div role="grid" id="days"></div>
</div>
<p id="said"></p>
<script>
const names = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const weekdays = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const short = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
let year = 2026, month = 11;
const checkin = document.getElementById("checkin");
const cal = document.getElementById("cal");
const days = document.getElementById("days");
const draw = () => {
  document.getElementById("month").textContent = names[month] + " " + year;
  days.replaceChildren();
  const count = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  for (let day = 1; day <= count; day += 1) {
    const at = new Date(Date.UTC(year, month, day));
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "day";
    cell.textContent = String(day);
    cell.setAttribute("aria-label", weekdays[at.getUTCDay()] + ", " + names[month] + " " + day + ", " + year);
    // Days before 1 December 2026 are past, and cannot be chosen.
    if (year === 2026 && month === 10) cell.disabled = true;
    cell.addEventListener("click", () => {
      checkin.value = day + " " + short[month] + " " + year;
      cal.hidden = true;
    });
    days.append(cell);
  }
};
checkin.addEventListener("click", () => { cal.hidden = false; draw(); });
document.getElementById("next").addEventListener("click", () => {
  month += 1; if (month > 11) { month = 0; year += 1; } draw();
});
document.getElementById("back").addEventListener("click", () => {
  month -= 1; if (month < 0) { month = 11; year -= 1; } draw();
});
</script></body></html>`;
