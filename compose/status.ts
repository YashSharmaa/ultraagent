/**
 * Our own status page's job (decisions MS2 to MS8), run once a minute by a schedule. It checks
 * each component that is in service from our own evidence, keeps the result, opens an incident as
 * investigating when a check has failed for five minutes, moves it on as the checks change, and
 * mails the founders' alert list and the public list, each only once they have confirmed by a
 * link in their mail. It sends to nobody else, and nothing a person wrote is in any of it.
 */
import { chainCandidates, decide } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import type { AgentMailPort } from "@core/ports/agent-mail";
import type { Ctl } from "@core/ports/common";
import { componentNames } from "@core/status/copy";
import {
  callWindowMs,
  closeAfterMs,
  componentSources,
  incidentStep,
  openAfterMs,
  severityOfCalls,
  severityOfProbe,
  statusComponents,
} from "@core/status/model";
import type {
  IncidentStatus,
  ProbeResult,
  StatusCheck,
  StatusComponent,
  StatusProbe,
} from "@core/status/model";
import { errorTagOf } from "@core/telemetry/sanitize";
import { fillName } from "@core/turn/entry";
import { leaveToken } from "@db/services/status";
import type { StatusQueries } from "@db/services/status";

/** How far back a check's own run is read, enough for the open and close rules. */
const lookBackMs = Math.max(openAfterMs, closeAfterMs) + 5 * 60 * 1000;
/** Notices older than this are history, not news, and are never sent late. */
const noticeFreshMs = 6 * 60 * 60 * 1000;
const mailMs = 15_000;

interface StatusMail {
  readonly adapter: string;
  readonly port: Pick<AgentMailPort, "send" | "domain">;
}

export interface StatusJobsInput {
  readonly queries: StatusQueries;
  /** The file's plane, which says what is in service whatever a kill switch says now. */
  readonly file: ControlPlane;
  /** The running plane, with every override and kill applied. */
  readonly world: () => Promise<PolicyWorld>;
  /** The email port where one may serve this deployment, or nothing. */
  readonly mail: () => Promise<StatusMail | undefined>;
  /** Our public address, for the links in a mail. */
  readonly origin: () => string;
  readonly secretKey: () => Promise<string>;
  readonly now: () => number;
  readonly log?: ((line: string) => void) | undefined;
  /**
   * Our own synthetic probes (KI1), each a real request this job makes. A component checked by a
   * probe is in service only where its probe is given here.
   */
  readonly probes?:
    | Partial<Record<StatusProbe, (at: number) => Promise<ProbeResult>>>
    | undefined;
}

/** A probe that does not answer in this long has failed. */
const probeMs = 10_000;

/**
 * The sign-up page probe (KI1): a plain GET of our own landing, as a phone's first visit makes it,
 * timed, and right only when it answers 200 with HTML. It carries no cookie and no number, so it
 * opens no session and counts as nobody.
 */
export function signupProbe(input: {
  readonly origin: () => string;
  readonly fetch?: typeof fetch | undefined;
  readonly clock?: (() => number) | undefined;
}) {
  const send = input.fetch ?? globalThis.fetch;
  const clock = input.clock ?? (() => performance.now());
  return async (): Promise<ProbeResult> => {
    // No address of our own is no evidence either way: the check is skipped, not failed.
    const landing = new URL("/", input.origin());
    const started = clock();
    try {
      const response = await send(landing, {
        method: "GET",
        redirect: "manual",
        headers: { accept: "text/html" },
        signal: AbortSignal.timeout(probeMs),
      });
      const html = (response.headers.get("content-type") ?? "").startsWith(
        "text/html"
      );
      await response.body?.cancel();
      return { ok: response.status === 200 && html, ms: clock() - started };
    } catch {
      return { ok: false, ms: clock() - started };
    }
  };
}

/**
 * Whether a component is served now in this world (MS3): some market that is not set aside for
 * development in production, with the feature it needs on, lets one of its adapters through the
 * whole policy for an operator, as at `internal`. A market standing at waitlist serves nothing,
 * so what it lists is not in service, and a kill switch takes a component out of service now.
 */
function servable(world: PolicyWorld, component: StatusComponent) {
  const source = componentSources[component];
  return Object.entries(world.plane.markets).some(([market, config]) => {
    if (config.devOnly && world.production) return false;
    if (
      source.feature !== undefined &&
      config.features[source.feature] !== true
    ) {
      return false;
    }
    return chainCandidates(world.plane, market, source.port).some(
      ({ adapter, channel }) =>
        (source.adapter === undefined || adapter === source.adapter) &&
        decide(world, {
          market,
          port: source.port,
          channel,
          adapter,
          betaAllowlisted: true,
          internalSubject: true,
        }).outcome === "allow"
    );
  });
}

