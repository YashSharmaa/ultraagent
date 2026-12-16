/**
 * Hosted browsers from Kernel, over its HTTP API. Every market denies it until its position on
 * training and retention is on record in the declaration, so this has met a fake and nothing
 * else. Pages are read and acted on with the same fixed programs local Chromium runs, sent to
 * the vendor's own Playwright endpoint, so nothing a model wrote is ever sent there.
 *
 * After a site dropped our own browser (decision BR2), it says what it is, as ours does (BR1).
 * Never with its stealth flag: that turns on the vendor's challenge solver, and nothing here
 * solves a challenge.
 */
import { z } from "zod";
import {
  everyFieldSelector,
  inPage,
  markTypedFields,
  maskColour,
  maskedSelector,
  readPage,
  readTarget,
  refAttribute,
  typedAttribute,
} from "@core/ports/browser-page";
import type { PageReading, TargetReading } from "@core/ports/browser-page";
import {
  BrowserGoneError,
  BrowserRefusedError,
  BrowserSiteRefusedError,
  honestUserAgent,
} from "@core/ports/browser";
import type {
  BrowserPort,
  BrowserSession,
  PageAction,
} from "@core/ports/browser";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import { kernelPrice } from "./prices";

const adapterId = "kernel";
const baseUrl = "https://api.onkernel.com";
const maxText = 6000;
/** The page's lines, as a bound press's question reads them (decision VC3, BA-LINES-FIELD). */
const maxLines = 12_000;
const maxElements = 150;

const browserSchema = z.looseObject({
  session_id: z.string(),
  created_at: z.string(),
  cdp_ws_url: z.string(),
  deleted_at: z.string().optional(),
  viewport: z.looseObject({ width: z.number(), height: z.number() }).optional(),
});
type KernelBrowser = z.infer<typeof browserSchema>;

const executedSchema = z.looseObject({
  success: z.boolean(),
  result: z.unknown().optional(),
  error: z.string().optional(),
});

/**
 * Chromium's words for a site that dropped, reset or refused the connection, as local Chromium
 * reads them (decision IX1): said as the site refusing the browser, never as a fault of ours.
 */
const droppedByTheSite =
  /net::ERR_(?:CONNECTION_(?:CLOSED|RESET|REFUSED|ABORTED)|EMPTY_RESPONSE|HTTP2_PROTOCOL_ERROR|SSL_PROTOCOL_ERROR|INVALID_HTTP_RESPONSE)\b/u;

/** A request body. A field left undefined is left off the wire by JSON itself. */
type WireBody = Readonly<Record<string, JsonValue | undefined>>;

const optionalText = z.string().optional();
const optionalFlag = z.boolean().optional();

/** What the shared page program hands back, checked on the way in like any vendor answer. */
const readingSchema = z.object({
  url: z.string(),
  title: z.string(),
  text: z.string(),
  elements: z.array(
    z.object({
      ref: z.string(),
      role: z.string(),
      name: z.string(),
      value: optionalText,
      checked: optionalFlag,
      disabled: optionalFlag,
      secret: optionalFlag,
      fieldKind: optionalText,
    })
  ),
  captcha: z.boolean(),
  twoFactor: z.boolean(),
  login: z.boolean(),
  canvas: z.boolean(),
  fingerprint: z.string(),
  textChars: z.number().int().nonnegative().optional(),
  lines: optionalText,
  linesCut: optionalFlag,
  frames: z.number().int().nonnegative().optional(),
});

const targetSchema = z
  .object({
    ref: optionalText,
    role: z.string(),
    name: z.string(),
    origin: z.string(),
    fieldKind: optionalText,
    secret: optionalFlag,
    enabled: z.boolean(),
    pageText: z.string(),
    submits: optionalText,
    field: z.enum(["text", "choice"]).optional(),
    documentText: optionalText,
    // Where the page is, so a link to its own address is read as a button (BR4, BR11).
    path: optionalText,
    search: optionalText,
    goesTo: optionalText,
    // Where a link off the page's own origin goes (KF5, cold audit 100).
    goesToOrigin: optionalText,
  })
  .nullable();

function sessionOf(browser: KernelBrowser): BrowserSession {
  return {
    id: browser.session_id,
    createdAt: browser.created_at,
    active: browser.deleted_at === undefined,
    writable: false,
    viewport: browser.viewport,
  };
}

/** One of the shared programs, as a call on the vendor's Playwright endpoint. */
function evaluating<A>(
  program: (argument: A) => PageReading | TargetReading | null,
  argument: A
) {
  return `return await page.evaluate(${JSON.stringify(inPage(program, argument))});`;
}

