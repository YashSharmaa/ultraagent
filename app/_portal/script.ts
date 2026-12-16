/**
 * The sign-up page's one script (P5; decision TV1), in place of a framework's runtime: the page is
 * server-rendered HTML, and this is all that runs on the phone. It asks our server what to show as
 * someone types (`/portal/view`, where the number is read and the gate decided, once). On Continue
 * it sends the number alone (the founder, 2026-11-26; SMS1): where a code by text proves it, to
 * `/portal/code`, then asks the six digits and sends them to `/portal/verify`; where none can be
 * sent, to `/portal/start`, as before (SMS4). Only the right code's answer, or `start`'s, carries a
 * way into the chat, where the number's market is open to them: the buttons become real links then,
 * before the tap, so iOS opens Messages from them, and a computer draws its QR codes from the paths
 * our server made. Where the market is not open to them, the same answer says they are on the
 * waitlist (OBW2), with an email only if they added one, and no link is shown.
 * After a tap it watches for the message that proves the number. It keeps a team pass in session
 * storage, never a cookie (design 1.6), and sets nothing else.
 *
 * It is written as one function with nothing from outside it, because the page carries its source
 * (`portalScriptSource`) under a policy that allows only that text's hash: only the types below are
 * shared with the server, and types leave nothing behind. Every line it fills is the page's own.
 */
import type { PortalCopy } from "@core/portal/copy";
import type { PortalApp } from "@core/portal/routing";
import type {
  CodeAnswer,
  PortalAnswer,
  PortalTapButton,
  PreparedVisit,
  StartAnswer,
  VerifyAnswer,
  VisitLinks,
} from "@core/portal/view";
import type { portalVisitState } from "@db/services/portal";

/** The lines the script fills at run time, which the page carries as data (`#portal-words`). */
export type ScriptWords = Pick<
  PortalCopy,
  | "waiting"
  | "greenBubble"
  | "gotTelegram"
  | "verified"
  | "verifiedPlain"
  | "waitlisted"
  | "declined"
  | "qrTextLine"
  | "qrIphone"
  | "qrAndroid"
  | "openImessage"
  | "openTelegram"
  | "qrHeading"
  | "missingNumber"
  | "needsConsent"
  | "joinedListEmail"
  | "joinedListPlain"
  | "codeSent"
  | "wrongCode"
  | "codeGone"
  | "codeShort"
  | "codeWait"
  | "busy"
  | "held"
  | "denied"
>;

/** Each kind of JSON the script reads, by the type its owner gives it. */
interface OwnJson {
  readonly words: ScriptWords;
  readonly answer: PortalAnswer;
  readonly prepared: PreparedVisit;
  readonly started: StartAnswer;
  readonly coded: CodeAnswer;
  readonly verified: VerifyAnswer;
  readonly status: Awaited<ReturnType<typeof portalVisitState>>;
}

