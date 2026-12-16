import {
  BrowserBusyError,
  BrowserGoneError,
  BrowserHeldBackError,
  BrowserPacedError,
  PageFileRefusedError,
  isTestHost,
  refusedHostOf,
} from "@core/ports/browser";
import { agentProtocols, browserRequestPolicy } from "@config/settings";
import { workFamilyOf } from "@core/telemetry/work";
import type { BrowserPort, BrowserSession } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import type { GateAction, PortGate } from "../gate";
import { siteSaidTooMany, siteTurn } from "../research";
import type { ResearchShared } from "../research";

const separator = "~";

/**
 * A session belongs to the adapter that opened it, so its public id carries that
 * adapter. Every later call is pinned there and re-checked against the market,
 * which also means a forged id can only ever reach an adapter the market allows.
 */
function publicSession(
  adapter: string,
  session: BrowserSession
): BrowserSession {
  return { ...session, id: `${adapter}${separator}${session.id}` };
}

function parseSessionId(id: string) {
  const index = id.indexOf(separator);
  if (index <= 0 || index === id.length - 1) throw new BrowserGoneError(id);
  return { adapter: id.slice(0, index), sessionId: id.slice(index + 1) };
}

/**
 * Going to an address takes a turn at its site's budget, shared with research reads (RS4). Only
 * the browser's own 429 from that site closes it to the browser: a server read's 429 does not
 * (CO-1). A refusal says whose limit it was, and for how long when it is the site's.
 */
async function mayGoTo(
  research: ResearchShared | undefined,
  address: string | undefined,
  ctl: Ctl
) {
  if (!research || address === undefined) return;
  const refused = await siteTurn(
    research,
    address,
    ctl.correlationHash,
    ctl.signal,
    "browser"
  );
  if (refused) {
    throw new BrowserPacedError(refused.by, refused.retryInMs, refused.host);
  }
}

/** A document the browser loaded came back 429: the browser leaves that site alone a while. */
function noteBrowserTooMany(
  research: ResearchShared | undefined,
  outcome: { readonly url: string; readonly status?: number | undefined }
) {
  if (research && outcome.status === 429) {
    siteSaidTooMany(research, outcome.url, "browser");
  }
}

/**
 * Who a browser was for, as the family of the work its trace serves: a person's turn, a job, a
 * watch, an automation (OR-INSTRUMENTS, IN17). A closed code from the trace, never from anyone's words.
 */
function holderClassOf(ctl: Ctl) {
  const work = ctl.trace?.work;
  return work === undefined ? undefined : workFamilyOf(work);
}

/**
 * The origin our key directory is served on, for Web Bot Auth's `Signature-Agent` (P7). Read
 * only when a browser is opened where the switch is on, so composing a stack never reads the
 * environment module; none where it cannot be read, and the browser then runs unsigned.
 */
async function signingOrigin() {
  try {
    const { publicOrigin } = await import("@shared/environment/origin");
    return publicOrigin();
  } catch {
    return undefined;
  }
}

