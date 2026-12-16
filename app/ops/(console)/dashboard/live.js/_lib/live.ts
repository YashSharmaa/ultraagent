/**
 * The dashboard's one script (F43, decision OPS3-1). It reads the operator API's 5-second stream
 * (`/ops/api/v1/stream`, decision OV11) and writes its last-5-minutes figures into the Live panel
 * through `textContent` alone, so nothing the stream says can become markup. The page loads it as
 * a file from this origin (`/ops/dashboard/live.js`), which the console's policy
 * (`default-src 'self'`) allows with no nonce and no inline script. A closed minute re-reads the
 * page for its windowed panels, and a sitting that ends re-reads it to the sign-in. With scripts
 * off, the page's own 30-second refresh does all of this.
 *
 * It is one function with nothing from outside it, because the route serves its source text
 * (`dashboardLiveSource`), as the sign-up page's script is (TV1).
 */

/**
 * A `tick` frame as the stream sends it for the overview topic (OV11's wire contract to a
 * browser; `viewOf` in the stream's poller writes it): aggregates and codes only.
 */
interface TickFrame {
  readonly at: string;
  readonly market: string | null;
  readonly small: boolean;
  readonly topics: {
    readonly overview?: {
      readonly turns: number;
      readonly turnsFailed: number;
      readonly inbound: number;
      readonly failures: number;
      readonly calls: number;
      readonly knownMicros: number;
      readonly unknownCalls: number;
      readonly peopleActiveNow: number | string;
    };
  };
}

/* The route serves this function's own text, so every helper it uses is inside it. */
function dashboardLive(): void {
  const root = document.querySelector("[data-live-stream]");
  const address = root?.getAttribute("data-live-stream");
  if (!root || !address || !("EventSource" in window)) return;
  const source = new EventSource(address);

  /** Our own stream's frame, or nothing for anything that is not one. */
  const frameOf = (text: string): TickFrame | undefined => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (
      !(parsed instanceof Object) ||
      !("topics" in parsed) ||
      !("at" in parsed)
    ) {
      return undefined;
    }
    // SAFETY: only ever our own stream's `tick`, written by this same build's poller as the
    // frame above, whose `topics` and `at` are there.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Our own server's JSON.
    return parsed as TickFrame;
  };
  const show = (name: string, text: string) => {
    for (const element of root.querySelectorAll(`[data-live="${name}"]`)) {
      element.textContent = text;
    }
  };
  const count = (value: number) =>
    Number.isFinite(value)
      ? Math.round(value).toLocaleString("en-US")
      : "too few";
  const money = (micros: number, floor: boolean) => {
    if (!Number.isFinite(micros)) return "too few";
    const dollars = micros / 1_000_000;
    const shown =
      dollars !== 0 && Math.abs(dollars) < 1
        ? `$${dollars.toFixed(4)}`
        : `$${dollars.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
    return floor ? `at least ${shown}` : shown;
  };

  source.addEventListener("tick", (event) => {
    const frame = frameOf(String(event.data));
    const overview = frame?.topics.overview;
    if (!frame || !overview) return;
    show("turns", count(overview.turns));
    show("turns-failed", count(overview.turnsFailed));
    show("inbound", count(overview.inbound));
    show(
      "people",
      overview.peopleActiveNow === "<5"
        ? "under 5"
        : count(Number(overview.peopleActiveNow))
    );
    show("spent", money(overview.knownMicros, overview.unknownCalls > 0));
    show("unpriced", count(overview.unknownCalls));
    show("failures", count(overview.failures));
    show("calls", count(overview.calls));
    // A market under 5 testers and public is never shown alone: the stream sends every market's.
    show(
      "scope",
      frame.small
        ? "every market (too few in this one to show it alone)"
        : (frame.market ?? "every market")
    );
    show("at", `${frame.at.slice(11, 19)} UTC`);
    root.setAttribute("data-live-state", "live");
  });
  source.addEventListener("minute", () => {
    window.location.reload();
  });
  source.addEventListener("expired", () => {
    source.close();
    window.location.reload();
  });
  source.addEventListener("error", () => {
    root.setAttribute("data-live-state", "reconnecting");
  });
}

/** What the route serves: the function's own text, run once. */
export const dashboardLiveSource = `(${String(dashboardLive)})();`;