export function createStatusJobs(input: StatusJobsInput) {
  const { queries, now } = input;
  const log =
    input.log ??
    ((line: string) => {
      console.error(line);
    });
  const copy = input.file.copy.statusPage;
  const named = (words: string) => fillName(input.file, words);
  const componentNamed = componentNames(copy);
  const nameOf = (component: StatusComponent) => componentNamed[component];
  const say = (template: string, component: StatusComponent) =>
    named(template).replaceAll("{{component}}", nameOf(component));

  /** The components the file serves here: the ones the page lists and the checks run on. */
  async function inService() {
    const world = await input.world();
    const fileWorld: PolicyWorld = { ...world, plane: input.file };
    return {
      world,
      components: statusComponents.filter((component) => {
        const probe = componentSources[component].probe;
        return probe === undefined
          ? servable(fileWorld, component)
          : input.probes?.[probe] !== undefined;
      }),
    };
  }

  async function measure(
    world: PolicyWorld,
    component: StatusComponent,
    at: number
  ): Promise<StatusCheck> {
    const source = componentSources[component];
    const probe =
      source.probe === undefined ? undefined : input.probes?.[source.probe];
    if (probe !== undefined) {
      return { component, at, ...severityOfProbe(await probe(at)) };
    }
    const calls = await queries.callsSince({
      since: at - callWindowMs,
      until: at,
      name: source.span,
      port: source.span === undefined ? source.port : undefined,
      adapter: source.adapter,
    });
    const found = severityOfCalls({
      available: servable(world, component),
      ...calls,
    });
    return { component, at, ...found };
  }

  const moveWords: Readonly<
    Record<"recovered" | "failing_again" | "held_healthy", string>
  > = {
    recovered: copy.recovered,
    failing_again: copy.failingAgain,
    held_healthy: copy.resolved,
  };

  async function step(component: StatusComponent, found: StatusCheck) {
    const at = found.at;
    const [checks, open] = await Promise.all([
      queries.recentChecks(component, at - lookBackMs),
      queries.openIncidentFor(component),
    ]);
    const next = incidentStep({ checks, open, now: at });
    if (next.kind === "open") {
      const opened = await queries.openIncident({
        components: [component],
        impact: next.impact,
        automatic: true,
        body: say(copy.opened, component),
        by: "system",
        at,
      });
      return { component, opened: opened.id };
    }
    if (next.kind === "move" && open) {
      const moved = await queries.moveIncident({
        id: next.id,
        to: next.to,
        from: open.status,
        body: say(moveWords[next.reason], component),
        by: "system",
        at,
      });
      return { component, moved: moved ? next.to : undefined };
    }
    return { component };
  }

  /**
   * The failure last logged for each component. A check that cannot run (no address of our own,
   * say) is skipped every round, and saying so every minute buries everything else in the log. So a
   * failure is logged once, again when its tag changes, and again after the check has passed.
   */
  const lastFailure = new Map<StatusComponent, string>();

  /** One round of checks, each component on its own so one failure cannot hide another. */
  async function check() {
    const at = now();
    const { world, components } = await inService();
    const results = await Promise.all(
      components.map(async (component) => {
        try {
          const found = await measure(world, component, at);
          await queries.recordCheck(found);
          const stepped = await step(component, found);
          lastFailure.delete(component);
          return {
            component,
            severity: found.severity,
            opened: "opened" in stepped ? stepped.opened : undefined,
            moved: "moved" in stepped ? stepped.moved : undefined,
          };
        } catch (cause) {
          const tag = errorTagOf(cause);
          if (lastFailure.get(component) !== tag) {
            lastFailure.set(component, tag);
            log(`[status] could not check ${component}: ${tag}`);
          }
          return { component, severity: undefined };
        }
      })
    );
    return results;
  }

  function mailCtl(): Ctl {
    return { market: "deployment", signal: AbortSignal.timeout(mailMs) };
  }

  function leaveUrl(subscriberId: string, key: string) {
    return `${input.origin()}/status/leave/${leaveToken(subscriberId, key)}`;
  }

  function leaveLine(subscriberId: string, key: string) {
    return named(copy.leaveLine).replaceAll(
      "{{url}}",
      leaveUrl(subscriberId, key)
    );
  }

  const statusWords: Readonly<Record<IncidentStatus, string>> = {
    investigating: "Investigating",
    identified: "Identified",
    monitoring: "Monitoring",
    resolved: "Resolved",
  };

  /**
   * Confirmation mails first, then each update owed to each confirmed subscriber. A mail that does
   * not go is owed again next time, and one that went is never sent again.
   */
  async function notify() {
    const mail = await input.mail();
    const domain = mail?.port.domain();
    if (!mail || !domain) return { confirmations: 0, notices: 0, ready: false };
    // Our own address on the mail domain, apart from any person's, so a reply reaches nobody.
    const from = {
      address: `status@${domain}`,
      name: `${input.file.product.name} status`,
    };
    const key = await input.secretKey();
    const at = now();
    let confirmations = 0;
    let notices = 0;
    /* oxlint-disable eslint/no-await-in-loop -- One mail at a time, each claimed before it goes. */
    for (const owed of await queries.confirmationsOwed(key)) {
      const token = await queries.claimConfirmation(owed.id, at);
      if (!token) continue;
      try {
        await mail.port.send(
          {
            from,
            to: [owed.email],
            subject: named(copy.confirmSubject),
            text: named(copy.confirmBody).replaceAll(
              "{{url}}",
              `${input.origin()}/status/confirm/${token}`
            ),
            idempotencyKey: `status-confirm-${owed.id}`,
          },
          mailCtl()
        );
        confirmations += 1;
      } catch (cause) {
        await queries.releaseConfirmation(owed.id);
        log(`[status] confirmation not sent: ${errorTagOf(cause)}`);
      }
    }
    for (const owed of await queries.noticesOwed({
      secretEncryptionKey: key,
      since: at - noticeFreshMs,
    })) {
      const claimed = await queries.claimNotice({
        subscriberId: owed.subscriberId,
        updateId: owed.update.id,
        now: at,
      });
      if (!claimed) continue;
      const component = owed.components[0] ?? "messaging";
      const names = owed.components.map(nameOf).join(", ");
      const when = owed.update.at.toISOString().slice(0, 16).replace("T", " ");
      // The founders hear first, with the check's own code, that our checks opened it (MS7).
      const alert =
        owed.list === "operators" &&
        owed.automatic &&
        owed.update.by === "system" &&
        owed.update.status === "investigating";
      const subject = alert
        ? say(copy.alertSubject, component)
        : named(copy.noticeSubject).replaceAll("{{component}}", names);
      const body = alert
        ? say(copy.alertBody, component)
            .replaceAll("{{at}}", when)
            .replaceAll("{{code}}", await lastCode(component))
            .replaceAll("{{id}}", owed.update.incidentId)
        : named(copy.noticeBody)
            .replaceAll("{{status}}", statusWords[owed.update.status])
            .replaceAll("{{update}}", owed.update.body)
            .replaceAll("{{at}}", when);
      try {
        await mail.port.send(
          {
            from,
            to: [owed.email],
            subject,
            text: `${body}\n\n${leaveLine(owed.subscriberId, key)}`,
            // A mail client's one-click leave (RFC 8058), posted to the leave button's own route.
            unsubscribeUrl: `${leaveUrl(owed.subscriberId, key)}/open`,
            idempotencyKey: `status-${owed.subscriberId}-${owed.update.id}`,
          },
          mailCtl()
        );
        notices += 1;
      } catch (cause) {
        await queries.releaseNotice({
          subscriberId: owed.subscriberId,
          updateId: owed.update.id,
        });
        log(`[status] notice not sent: ${errorTagOf(cause)}`);
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return { confirmations, notices, ready: true };
  }

  async function lastCode(component: StatusComponent) {
    const [latest] = await queries.recentChecks(component, now() - lookBackMs);
    return latest?.code ?? "unknown";
  }

  return {
    check,
    notify,
    purge: () => queries.purge(now()),
    /** The minute's work: check, then tell whoever is owed, then tidy once an hour. */
    async tick() {
      const checked = await check();
      const told = await notify().catch((cause: unknown) => {
        log(`[status] could not notify: ${errorTagOf(cause)}`);
        return undefined;
      });
      if (new Date(now()).getUTCMinutes() === 0) {
        await queries.purge(now()).catch((cause: unknown) => {
          log(`[status] could not purge: ${errorTagOf(cause)}`);
        });
      }
      return { checked, told };
    },
  };
}