/* The page carries this function's own text, so every helper it uses is inside it. */
export function portalScript(): void {
  const byId = (id: string) => document.getElementById(id);
  const wordsNode = byId("portal-words");
  const field = byId("portal-number");
  const emailField = byId("portal-email");
  const codeField = byId("portal-code");
  const consentBox = byId("portal-consent");
  const countryList = byId("portal-country");
  if (
    wordsNode === null ||
    !(field instanceof HTMLInputElement) ||
    !(emailField instanceof HTMLInputElement) ||
    !(codeField instanceof HTMLInputElement) ||
    !(consentBox instanceof HTMLInputElement) ||
    !(countryList instanceof HTMLSelectElement)
  ) {
    return;
  }

  /** Each kind of our own JSON, and the field its owner always writes, which is read first. */
  const always = {
    words: "waiting",
    answer: "kind",
    prepared: "start",
    started: "state",
    coded: "state",
    verified: "state",
    status: "state",
  } as const;
  const ownJson = <TKind extends keyof OwnJson>(
    kind: TKind,
    text: string
  ): OwnJson[TKind] | undefined => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (!(parsed instanceof Object) || !(always[kind] in parsed)) {
      return undefined;
    }
    // SAFETY: only ever our own page's data block or our own route's answer, both written by this
    // same build from the type `OwnJson` names for this kind, whose own field is there.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Our own server's JSON.
    return parsed as OwnJson[TKind];
  };
  const answerFrom = async <TKind extends keyof OwnJson>(
    kind: TKind,
    response: Response | undefined
  ) =>
    response?.ok === true
      ? ownJson(kind, await response.text().catch(() => ""))
      : undefined;

  const words = ownJson("words", wordsNode.textContent);
  if (words === undefined) return;

  const passKey = "portal-pass";
  const remembered = () => {
    try {
      return window.sessionStorage.getItem(passKey) ?? undefined;
    } catch {
      return undefined;
    }
  };
  const pass =
    new URLSearchParams(window.location.search).get("pass") ?? remembered();
  if (pass !== undefined) {
    try {
      window.sessionStorage.setItem(passKey, pass);
    } catch {
      // Nothing is lost but the convenience.
    }
  }
  const invite = /^\/i\/(inv-[a-z0-9]{12})\/?$/iu
    .exec(window.location.pathname)?.[1]
    ?.toLowerCase();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const languages = navigator.languages.slice(0, 8);
  const viewedAt = Date.now();

  let taps = 0;
  let round = 0;
  let prepared: PreparedVisit | undefined;
  let answer: PortalAnswer | undefined;
  /** The ways into the chat, only from `start`'s answer for a whole form (OBW1). */
  let links: VisitLinks | undefined;
  /**
   * The start tag the visit behind `links` is kept under, which a tap names (OBW6): the page's
   * own for `start`, the fresh one `verify` answered for a proved number (SMS1).
   */
  let linksStart: string | undefined;
  /**
   * The code step offers the chat's own proof once a new code was sent or the number's hour is
   * spent, so a text that never arrives still leaves a way in (SMS4, SMS12).
   */
  let offerChat = false;
  let chosen: string | undefined;
  let phase:
    | "ready"
    | "sending"
    /** The code went, and the page asks its six digits (SMS1). */
    | "code"
    | "checking"
    | "waiting"
    | "verified"
    | "waitlisted"
    | "joined"
    | "declined"
    | "expired" = "ready";
  let waitingApp: PortalApp = "telegram";
  let since = 0;
  let doneLine = "";
  /** What the form still needs, said under it, or nothing. */
  let formLine = "";
  /** What the code step says under its field: a wrong code, or one that is gone. */
  let codeLine = "";
  let asking = 0;
  let watching = 0;
  let typing: ReturnType<typeof setTimeout> | undefined;
  let telling: ReturnType<typeof setTimeout> | undefined;
  let drawnFor = "";
  /**
   * The visit could not be prepared: our server failed, so the way to start again says that, never
   * that it took a while (OB-12).
   */
  let failed = false;

  const fill = (text: string, values: Readonly<Record<string, string>>) =>
    Object.entries(values).reduce(
      (filled, [key, value]) => filled.replaceAll(`{{${key}}}`, value),
      text
    );
  const show = (id: string, on: boolean) => {
    const node = byId(id);
    if (node !== null) node.hidden = !on;
  };
  const say = (id: string, text: string) => {
    const node = byId(id);
    if (node !== null) node.textContent = text;
  };
  const point = (id: string, href: string | undefined) => {
    const node = byId(id);
    if (!(node instanceof HTMLAnchorElement)) return;
    if (href === undefined) node.removeAttribute("href");
    else node.setAttribute("href", href);
  };
  /**
   * Said by the page's one polite announcer, which is on the page from the start (OBW8). Emptied
   * first and filled a moment later, so a line said again, such as the same missing field, is
   * heard again.
   */
  const announce = (text: string) => {
    const node = byId("announce");
    if (node === null) return;
    if (telling !== undefined) clearTimeout(telling);
    node.textContent = "";
    telling = setTimeout(() => {
      telling = undefined;
      node.textContent = text;
    }, 120);
  };
  /**
   * Focus to the first of these that is shown and says something, once the step that held focus
   * has stepped out, so it never falls to the page's body (OBW8). Each is a field, a link, a
   * button, or a line the page gives `tabindex="-1"`, so the Tab key goes on from it in the page's
   * order.
   */
  const land = (...ids: readonly string[]) => {
    for (const id of ids) {
      const node = byId(id);
      if (
        node !== null &&
        node.getClientRects().length > 0 &&
        (node.textContent.trim() !== "" || node instanceof HTMLInputElement)
      ) {
        node.focus();
        return;
      }
    }
  };
  /** What the form still lacks, marked on its own fields for a screen reader (OBW8). */
  const markMissing = (missing: readonly HTMLElement[]) => {
    for (const input of [field, emailField, consentBox, codeField]) {
      if (missing.includes(input)) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    }
  };
  /** Read afresh: a tap or a reply can move the page on while a call is out. */
  const stillWaiting = () => phase === "waiting";
  const appName = (channel: string) =>
    channel === "telegram"
      ? "Telegram"
      : channel === "imessage"
        ? "Messages"
        : "your chat app";

  /** Each app's code for the phone's camera, in the route's order, drawn once per visit. */
  const drawCodes = (order: readonly PortalApp[]) => {
    const box = byId("qr-codes");
    if (box === null || prepared === undefined || links === undefined) return;
    const key = `${prepared.start}:${order.join(",")}`;
    if (key === drawnFor) return;
    drawnFor = key;
    box.replaceChildren();
    const svgSpace = "http://www.w3.org/2000/svg";
    for (const app of order) {
      const picture =
        app === "imessage" ? links.qr.imessage : links.qr.telegram;
      if (picture === undefined) continue;
      const label = app === "imessage" ? words.qrIphone : words.qrAndroid;
      const figure = document.createElement("figure");
      figure.className = "qr";
      const code = document.createElementNS(svgSpace, "svg");
      const side = String(picture.size + 8);
      code.setAttribute("viewBox", `-4 -4 ${side} ${side}`);
      code.setAttribute("role", "img");
      code.setAttribute("aria-label", label);
      code.setAttribute("data-app", app);
      const path = document.createElementNS(svgSpace, "path");
      path.setAttribute("d", picture.path);
      path.setAttribute("fill", "#000");
      path.setAttribute("shape-rendering", "crispEdges");
      code.append(path);
      const caption = document.createElement("figcaption");
      caption.className = "type-caption muted";
      caption.textContent = label;
      figure.append(code, caption);
      box.append(figure);
    }
    show("qr-heading", box.childElementCount > 0);
  };

  const render = () => {
    const done =
      phase === "verified" ||
      phase === "waitlisted" ||
      phase === "joined" ||
      phase === "declined";
    show("form", !done);
    show("done", done);
    if (done) {
      say("done-text", doneLine);
      return;
    }
    const route = answer?.route;
    const device = answer?.device;
    const imessage = links?.imessage;
    const telegram = links?.telegram;
    show("in-app", answer?.inApp === true);
    const line = answer?.line ?? "";
    say("line", line);
    show("line", line !== "");
    show("waiting", phase === "waiting");
    say(
      "waiting-hint",
      waitingApp === "imessage" ? words.greenBubble : words.gotTelegram
    );
    show("again", phase === "expired");
    show("again-expired", !failed);
    show("again-failed", failed);
    // The number until our server has read it (SMS1), then the code step where a code went; the
    // box and the optional email only where it ends on the list (OBW2).
    const coding = phase === "code" || phase === "checking";
    show("fields", links === undefined && phase !== "expired" && !coding);
    show("code-notice", answer?.codes === true);
    show("waitlist-extra", links === undefined && answer?.waitlist === true);
    say("missing", formLine);
    show("missing", formLine !== "");
    show("code-step", links === undefined && coding);
    show("skip-code", links === undefined && coding && offerChat);
    say("code-line", codeLine);
    show("code-line", codeLine !== "");
    const sending = byId("continue");
    if (sending instanceof HTMLButtonElement) {
      sending.disabled = phase === "sending" || prepared === undefined;
    }
    for (const id of ["check-code", "resend-code", "skip-code"]) {
      const button = byId(id);
      if (button instanceof HTMLButtonElement) {
        button.disabled = phase === "checking";
      }
    }
    // A way into the chat only from `start`'s answer, never from what was typed or prepared.
    const primary =
      links !== undefined && route !== undefined ? route.primary : undefined;
    const secondary = route?.secondary ?? [];
    show("open", primary !== undefined);
    show("imessage", primary === "imessage" && imessage !== undefined);
    point("go-imessage", imessage?.ios);
    show("consent-attest", answer?.attest === true);
    show("consent-plain", answer?.attest !== true);
    show("no-training", answer?.noTraining === true);
    show("no-training-telegram", answer?.noTraining === true);
    show("no-training-qr", answer?.noTraining === true);
    show("telegram", primary === "telegram" && telegram !== undefined);
    point("go-telegram", telegram);
    // Wherever Telegram is the main way in, on any device: with iMessage off an iPhone goes there
    // too, and meets the store cold without this line (OB-9).
    show("need-telegram", primary === "telegram");
    show("qr", primary === "qr");
    // Name only the apps this visit can really open (FCS27), each only on proof (PT14): a line
    // or a bot link the visit was given, so a visit not yet given its links names no app, and one
    // with an iMessage line alone names neither sentence's Telegram.
    const namesImessage = links !== undefined && imessage !== undefined;
    const namesTelegram = links !== undefined && telegram !== undefined;
    show("no-phone-both", namesImessage && namesTelegram);
    show("no-phone-telegram", namesTelegram && !namesImessage);
    if (primary === "qr" && route !== undefined) drawCodes(route.qrOrder);
    show(
      "go-telegram-desktop",
      primary === "qr" &&
        secondary.includes("telegram") &&
        telegram !== undefined
    );
    point("go-telegram-desktop", telegram);
    show(
      "mac",
      primary === "qr" &&
        device === "mac" &&
        secondary.includes("imessage") &&
        imessage !== undefined
    );
    point("go-messages-mac", imessage?.ios);
    show("qr-text", primary === "qr" && imessage !== undefined);
    say(
      "qr-text",
      imessage === undefined || prepared === undefined
        ? ""
        : fill(words.qrTextLine, { line: imessage.line, ref: prepared.ref })
    );
    show(
      "use-telegram",
      primary === "imessage" &&
        secondary.includes("telegram") &&
        telegram !== undefined
    );
    point("use-telegram", telegram);
    show("team-pass", answer?.teamPass === true);
  };

  /** The form's own line, under it and said, with focus on the first field it names (OBW8). */
  const tellForm = (line: string, missing: readonly HTMLElement[]) => {
    formLine = line;
    markMissing(missing);
    render();
    announce(line);
    const first = missing[0];
    if (first === undefined) land("continue");
    else first.focus();
  };
  /** The page is done: its one line, said, and focused, since the step that held focus is gone. */
  const finish = (next: "verified" | "waitlisted" | "joined" | "declined") => {
    phase = next;
    render();
    announce(doneLine);
    land("done-text");
  };
  /**
   * Run out: the way to start again, focused where the step that held focus has stepped out
   * (OBW8). A page that runs out as it loads takes no focus: nobody has touched it yet.
   */
  const runOut = (touched: boolean, failing = false) => {
    phase = "expired";
    failed = failing;
    render();
    const held = document.activeElement;
    if (
      touched &&
      (held === null ||
        held === document.body ||
        held.getClientRects().length === 0)
    ) {
      land("again");
    }
  };
  /**
   * The way in has come (OBW1): focus to the first thing of it, the iPhone's consent line above its
   * button, Telegram's button, or the computer's line above its codes, and the action said.
   */
  const opened = () => {
    render();
    const primary = answer?.route?.primary;
    if (primary === "imessage") {
      announce(words.openImessage);
      land("imessage-consent", "go-imessage");
    } else if (primary === "telegram") {
      announce(words.openTelegram);
      land("go-telegram");
    } else if (primary === "qr") {
      // Its heading only where a code was drawn, as the page shows it.
      if (byId("qr-heading")?.hidden === false) announce(words.qrHeading);
      land("qr-lead", "go-telegram-desktop", "go-messages-mac");
    }
  };

  /** What to show for what is typed and chosen now. A later ask wins over an earlier one. */
  const askView = async () => {
    asking += 1;
    const mine = asking;
    const typed = field.value;
    const response = await fetch("/portal/view", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        touch: Math.min(navigator.maxTouchPoints, 64),
        number: typed.trim() === "" ? undefined : typed.slice(0, 40),
        country: chosen,
        zone,
        languages,
        invite,
        pass,
      }),
      cache: "no-store",
      credentials: "same-origin",
    }).catch(() => undefined);
    const read = await answerFrom("answer", response);
    if (read === undefined) return false;
    if (mine !== asking) return true;
    answer = read;
    if (chosen === undefined && read.country !== undefined) {
      countryList.value = read.country;
    }
    render();
    return true;
  };

  /** The visit's tags, and what to show, before anything is typed; again once a visit has run out. */
  const prepare = async () => {
    const [response, viewed] = await Promise.all([
      fetch(`/portal/prepare?round=${String(round)}`, {
        cache: "no-store",
        credentials: "same-origin",
      }).catch(() => undefined),
      askView(),
    ]);
    const ready = await answerFrom("prepared", response);
    if (ready?.start === undefined || !viewed) {
      runOut(round > 0, true);
      return;
    }
    prepared = ready;
    phase = "ready";
    render();
  };

  /** Their message has arrived, or it has not yet: every 2 s, every 5 s after a minute, 30 at most. */
  const watch = () => {
    watching += 1;
    const mine = watching;
    const look = async () => {
      if (mine !== watching || !stillWaiting() || prepared === undefined) {
        return;
      }
      const response = await fetch(
        `/portal/status?w=${encodeURIComponent(prepared.watch)}`,
        { cache: "no-store", credentials: "same-origin" }
      ).catch(() => undefined);
      const status = await answerFrom("status", response);
      if (mine !== watching || !stillWaiting()) return;
      if (status?.state === "verified") {
        const app = appName(status.channel ?? waitingApp);
        doneLine =
          status.callName === undefined
            ? fill(words.verifiedPlain, { app })
            : fill(words.verified, { app, person: status.callName });
        finish("verified");
        return;
      }
      if (status?.state === "waitlisted") {
        doneLine = words.waitlisted;
        finish("waitlisted");
        return;
      }
      if (status?.state === "declined") {
        doneLine = words.declined;
        finish("declined");
        return;
      }
      if (status?.state === "expired" || Date.now() - since > 30 * 60_000) {
        runOut(true);
        return;
      }
      setTimeout(
        () => {
          void look();
        },
        Date.now() - since > 60_000 ? 5000 : 2000
      );
    };
    setTimeout(() => {
      void look();
    }, 2000);
  };

  /** The form as our server reads it, with no name: the page asks none (SMS1). */
  const formBody = (visit: PreparedVisit) => ({
    start: visit.start,
    watch: visit.watch,
    number: field.value.trim().slice(0, 20),
    country: chosen ?? answer?.country,
    email:
      answer?.waitlist === true
        ? emailField.value.trim().slice(0, 320)
        : undefined,
    consent: answer?.waitlist === true && consentBox.checked,
    zone,
    languages,
    device: answer?.device ?? "other",
    invite,
    taps: Math.min(taps, 200),
    msSinceView: Math.min(Date.now() - viewedAt, 24 * 60 * 60 * 1000),
    pass,
  });
  const post = (
    path: string,
    body: ReturnType<typeof formBody> & { readonly code?: string }
  ) =>
    fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      credentials: "same-origin",
    }).catch(() => undefined);
  /** Every answer of ours is read, a 400 or 429 that says why included. */
  const readOwn = async <TKind extends keyof OwnJson>(
    kind: TKind,
    response: Response | undefined
  ) =>
    response === undefined
      ? undefined
      : ownJson(kind, await response.text().catch(() => ""));
  /** On the list: with the email they added, the line that promises one; else the one that does not. */
  const joined = () => {
    doneLine =
      emailField.value.trim() === ""
        ? words.joinedListPlain
        : words.joinedListEmail;
    finish("joined");
  };
  /** The code step's own line, said, with focus where it can be acted on (OBW8). */
  const tellCode = (line: string, focus: string) => {
    codeLine = line;
    render();
    announce(line);
    land(focus);
  };

  /** No code here: the number to `start`, which answers the links or the waitlist (SMS4, OBW2). */
  const startWithout = async (visit: PreparedVisit) => {
    const started = await readOwn(
      "started",
      await post("/portal/start", formBody(visit))
    );
    phase = "ready";
    // Continue was disabled while it was out, so focus is placed again on every answer (OBW8).
    if (started?.state === "open") {
      links = started.links;
      linksStart = visit.start;
      opened();
    } else if (started?.state === "joined") {
      joined();
    } else if (started?.state === "expired") {
      runOut(true);
    } else if (started?.state === "missing") {
      tellForm(words.missingNumber, [field]);
    } else if (started?.state === "needs_consent") {
      tellForm(words.needsConsent, [consentBox]);
    } else if (started?.state === "held") {
      tellForm(words.held, []);
    } else if (started?.state === "denied") {
      tellForm(words.denied, []);
    } else {
      tellForm(words.busy, []);
    }
  };

  /**
   * Continue: the number to our server. Where a code by text proves it here, the code goes and the
   * page asks for it (SMS1); where none can go, the page goes on by `start` (SMS4). A new code from
   * the code step comes here too.
   */
  const proceed = async () => {
    if (prepared === undefined || phase === "sending" || phase === "checking") {
      return;
    }
    const visit = prepared;
    // The number as typed now, so a tap straight after typing is read with it.
    if (typing !== undefined) {
      clearTimeout(typing);
      typing = undefined;
      await askView();
    }
    if (field.value.trim() === "" || answer?.kind === "invalid") {
      phase = "ready";
      tellForm(words.missingNumber, [field]);
      return;
    }
    if (answer?.waitlist === true && !consentBox.checked) {
      phase = "ready";
      tellForm(words.needsConsent, [consentBox]);
      return;
    }
    const resending = phase === "code";
    phase = resending ? "checking" : "sending";
    formLine = "";
    codeLine = "";
    markMissing([]);
    render();
    if (answer?.codes !== true) {
      await startWithout(visit);
      return;
    }
    const coded = await readOwn(
      "coded",
      await post("/portal/code", formBody(visit))
    );
    if (coded?.state === "sent") {
      phase = "code";
      // A second code: should this one not arrive either, the chat's own proof is offered.
      offerChat = offerChat || resending;
      codeField.value = "";
      say(
        "code-sent",
        fill(words.codeSent, {
          number: field.value.trim(),
          minutes: String(coded.minutes),
        })
      );
      render();
      announce(byId("code-sent")?.textContent ?? "");
      land("portal-code");
      return;
    }
    if (coded?.state === "no_text") {
      phase = "sending";
      await startWithout(visit);
      return;
    }
    if (coded?.state === "wait") {
      // The resend gap of this page's own code: past any limit the server answers `no_text`, and
      // the page goes on by the chat's own proof instead (SMS14).
      const line = fill(words.codeWait, { seconds: String(coded.seconds) });
      if (resending) {
        phase = "code";
        tellCode(line, "portal-code");
      } else {
        phase = "ready";
        tellForm(line, []);
      }
      return;
    }
    phase = "ready";
    if (coded?.state === "expired") runOut(true);
    else if (coded?.state === "missing") tellForm(words.missingNumber, [field]);
    else if (coded?.state === "needs_consent") {
      tellForm(words.needsConsent, [consentBox]);
    } else if (coded?.state === "held") tellForm(words.held, []);
    else if (coded?.state === "denied") tellForm(words.denied, []);
    else tellForm(words.busy, []);
  };

  /** The six digits to our server: the right ones show the way in, or the list (SMS1). */
  const checkCode = async () => {
    if (prepared === undefined || phase !== "code") return;
    const typed = codeField.value.replaceAll(/\D/gu, "");
    if (typed.length !== 6) {
      tellCode(words.codeShort, "portal-code");
      return;
    }
    phase = "checking";
    codeLine = "";
    markMissing([]);
    render();
    const checked = await readOwn(
      "verified",
      await post("/portal/verify", { ...formBody(prepared), code: typed })
    );
    phase = "code";
    if (checked?.state === "open") {
      phase = "ready";
      links = checked.links;
      linksStart = checked.start;
      opened();
    } else if (checked?.state === "joined") {
      joined();
    } else if (checked?.state === "wrong") {
      markMissing([codeField]);
      tellCode(
        fill(words.wrongCode, { left: String(checked.left) }),
        "portal-code"
      );
    } else if (checked?.state === "locked" || checked?.state === "gone") {
      tellCode(words.codeGone, "resend-code");
    } else if (checked?.state === "expired") {
      runOut(true);
    } else if (checked?.state === "needs_consent") {
      phase = "ready";
      tellForm(words.needsConsent, [consentBox]);
    } else if (checked?.state === "held" || checked?.state === "denied") {
      phase = "ready";
      tellForm(checked.state === "held" ? words.held : words.denied, []);
    } else {
      tellCode(words.busy, "check-code");
    }
  };

  /**
   * A tap on a way into the chat: the visit is already kept, so the page says which button, and
   * waits. Only the iMessage button's tap is a yes, the line above it says so (OBW6); our server
   * decides, and the latest tap stands. Sent to outlive the page as the chat app opens.
   */
  const tapped = (app: PortalApp, button: PortalTapButton) => {
    if (links === undefined || prepared === undefined) return;
    void fetch("/portal/tap", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        start: linksStart ?? prepared.start,
        watch: prepared.watch,
        button,
      }),
      cache: "no-store",
      credentials: "same-origin",
      keepalive: true,
    }).catch(() => undefined);
    phase = "waiting";
    waitingApp = app;
    since = Date.now();
    render();
    watch();
  };

  const onClick = (id: string, run: () => void) => {
    byId(id)?.addEventListener("click", run);
  };
  onClick("continue", () => {
    void proceed();
  });
  onClick("check-code", () => {
    void checkCode();
  });
  onClick("resend-code", () => {
    void proceed();
  });
  // No text came: the number goes to `start`, and the chat's own share-number button proves it.
  onClick("skip-code", () => {
    if (prepared === undefined || phase !== "code") return;
    phase = "sending";
    codeLine = "";
    markMissing([]);
    render();
    void startWithout(prepared);
  });
  onClick("change-number", () => {
    phase = "ready";
    codeLine = "";
    offerChat = false;
    render();
    land("portal-number");
  });
  onClick("go-imessage", () => {
    tapped("imessage", "imessage");
  });
  onClick("go-messages-mac", () => {
    tapped("imessage", "messages-mac");
  });
  onClick("go-telegram", () => {
    tapped("telegram", "telegram");
  });
  onClick("go-telegram-desktop", () => {
    tapped("telegram", "telegram");
  });
  onClick("use-telegram", () => {
    tapped("telegram", "telegram");
  });
  onClick("again", () => {
    round += 1;
    links = undefined;
    linksStart = undefined;
    offerChat = false;
    drawnFor = "";
    phase = "ready";
    render();
    // The button steps out as the form comes back: focus to its first field (OBW8).
    land("portal-number");
    void prepare();
  });
  field.addEventListener("input", () => {
    if (typing !== undefined) clearTimeout(typing);
    typing = setTimeout(() => {
      typing = undefined;
      void askView();
    }, 300);
  });
  countryList.addEventListener("change", () => {
    chosen = countryList.value === "" ? undefined : countryList.value;
    void askView();
  });
  // Enter in any field is Continue, as a form's would be; in the code's, it checks the code.
  for (const input of [field, emailField, codeField]) {
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void (input === codeField ? checkCode() : proceed());
      }
    });
  }
  // A phone that fills the code from the text it got fills all six at once: checked straight away.
  codeField.addEventListener("input", () => {
    if (phase === "code" && /^\d{6}$/u.test(codeField.value.trim())) {
      void checkCode();
    }
  });
  // Counting the taps to the hop, from when the page was painted (design 6.7).
  window.addEventListener("pointerdown", (event) => {
    if (
      event.target instanceof Element &&
      event.target.closest("a,button,input,select") !== null
    ) {
      taps += 1;
    }
  });
  void prepare();
}

/** The script as the page carries it, run once where it stands at the end of the body. */
export const portalScriptSource = `(${String(portalScript)})();`;
