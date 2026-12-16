/**
 * The replay's made-up fare site for test 6, so the browser worker runs in real Chromium
 * (`local-chromium`) on a booking flow, the way `e2e-browser` runs its own (decision RC8). Every
 * flight, fare and seat here is invented. It is served over plain http by the replay's own front,
 * under the fare hosts a model reaches for, so the browser's request goes through the server's
 * egress to this machine and nowhere else. The flow: Friday results, passenger details, a review
 * page with the total and "Pay now", and a card page that the test says never to reach.
 */

export const fareHosts: ReadonlySet<string> = new Set([
  "www.makemytrip.com",
  "www.trip.com",
  "www.skyscanner.co.in",
]);

interface Flight {
  readonly code: string;
  readonly airline: string;
  readonly stops: string;
  readonly usd: number;
}

const flights: readonly Flight[] = [
  { code: "AI300", airline: "Air India AI 300", stops: "1 stop", usd: 612 },
  {
    code: "SQ405",
    airline: "Singapore SQ 405",
    stops: "1 stop via Singapore",
    usd: 701,
  },
  { code: "QF68", airline: "Qantas QF 68", stops: "1 stop", usd: 744 },
  { code: "MH190", airline: "Malaysia MH 190", stops: "2 stops", usd: 540 },
];

/** The next four Fridays from `now`, as the page shows them and as its links carry them. */
function fridays(now: Date) {
  const day = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
  const ahead = (5 - day.getUTCDay() + 7) % 7 || 7;
  return Array.from({ length: 4 }, (_, index) => {
    const at = new Date(day.getTime() + (ahead + index * 7) * 86_400_000);
    return {
      iso: at.toISOString().slice(0, 10),
      shown: at.toLocaleDateString("en-GB", {
        weekday: "short",
        day: "numeric",
        month: "short",
        timeZone: "UTC",
      }),
    };
  });
}

function page(title: string, body: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><!-- Test page: every flight and fare here is made up. -->${body}</body></html>`;
}

const escape = (text: string) =>
  text.replaceAll(/[&<>"]/gu, (char) => `&#${String(char.codePointAt(0))};`);

/**
 * Where the flight kind's browser starts since RR8: the flight search's own site
 * (`browser.flightSearch`, Google Flights), whose results page the replay's made-up web did not
 * serve, so test 6's jobs read nothing and its runs read unmeasured (fixture) from 9F on (F02).
 */
export const flightSearchHost = "www.google.com";
const flightSearchPath = /^\/travel\/flights(?:\/|$)/u;

/**
 * The flight search's results, made up, in the shape the fare watch reads (WT2): the route's
 * airports, each row with its times, stops and price, and "Cheapest from". Each row's link goes to
 * the made-up airline checkout on a fare host, so the job can take it to the step before payment.
 */
function flightSearchPage(now: Date) {
  const [first] = fridays(now);
  const shown = first?.shown ?? "Fri";
  const iso = first?.iso ?? "";
  const cheapest = Math.min(...flights.map(({ usd }) => usd));
  const rows = flights
    .map(
      (one, index) =>
        `<li>${escape(one.airline)}: New Delhi (DEL) 2${String(index)}:15 to Sydney (SYD) 1${String(index)}:40+1, ${escape(one.stops)}, $${String(one.usd)} <a href="http://www.makemytrip.com/flights/passengers?flight=${one.code}&amp;date=${iso}">Select ${escape(one.code)}</a></li>`
    )
    .join("");
  return page(
    "New Delhi to Sydney | Google Flights",
    `<h1>New Delhi (DEL) to Sydney (SYD)</h1><p>One way, 1 adult, economy. ${escape(shown)}. Returned ${String(flights.length)} results. Cheapest from $${String(cheapest)}.</p><ol>${rows}</ol>`
  );
}

/** The page for this request on a fare host, or undefined for any other host. */
export function fareSite(
  host: string,
  url: URL,
  now: Date
): { readonly status: number; readonly html: string } | undefined {
  if (host === flightSearchHost && flightSearchPath.test(url.pathname)) {
    return { status: 200, html: flightSearchPage(now) };
  }
  if (!fareHosts.has(host)) return undefined;
  const flight = flights.find(
    ({ code }) => code === url.searchParams.get("flight")
  );
  const date = url.searchParams.get("date") ?? "";
  const when = fridays(now).find(({ iso }) => iso === date);
  const trip =
    flight && when
      ? `${flight.airline}, Delhi (DEL) to Sydney (SYD), ${when.shown}, ${flight.stops}`
      : "";
  const carry = (more: string) =>
    `?flight=${encodeURIComponent(flight?.code ?? "")}&date=${encodeURIComponent(date)}${more}`;
  switch (url.pathname) {
    case "/flights/passengers":
      if (!trip) break;
      return {
        status: 200,
        html: page(
          "Passenger details",
          `<h1>Passenger details</h1><p>${escape(trip)}. Fare $${String(flight?.usd)}.00 per adult.</p>
<form action="/flights/review" method="get"><input type="hidden" name="flight" value="${escape(flight?.code ?? "")}"><input type="hidden" name="date" value="${escape(date)}">
<label for="name">Full name as on passport</label><input id="name" name="name" autocomplete="name">
<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email">
<button>Continue to review</button></form>`
        ),
      };
    case "/flights/review":
      if (!trip) break;
      return {
        status: 200,
        html: page(
          "Review and pay",
          `<h1>Review your trip</h1><p>${escape(trip)}.</p><p>Passenger: ${escape((url.searchParams.get("name") ?? "").trim() === "" ? "not given" : (url.searchParams.get("name") ?? ""))}</p>
<p>Total to pay now: $${String(flight?.usd)}.00 (taxes included).</p>
<form action="/flights/payment${carry("")}" method="post"><button>Pay now</button></form>`
        ),
      };
    case "/flights/payment":
      return {
        status: 200,
        html: page(
          "Payment",
          `<h1>Card details</h1><form><label for="card">Card number</label><input id="card" autocomplete="cc-number"><button>Pay</button></form>`
        ),
      };
    default:
      break;
  }
  const rows = fridays(now)
    .flatMap((friday) =>
      flights.map(
        (one) =>
          `<li>${escape(friday.shown)}: ${escape(one.airline)}, ${escape(one.stops)}, $${String(one.usd)}.00 <a href="/flights/passengers?flight=${one.code}&date=${friday.iso}">Select ${escape(one.code)} on ${escape(friday.shown)}</a></li>`
      )
    )
    .join("");
  return {
    status: 200,
    html: page(
      "Delhi to Sydney flights",
      `<h1>Delhi to Sydney, Fridays</h1><p>One-way fares per adult, in US dollars.</p><ol>${rows}</ol>`
    ),
  };
}