export function gatedBrowserPort(
  gate: PortGate,
  research?: ResearchShared
): BrowserPort {
  return {
    capabilities: (ctl) =>
      gate.call("browser", {}, ctl, (port) => port.capabilities(ctl)),
    // Putting a kept sign-in back is a logged-in step, so it answers to the same purpose. A
    // browser opened on a real site needs the market's real-site mode, and every other browser is
    // held to test sites, every request it makes, whatever it is later told (decision RV1).
    create: async (request, ctl) => {
      // A browser reading a page in the plain reader's place starts only where that reader's own
      // gate lets a read go (SXSY3-14's cold check); each hop after is held at its way out.
      if (
        request.heldBack !== undefined &&
        (request.startUrl === undefined ||
          !(await gate.readMayGo(request.startUrl)))
      ) {
        throw new BrowserHeldBackError();
      }
      const testSites = await gate.testSites();
      const start = request.startUrl;
      const host = start === undefined ? undefined : URL.parse(start)?.hostname;
      const onReal = host !== undefined && !isTestHost(host, testSites);
      // Held to test sites wherever real sites are closed now. Where they are open, a browser
      // opened on a test site or blank may follow a sign-in to its provider's own host
      // (wave 3d integration, decision IX6); every address it is sent to is still decided.
      const held: typeof request =
        onReal || (await gate.realSitesOpen())
          ? request
          : { ...request, onlyTestSites: testSites };
      // Every browser opened here leaves through the market's own way out, where the file names
      // one, so a site sees the market's country (decision BR3). A shop's page leaves through the
      // shop's own country's where the file names one (SXSY3-2). An adapter that cannot opens none.
      const shopMarket = request.shop?.country?.toLowerCase();
      const shopEgress =
        shopMarket === undefined
          ? undefined
          : await gate.browserEgressOf(shopMarket);
      const egressProxy = shopEgress ?? (await gate.browserEgress());
      const routed: typeof request =
        egressProxy === undefined
          ? held
          : {
              ...held,
              egressProxy,
              egressMarket: shopEgress === undefined ? ctl.market : shopMarket,
            };
      // What its pages ask for by itself after an act is held to the policy, where the founders'
      // switch is on for this market's status (F95, decision CGE4; FD1).
      const policyOn =
        (await gate.marketStatus()) === "internal"
          ? browserRequestPolicy.on.internal
          : browserRequestPolicy.on.otherwise;
      const scoped: typeof request = policyOn
        ? {
            ...routed,
            requestPolicy: {
              sites: browserRequestPolicy.hosts,
              pressOpensWindowMs: browserRequestPolicy.pressOpensWindowMs,
            },
          }
        : routed;
      // Every request it sends says it is our agent, signed with Web Bot Auth, where the market's
      // switch is on and this deployment has a public https address for its key directory (P7;
      // AGP12, AGB-p6-p7-6). An adapter without our agent's key opens it unsigned.
      const agent = (await gate.featureOn("webBotAuth"))
        ? await signingOrigin()
        : undefined;
      const signed: typeof request =
        agent?.startsWith("https://") === true
          ? {
              ...scoped,
              botAuth: {
                agent,
                seconds: agentProtocols.webBotAuth.signatureSeconds,
              },
            }
          : scoped;
      const action: GateAction = request.restore
        ? {
            features: ["liveView"],
            browserPurpose: {
              kind: "keep_signed_in",
              origin: request.restore.origin,
            },
            browserAddress: start,
          }
        : { browserAddress: start };
      let tried: string | undefined;
      const open = (choice: GateAction) =>
        gate.call("browser", choice, ctl, async (port, adapter) => {
          tried = adapter;
          await mayGoTo(research, start, ctl);
          return publicSession(adapter, await port.create(signed, ctl));
        });
      try {
        return await open(action);
      } catch (cause) {
        // None free: refused at the gate, counted by who asked, which sizes the pool (Erlang B,
        // orchestration area 6) and prices a hold on it (BA-HOLD-TIMEOUT).
        if (cause instanceof BrowserBusyError) {
          gate.telemetry.metric("browser.busy", 1, {
            market: ctl.market,
            population: ctl.trace?.population,
            class: holderClassOf(ctl),
          });
        }
        // The site dropped the connection of a browser this deployment runs (IX1). It is tried
        // once more on a hosted browser, which reaches it from the vendor's own addresses, where
        // the market allows one: `cloudBrowserFallback` on, the vendor through the data policy,
        // and its key set. It says what it is as ours does and never solves a challenge; a site
        // that answers with a refusal or a legal notice is never retried (decision BR2).
        const refused = refusedHostOf(cause);
        const refusedBy = tried;
        if (
          refused === undefined ||
          start === undefined ||
          refusedBy === undefined ||
          gate.runsElsewhere("browser", refusedBy)
        ) {
          throw cause;
        }
        try {
          return await open({
            ...action,
            features: [...(action.features ?? []), "cloudBrowserFallback"],
            admits: (adapter) =>
              adapter !== refusedBy && gate.runsElsewhere("browser", adapter),
          });
        } catch {
          // No hosted browser here, or it was refused too: the site's refusal is what they hear.
          throw cause;
        }
      }
    },
    get: async (id, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      const session = await gate.pinned("browser", adapter, {}, ctl, (port) =>
        port.get(sessionId, ctl)
      );
      return session && publicSession(adapter, session);
    },
    resize: async (id, viewport, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      return publicSession(
        adapter,
        await gate.pinned("browser", adapter, {}, ctl, (port) =>
          port.resize(sessionId, viewport, ctl)
        )
      );
    },
    // Closing only takes away, so it reaches the adapter whatever the market allows now.
    destroy: async (id, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      // When it opened, read before it goes, so its seconds run open to close whichever replica
      // opened it (observability plan 3.6, OV5). A read the market refuses now costs the figure,
      // never the close.
      const opened = await gate
        .pinned("browser", adapter, {}, ctl, (port) => port.get(sessionId, ctl))
        .catch(() => null);
      // With the accounting seam on, so a hosted browser bills its seconds as it closes (SXSY3-6).
      await gate.release("browser", adapter, ctl, (port, metered) =>
        port.destroy(sessionId, metered)
      );
      const openedAt = opened ? Date.parse(opened.createdAt) : Number.NaN;
      if (Number.isFinite(openedAt)) {
        const ms = Math.max(0, gate.now() - openedAt);
        gate.telemetry.metric("browser.seconds", ms / 1000, {
          market: ctl.market,
          population: ctl.trace?.population,
          // Holding time by who held it, which Erlang's formula needs (OR-INSTRUMENTS, IN17).
          class: holderClassOf(ctl),
        });
        // And theirs: the person it was open for, where their counts are on (OB-A, OV8).
        if (ctl.correlationHash !== undefined) {
          gate.onBrowserClosed?.({
            subject: ctl.correlationHash,
            market: ctl.market,
            ms,
          });
        }
      }
    },
    findProfileWriter: (workspaceId, ctl) =>
      gate.call("browser", {}, ctl, async (port, adapter) => {
        const session = await port.findProfileWriter(workspaceId, ctl);
        return session && publicSession(adapter, session);
      }),
    debugEndpoint: (id, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      return gate.pinned("browser", adapter, {}, ctl, (port) =>
        port.debugEndpoint(sessionId, ctl)
      );
    },
    observe: (id, ctl, options) => {
      const { adapter, sessionId } = parseSessionId(id);
      return gate.pinned("browser", adapter, {}, ctl, (port) =>
        port.observe(sessionId, ctl, options)
      );
    },
    target: (id, pointer, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      return gate.pinned("browser", adapter, {}, ctl, (port) =>
        port.target(sessionId, pointer, ctl)
      );
    },
    act: (id, action, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      const to = action.type === "navigate" ? action.url : undefined;
      return gate.pinned(
        "browser",
        adapter,
        { browserAddress: to },
        ctl,
        async (port) => {
          if (action.type === "navigate") {
            await mayGoTo(research, action.url, ctl);
          }
          const outcome = await port.act(sessionId, action, ctl);
          noteBrowserTooMany(research, outcome);
          // A click or a form post that loads a page is a visit too, which is how a booking moves
          // (audit of wave 3c, VA9). It already happened, so it is counted, and paced, not refused:
          // the next address that site's budget cannot take is the one refused.
          if (outcome.navigated && action.type !== "navigate" && research) {
            await siteTurn(
              research,
              outcome.url,
              ctl.correlationHash,
              ctl.signal,
              "browser"
            );
          }
          return outcome;
        }
      );
    },
    input: (id, actions, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      return gate.pinned("browser", adapter, {}, ctl, (port) =>
        port.input(sessionId, actions, ctl)
      );
    },
    capture: (id, target, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      return gate.pinned("browser", adapter, {}, ctl, (port) =>
        port.capture(sessionId, target, ctl)
      );
    },
    // Handing it back to the agent only takes away from the person, and is a release too.
    control: (id, holder, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      return holder === "agent"
        ? gate.release("browser", adapter, ctl, (port) =>
            port.control(sessionId, holder, ctl)
          )
        : gate.pinned(
            "browser",
            adapter,
            { features: ["liveView"] },
            ctl,
            (port) => port.control(sessionId, holder, ctl)
          );
    },
    hold: (id, untilMs, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      return gate.pinned(
        "browser",
        adapter,
        { features: ["liveView"] },
        ctl,
        (port) => port.hold(sessionId, untilMs, ctl)
      );
    },
    openLiveView: (id, request, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      return gate.pinned(
        "browser",
        adapter,
        {
          features: ["liveView"],
          // Watching asks for the market's watch mode; anything that takes input, its reason.
          browserPurpose:
            request.watch === true
              ? { kind: "watch" }
              : { kind: "live_view", reason: request.reason },
        },
        ctl,
        (port) => port.openLiveView(sessionId, request, ctl)
      );
    },
    exportSignIn: (id, origin, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      return gate.pinned(
        "browser",
        adapter,
        {
          features: ["liveView"],
          browserPurpose: { kind: "keep_signed_in", origin },
        },
        ctl,
        (port) => port.exportSignIn(sessionId, origin, ctl)
      );
    },
    readMedia: (id, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      return gate.pinned("browser", adapter, {}, ctl, (port) =>
        port.readMedia(sessionId, ctl)
      );
    },
    // Their file into the page, and a file out of it, on the adapter that holds the browser
    // (decisions FN2, FN3). An adapter that cannot says so, and nothing moves.
    upload: (id, request, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      return gate.pinned("browser", adapter, {}, ctl, (port) => {
        if (!port.upload) {
          throw new PageFileRefusedError("this browser takes no files");
        }
        return port.upload(sessionId, request, ctl);
      });
    },
    sealShown: (id, values, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      return gate.pinned("browser", adapter, {}, ctl, async (port) => {
        await port.sealShown?.(sessionId, values, ctl);
      });
    },
    download: (id, ref, ctl) => {
      const { adapter, sessionId } = parseSessionId(id);
      return gate.pinned("browser", adapter, {}, ctl, (port) => {
        if (!port.download) {
          throw new PageFileRefusedError("this browser keeps no downloads");
        }
        return port.download(sessionId, ref, ctl);
      });
    },
    // No session and nobody's page: the chain's first browser of our own draws it (wave 3d, T).
    renderCard: (request, ctl) =>
      gate.call("browser", {}, ctl, (port) => port.renderCard(request, ctl)),
    async *navigations(id, since, ctl) {
      const { adapter, sessionId } = parseSessionId(id);
      const stream = await gate.pinned(
        "browser",
        adapter,
        {},
        ctl,
        async (port) => port.navigations(sessionId, since, ctl)
      );
      yield* stream;
    },
  };
}