function refSelector(ref: string) {
  if (!/^e\d{1,6}$/u.test(ref))
    throw new BrowserRefusedError("that is not a ref");
  return `[${refAttribute}="${ref}"]`;
}

function httpAddress(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BrowserRefusedError("that is not an address");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BrowserRefusedError("only http and https can be opened");
  }
  if (url.username || url.password) {
    throw new BrowserRefusedError("an address cannot carry a login");
  }
  return url.href;
}

export function createKernelPort(deps: AdapterDeps): BrowserPort {
  const key = deps.env.KERNEL_API_KEY ?? "";
  /**
   * Each browser this instance opened, while it is open: when, and how many GB a second it bills
   * (`kernelPrice.gb`, SXSY3-6).
   */
  const opened = new Map<
    string,
    { readonly at: number; readonly gb: number }
  >();

  const call = async (
    method: string,
    path: string,
    ctl: Ctl,
    body?: WireBody
  ) => {
    const headers = new Headers({ authorization: `Bearer ${key}` });
    if (body !== undefined) headers.set("content-type", "application/json");
    const response = await deps.fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctl.signal,
    });
    if (response.status === 404) return { gone: true as const };
    if (!response.ok) {
      throw new PortError(
        "browser.vendor_error",
        `The browser vendor answered ${String(response.status)}.`,
        { retryable: response.status >= 500 || response.status === 429 }
      );
    }
    const text = await response.text();
    return {
      gone: false as const,
      value: text === "" ? null : jsonValueSchema.parse(JSON.parse(text)),
    };
  };

  const browserOf = async (id: string, ctl: Ctl) => {
    const answer = await call(
      "GET",
      `/browsers/${encodeURIComponent(id)}`,
      ctl
    );
    if (answer.gone) return null;
    const parsed = browserSchema.safeParse(answer.value);
    return parsed.success ? parsed.data : null;
  };

  /**
   * Closes one browser, and says what it was open for on the accounting seam, in GB-seconds as the
   * vendor bills them (SXSY3-6), whether or not the vendor answered the close: it billed until it
   * shut, and one nobody closes shuts itself at its own timeout. Only a browser this instance
   * opened is said: the others' openings are not known here.
   */
  const close = async (id: string, ctl: Ctl) => {
    const held = opened.get(id);
    opened.delete(id);
    try {
      await call("DELETE", `/browsers/${encodeURIComponent(id)}`, ctl);
    } finally {
      if (held !== undefined) {
        const seconds = Math.max(0, deps.now() - held.at) / 1000;
        ctl.account?.({
          kind: "browser",
          calls: 1,
          memoryGbSeconds: seconds * held.gb,
          state: "finished",
        });
      }
    }
  };

  /** One fixed program in the vendor's browser. Its result is plain data. */
  const run = async <T>(
    id: string,
    code: string,
    result: z.ZodType<T>,
    ctl: Ctl,
    timeoutSec = 20,
    /** For a navigation: the host a dropped connection is said of. */
    going?: string
  ): Promise<T> => {
    const answer = await call(
      "POST",
      `/browsers/${encodeURIComponent(id)}/playwright/execute`,
      ctl,
      { code, timeout_sec: timeoutSec }
    );
    if (answer.gone) throw new BrowserGoneError(id);
    const executed = executedSchema.safeParse(answer.value);
    if (
      going !== undefined &&
      executed.success &&
      !executed.data.success &&
      droppedByTheSite.test(executed.data.error ?? "")
    ) {
      throw new BrowserSiteRefusedError(going);
    }
    const value =
      executed.success && executed.data.success
        ? result.safeParse(executed.data.result)
        : undefined;
    if (!value?.success) {
      throw new PortError(
        "browser.script_failed",
        "The page could not be read.",
        {
          retryable: false,
        }
      );
    }
    return value.data;
  };

  const actionCode = (action: PageAction) => {
    const at = (ref: string) =>
      `page.locator(${JSON.stringify(refSelector(ref))})`;
    switch (action.type) {
      case "navigate":
        return `await page.goto(${JSON.stringify(httpAddress(action.url))}, { waitUntil: "domcontentloaded", timeout: 15000 });`;
      case "back":
        return "await page.goBack({ timeout: 15000 });";
      case "click":
        return `await ${at(action.ref)}.click({ timeout: 5000 });`;
      case "fill":
        return `await ${at(action.ref)}.fill(${JSON.stringify(action.text)}, { timeout: 5000 });`;
      case "select":
        return `await ${at(action.ref)}.selectOption({ label: ${JSON.stringify(action.option)} }, { timeout: 5000 });`;
      case "check":
        return `await ${at(action.ref)}.setChecked(${String(action.checked)}, { timeout: 5000 });`;
      case "press":
        // With a ref, the key goes to that element and to nothing else, or it does not go.
        return action.ref === undefined
          ? `await page.keyboard.press(${JSON.stringify(action.key)});`
          : `{ const target = ${at(action.ref)}; await target.focus({ timeout: 5000 }); if (!(await target.evaluate((node) => node === document.activeElement))) { throw new Error("browser.focus_moved"); } await page.keyboard.press(${JSON.stringify(action.key)}); }`;
    }
    throw new PortUnsupportedError(adapterId, "that action");
  };

  return {
    capabilities: () =>
      Promise.resolve({
        // Its own viewer sees what a person types, so it stays none until BW9 clears.
        liveView: "none",
        nativeAutofill: true,
        scriptsRunBesideBrowser: true,
      }),

    async create(request, ctl) {
      if (request.persistProfile || request.restore) {
        throw new PortUnsupportedError(adapterId, "saved logins");
      }
      // Its browsers go out from the vendor's network, where nothing here can hold one to test
      // sites, so it opens none that has to be (decision RV1). The chain moves on.
      if (request.onlyTestSites !== undefined) {
        throw new PortUnsupportedError(
          adapterId,
          "a browser held to test sites"
        );
      }
      // Nor can it leave through a market's own way out, so where one is set it opens none (BR3).
      if (request.egressProxy !== undefined) {
        throw new PortUnsupportedError(
          adapterId,
          "a browser that leaves through the market's own way out"
        );
      }
      // Nor does anything here stand between its pages and the network, so a browser held to a
      // request policy is not one it can open (F95, CGE4).
      if (request.requestPolicy !== undefined) {
        throw new PortUnsupportedError(
          adapterId,
          "a browser whose pages' own requests are held to a policy"
        );
      }
      // Nor can it stop a redirect's hop to a site the reader's table holds back before it goes,
      // so a browser reading a page in the plain reader's place is not one it opens (SXSY3-14).
      if (request.heldBack !== undefined) {
        throw new PortUnsupportedError(
          adapterId,
          "a browser held to the reader's table at every hop"
        );
      }
      const start =
        request.startUrl === undefined
          ? undefined
          : httpAddress(request.startUrl);
      const headless = request.takeoverExpected !== true;
      // Opened blank, so its first request already says what it is (BR1).
      const answer = await call("POST", "/browsers", ctl, {
        headless,
        // Never the stealth flag: it turns on the vendor's challenge solver, and a challenge is
        // left for a person, whichever way this browser opens.
        stealth: false,
        timeout_seconds: request.idleTimeoutSec ?? 900,
        viewport: request.viewport && { ...request.viewport },
      });
      const created = answer.gone
        ? undefined
        : browserSchema.safeParse(answer.value);
      if (!created?.success) {
        throw new PortError("browser.vendor_error", "No browser came back.", {
          retryable: true,
        });
      }
      const session = sessionOf(created.data);
      // Billed from here until it closes, by the GB a second its kind counts as (SXSY3-6).
      opened.set(session.id, {
        at: deps.now(),
        gb: headless ? kernelPrice.gb.headless : kernelPrice.gb.headful,
      });
      try {
        // The browser's own words with "Headless" said as a windowed Chrome says it, and our
        // agent token after them, for every request from its page (BR1). No client hint is made
        // up.
        const own = await run(
          session.id,
          "return await page.evaluate(() => navigator.userAgent);",
          z.string().min(1).max(400),
          ctl
        );
        await run(
          session.id,
          `const cdp = await page.context().newCDPSession(page); await cdp.send("Network.setUserAgentOverride", { userAgent: ${JSON.stringify(honestUserAgent(own))} }); return true;`,
          z.literal(true),
          ctl
        );
        if (start !== undefined) {
          await run(
            session.id,
            `await page.goto(${JSON.stringify(start)}, { waitUntil: "domcontentloaded", timeout: 15000 }); return true;`,
            z.literal(true),
            ctl,
            20,
            new URL(start).host
          );
        }
      } catch (cause) {
        await close(session.id, ctl).catch(() => undefined);
        throw cause;
      }
      return session;
    },

    async get(id, ctl) {
      const browser = await browserOf(id, ctl);
      return browser && sessionOf(browser);
    },

    async resize(id, viewport, ctl) {
      const answer = await call(
        "PATCH",
        `/browsers/${encodeURIComponent(id)}`,
        ctl,
        {
          viewport: { ...viewport },
        }
      );
      const resized = answer.gone
        ? undefined
        : browserSchema.safeParse(answer.value);
      if (!resized?.success) throw new BrowserGoneError(id);
      return sessionOf(resized.data);
    },

    destroy: (id, ctl) => close(id, ctl),

    findProfileWriter: () => Promise.resolve(null),

    async debugEndpoint(id, ctl) {
      const browser = await browserOf(id, ctl);
      if (!browser) throw new BrowserGoneError(id);
      return browser.cdp_ws_url;
    },

    async observe(id, ctl) {
      const reading = await run(
        id,
        evaluating(readPage, { maxText, maxElements, maxLines }),
        readingSchema,
        ctl
      );
      return {
        url: reading.url,
        title: reading.title,
        text: reading.text,
        lines: reading.lines,
        // Its frames are not read here at all, so a page that holds one is never read whole.
        whole:
          reading.lines !== undefined &&
          reading.linesCut === false &&
          reading.frames === 0,
        textChars: reading.textChars,
        elements: reading.elements,
        signals: {
          captcha: reading.captcha,
          twoFactor: reading.twoFactor,
          login: reading.login,
          // Its endpoint does not say what the last document answered.
          blocked: false,
          legalNotice: false,
          canvas: reading.canvas,
        },
        fingerprint: reading.fingerprint,
      };
    },

    async target(id, pointer, ctl) {
      if ("ref" in pointer) refSelector(pointer.ref);
      return run(
        id,
        evaluating(readTarget, { pointer, maxText }),
        targetSchema,
        ctl
      );
    },

    async act(id, action, ctl) {
      const code = actionCode(action);
      const before = await run(id, "return page.url();", z.string(), ctl);
      await run(
        id,
        code,
        z.unknown(),
        ctl,
        20,
        action.type === "navigate"
          ? new URL(httpAddress(action.url)).host
          : undefined
      );
      const after = await run(id, "return page.url();", z.string(), ctl);
      return {
        url: after,
        navigated: action.type === "navigate" || before !== after,
      };
    },

    async input(id, actions, ctl) {
      /* oxlint-disable eslint/no-await-in-loop -- Input happens in the order it was given. */
      for (const action of actions) {
        const path = `/browsers/${encodeURIComponent(id)}/computer`;
        switch (action.type) {
          case "click":
            await call("POST", `${path}/click_mouse`, ctl, {
              x: action.x,
              y: action.y,
              button: action.button ?? "left",
            });
            break;
          case "move":
            await call("POST", `${path}/move_mouse`, ctl, {
              x: action.x,
              y: action.y,
            });
            break;
          case "type":
            await call("POST", `${path}/type`, ctl, { text: action.text });
            break;
          case "press":
            await call("POST", `${path}/press_key`, ctl, {
              keys: [...action.keys],
            });
            break;
          case "scroll":
            await call("POST", `${path}/scroll`, ctl, {
              x: 0,
              y: 0,
              delta_x: action.dx,
              delta_y: action.dy,
            });
            break;
          case "wait":
            break;
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
    },

    async capture(id, target, ctl) {
      // Every field holding a value is marked first, and every field is masked if that fails.
      const mark = `const marked = await page.evaluate(${JSON.stringify(inPage(markTypedFields, typedAttribute))}).then(() => true, () => false);`;
      const mask = `[page.locator(marked ? ${JSON.stringify(maskedSelector)} : ${JSON.stringify(everyFieldSelector)}), page.locator("iframe")]`;
      const options = `mask: ${mask}, maskColor: ${JSON.stringify(maskColour)}`;
      const shot =
        target.kind === "ref"
          ? `page.locator(${JSON.stringify(refSelector(target.ref))}).screenshot({ ${options}, type: "png" })`
          : `page.screenshot({ ${options}, fullPage: ${String(target.kind === "full-page")}, type: "png" })`;
      const encoded = await run(
        id,
        `${mark} return (await ${shot}).toString("base64");`,
        z.string(),
        ctl,
        25
      );
      return Uint8Array.from(atob(encoded), (character) =>
        character.charCodeAt(0)
      );
    },

    // Its telemetry stream is not read here.
    async *navigations() {
      await Promise.resolve();
      yield* [];
    },
    // No live view of its own until its terms are on record (decision BW9).
    control: () =>
      Promise.reject(new PortUnsupportedError(adapterId, "a live view")),
    hold: () =>
      Promise.reject(new PortUnsupportedError(adapterId, "a live view")),
    openLiveView: () =>
      Promise.reject(new PortUnsupportedError(adapterId, "a live view")),
    exportSignIn: () =>
      Promise.reject(new PortUnsupportedError(adapterId, "saved logins")),
    readMedia: () =>
      Promise.reject(new PortUnsupportedError(adapterId, "reading pictures")),
    // A card is drawn only by a browser of our own, never by a vendor's.
    renderCard: () =>
      Promise.reject(new PortUnsupportedError(adapterId, "drawing cards")),
  };
}
