import { notFound } from "next/navigation";
import { z } from "zod";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@web/components/ui/table";
import { OperatorFrame } from "../_components/frame";
import { Choices } from "../_components/filters";
import { Instant, NothingHere, ShownCode } from "../_components/cells";
import { queryCode, queryText } from "../_lib/query";
import { openOperatorView } from "../_lib/view";
import { dashboardWindowNames, readDashboard } from "./_lib/read";
import type { Dashboard, DashboardWindow } from "./_lib/read";
import {
  Count,
  Duration,
  Money,
  Panel,
  Rate,
  Tile,
  TooFew,
  Verdict,
} from "./_components/figures";

/** How many people are here now, where the answer may say it. */
const peopleNow = z.number().int().nonnegative();

/**
 * How often the page reads itself again with scripts off. With them on, the Live panel reads the
 * operator API's stream every 5 seconds, and a closed minute re-reads the page (decision OPS3-1).
 */
const refreshSeconds = 30;

/** The one script on `/ops`: a file from this origin, as the console's policy allows. */
const liveScript = "/ops/dashboard/live.js";

const windows = dashboardWindowNames;

/** Where each panel is, for a phone, where they stack one above the other. */
const panelLinks = [
  { id: "live", label: "Live" },
  { id: "now", label: "Now" },
  { id: "speed", label: "Speed" },
  { id: "models", label: "Models" },
  { id: "tools", label: "Tools" },
  { id: "counters", label: "Counters" },
  { id: "resources", label: "Resources" },
  { id: "money", label: "Money" },
  { id: "alerts", label: "Alerts" },
  { id: "kpis", label: "Company" },
] as const;
const themes = ["light", "dark"] as const;

function windowFrom(raw: string | string[] | undefined): DashboardWindow {
  const picked = queryText(raw);
  return windows.find((each) => each === picked) ?? "24h";
}

function themeFrom(raw: string | string[] | undefined) {
  const picked = queryText(raw);
  return themes.find((theme) => theme === picked) ?? "light";
}

function hrefOf(choice: {
  readonly span: DashboardWindow;
  readonly market: string | undefined;
  readonly theme: (typeof themes)[number];
}) {
  const query = new URLSearchParams({
    window: choice.span,
    theme: choice.theme,
  });
  if (choice.market !== undefined) query.set("market", choice.market);
  return `/ops/dashboard?${query.toString()}`;
}

function Held({ dashboard }: { readonly dashboard: Dashboard }) {
  return dashboard.overview.meta.small ? (
    <p className="type-supporting-body rounded-lg bg-warning-subtle px-3 py-2 text-warning">
      Fewer than 5 testers and public were active in this window, so every
      figure about them is held back.
    </p>
  ) : null;
}

/** Where the Live panel reads: the overview topic, for the market shown or every market. */
function streamOf(market: string | undefined) {
  const query = new URLSearchParams({ topics: "overview" });
  if (market !== undefined) query.set("market", market);
  return `/ops/api/v1/stream?${query.toString()}`;
}

/** A figure the stream fills in. Until its first tick it says it is waiting. */
function Live({ name }: { readonly name: string }) {
  return (
    <span className="tabular-nums" data-live={name}>
      waiting
    </span>
  );
}

/**
 * The last 5 minutes from the live feed, every 5 seconds (F43, decision OPS3-1). The figures are
 * written in by `dashboardLive` (`live.js/_lib/live.ts`) through `textContent`, from the stream's own
 * aggregates, which hold a market under 5 testers and public back as the API does.
 */
function LivePanel({ market }: { readonly market: string | undefined }) {
  return (
    <Panel
      id="live"
      note="The last 5 minutes, from the live feed every 5 seconds."
      title="Live"
    >
      <div data-live-state="waiting" data-live-stream={streamOf(market)}>
        <p className="type-caption text-muted-foreground">
          For <Live name="scope" />, at <Live name="at" />.
        </p>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Tile label="Turns">
            <Live name="turns" />
          </Tile>
          <Tile label="Failed turns">
            <Live name="turns-failed" />
          </Tile>
          <Tile label="Messages in">
            <Live name="inbound" />
          </Tile>
          <Tile label="People here now">
            <Live name="people" />
          </Tile>
          <Tile label="Spent">
            <Live name="spent" />
          </Tile>
          <Tile label="Calls nobody could price">
            <Live name="unpriced" />
          </Tile>
          <Tile label="Calls">
            <Live name="calls" />
          </Tile>
          <Tile label="Failures">
            <Live name="failures" />
          </Tile>
        </dl>
      </div>
      <script defer src={liveScript} />
    </Panel>
  );
}

function NowPanel({ dashboard }: { readonly dashboard: Dashboard }) {
  const { tiles } = dashboard.overview.data;
  const floor = dashboard.overview.meta.floor;
  return (
    <Panel
      id="now"
      note="Turns, messages, people and money in the window."
      title="Now"
    >
      <Held dashboard={dashboard} />
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile label="Turns">
          <Count value={tiles.turns} />
        </Tile>
        <Tile label="Failed turns">
          <Rate rate={tiles.turnsFailedShare} />
        </Tile>
        <Tile label="Messages in">
          <Count value={tiles.inbound} />
        </Tile>
        <Tile label="People here now">
          {/* Under the floor the answer says only that, as "<5". */}
          {tiles.peopleActiveNow === "<5" ? (
            <span>under 5</span>
          ) : (
            <Count value={peopleNow.safeParse(tiles.peopleActiveNow).data} />
          )}
        </Tile>
        <Tile label="Spent">
          <Money floor={floor} micros={tiles.spentMicros} />
        </Tile>
        <Tile label="Calls nobody could price">
          <Count value={tiles.unpricedCalls} />
        </Tile>
        <Tile label="Reply p50">
          <Duration value={tiles.deliveredP50Ms} />
        </Tile>
        <Tile label="Reply p90">
          <Duration value={tiles.deliveredP90Ms} />
        </Tile>
      </dl>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {dashboard.overview.data.mustStayZero.map((counter) => (
          <Tile key={counter.row} label={counter.name}>
            <span
              className={counter.count > 0 ? "text-destructive" : undefined}
            >
              <Count value={counter.count} />
            </span>
          </Tile>
        ))}
      </dl>
    </Panel>
  );
}

function SpeedPanel({ dashboard }: { readonly dashboard: Dashboard }) {
  return (
    <Panel
      id="speed"
      note="Each target certified from exact counts by hour. Undecided and not enough are never met."
      title="Speed"
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Target</TableHead>
            <TableHead scope="col">Median</TableHead>
            <TableHead scope="col">At or under the line</TableHead>
            <TableHead scope="col">Tail bar</TableHead>
            <TableHead scope="col">p50 (guide)</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {dashboard.slo.data.targets.map((target) => (
            <TableRow key={target.row}>
              <TableCell>
                <ShownCode value={target.id} />{" "}
                <span className="text-muted-foreground">
                  {target.targetP50.toLocaleString("en-US")} {target.unit}
                </span>
              </TableCell>
              <TableCell>
                <Verdict verdict={target.verdict} />
              </TableCell>
              <TableCell>
                <Rate rate={target.goodShare} />
              </TableCell>
              <TableCell>
                {target.tail === null ? (
                  <span className="text-muted-foreground">none</span>
                ) : (
                  <span className="inline-flex flex-wrap items-center gap-1">
                    <Verdict verdict={target.tail.verdict} />
                    <span className="text-muted-foreground">
                      p{Math.round(target.tail.share * 100)}, {target.tail.good}{" "}
                      of {target.tail.total}, needs {target.tail.minRuns}
                      {target.tail.designEffect > 1
                        ? `, design effect ${target.tail.designEffect.toFixed(2)}`
                        : ""}
                    </span>
                  </span>
                )}
              </TableCell>
              <TableCell>
                <Duration unit={target.unit} value={target.p50} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  );
}

function ModelsPanel({ dashboard }: { readonly dashboard: Dashboard }) {
  const { calls, speed } = dashboard.models.data;
  const floor = dashboard.models.meta.floor;
  return (
    <Panel
      id="models"
      note="Calls, tokens and money from the cost ledger; speed from each call's own span."
      title="Models"
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Model and route</TableHead>
            <TableHead scope="col">Work</TableHead>
            <TableHead scope="col">Calls</TableHead>
            <TableHead scope="col">Spent</TableHead>
            <TableHead scope="col">Tokens in, cached, out</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {calls.length === 0 ? (
            <NothingHere columns={5}>
              No model calls in this window.
            </NothingHere>
          ) : (
            calls.slice(0, 12).map((row) => (
              <TableRow key={row.row}>
                <TableCell>
                  <ShownCode value={row.model ?? row.adapter} />{" "}
                  <ShownCode value={row.route} />
                </TableCell>
                <TableCell>
                  <ShownCode value={row.work} />
                </TableCell>
                <TableCell>
                  <Count value={row.calls} />
                </TableCell>
                <TableCell>
                  <Money floor={floor} micros={row.knownMicros} />
                </TableCell>
                <TableCell>
                  {row.small ? (
                    <TooFew />
                  ) : (
                    <span className="tabular-nums">
                      <Count value={row.inputTokens} />,{" "}
                      <Count value={row.cachedTokens} />,{" "}
                      <Count value={row.outputTokens} />
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Model</TableHead>
            <TableHead scope="col">Calls</TableHead>
            <TableHead scope="col">p50</TableHead>
            <TableHead scope="col">p95</TableHead>
            <TableHead scope="col">Started cold</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {speed.length === 0 ? (
            <NothingHere columns={5}>
              No timed calls in this window.
            </NothingHere>
          ) : (
            speed.slice(0, 8).map((row) => (
              <TableRow key={row.row}>
                <TableCell>
                  <ShownCode value={row.model ?? row.adapter} />
                </TableCell>
                <TableCell>
                  <Count value={row.count} />
                </TableCell>
                <TableCell>
                  <Duration value={row.p50} />
                </TableCell>
                <TableCell>
                  <Duration value={row.p95} />
                </TableCell>
                <TableCell>
                  <Rate rate={row.coldShare} />
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </Panel>
  );
}

function ToolsPanel({ dashboard }: { readonly dashboard: Dashboard }) {
  const { rows } = dashboard.tools.data;
  return (
    <Panel
      id="tools"
      note="Each tool by name. A tool's row needs 20 calls behind it before it says anything."
      title="Tools"
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Tool</TableHead>
            <TableHead scope="col">Calls</TableHead>
            <TableHead scope="col">Failed</TableHead>
            <TableHead scope="col">Refused</TableHead>
            <TableHead scope="col">p50</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <NothingHere columns={5}>No tool calls in this window.</NothingHere>
          ) : (
            rows.slice(0, 15).map((row) => (
              <TableRow key={row.row}>
                <TableCell>
                  <ShownCode value={row.tool} />
                </TableCell>
                <TableCell>
                  <Count value={row.calls} />
                </TableCell>
                <TableCell>
                  <Rate rate={row.failedShare} />
                </TableCell>
                <TableCell>
                  <Rate rate={row.deniedShare} />
                </TableCell>
                <TableCell>
                  <Duration value={row.p50} />
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </Panel>
  );
}

function CountersPanel({ dashboard }: { readonly dashboard: Dashboard }) {
  const named = dashboard.counters.data.names.filter(
    (name) => name.small || (name.points ?? 0) > 0
  );
  return (
    <Panel
      id="counters"
      note="The beta gate's counters: what our own code did, by its closed codes. A code needs 20 points behind it."
      title="Counters"
    >
      {named.length === 0 ? (
        <p className="type-supporting-body text-muted-foreground">
          None of the round&rsquo;s counters has a point in this window.
        </p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {named.map((name) => (
            <li
              className="min-w-0 rounded-lg bg-muted/50 px-3 py-2"
              key={name.row}
            >
              <p className="type-label">
                <ShownCode value={name.name} />{" "}
                <span className="text-muted-foreground">
                  <Count value={name.points} /> points
                </span>
              </p>
              <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 type-caption">
                {name.labels
                  .filter((label) => label.code !== "none")
                  .map((label) => (
                    <li key={label.row}>
                      <span className="text-muted-foreground">
                        {label.label}
                      </span>{" "}
                      <ShownCode value={label.code} />{" "}
                      <Count value={label.points} />
                    </li>
                  ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function bytes(value: number) {
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.round(value / 1024 ** 2).toLocaleString("en-US")} MB`;
}

function ResourcesPanel({ dashboard }: { readonly dashboard: Dashboard }) {
  const { services, latest, restarts, oomKills, browserSeconds } =
    dashboard.resources.data;
  const memory = latest.filter(
    (point) => point.name === "resource.memory_bytes"
  );
  return (
    <Panel
      id="resources"
      note="Each service's memory now, and restarts, out-of-memory kills and browser time in the window."
      title="Resources"
    >
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile label="Services measured">
          <Count
            value={services.filter((service) => service.measured).length}
          />{" "}
          of <Count value={services.length} />
        </Tile>
        <Tile label="Restarts">
          <Count value={restarts.reduce((sum, row) => sum + row.count, 0)} />
        </Tile>
        <Tile label="Out-of-memory kills">
          <Count value={oomKills.reduce((sum, row) => sum + row.count, 0)} />
        </Tile>
        <Tile label="Browser seconds">
          <Count
            value={browserSeconds.reduce(
              (sum, row) => sum + (row.seconds ?? 0),
              0
            )}
          />
        </Tile>
      </dl>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Instance</TableHead>
            <TableHead scope="col">Memory</TableHead>
            <TableHead scope="col">Read at</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {memory.length === 0 ? (
            <NothingHere columns={3}>
              No resource samples in the last minutes.
            </NothingHere>
          ) : (
            memory.slice(0, 10).map((point) => (
              <TableRow key={point.row}>
                <TableCell>
                  <ShownCode value={point.instance ?? point.service} />
                </TableCell>
                <TableCell className="tabular-nums">
                  {bytes(point.value)}
                </TableCell>
                <TableCell>
                  <Instant at={Date.parse(point.at)} />
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </Panel>
  );
}

function MoneyPanel({ dashboard }: { readonly dashboard: Dashboard }) {
  const priced = dashboard.economics.filter(
    ({ report }) => report.plans.length > 0
  );
  const unpriced = dashboard.economics.filter(
    ({ report }) => report.plans.length === 0
  );
  return (
    <Panel
      id="money"
      note={`What each active person cost in ${dashboard.month}, and what each candidate plan would leave. Under 5 testers in a market it is one person's month, so it is held back.`}
      title="Cost per person and margins"
    >
      {priced.length === 0 ? (
        <p className="type-supporting-body text-muted-foreground">
          No market has a candidate plan yet.
        </p>
      ) : (
        priced.map(({ market, exempt, report }) => {
          const tooFew = !exempt && report.n < 5;
          return (
            <div className="min-w-0 space-y-2" key={market}>
              <p className="type-label">
                <ShownCode value={market} />{" "}
                <span className="text-muted-foreground">
                  {tooFew ? (
                    <TooFew />
                  ) : report.n === 0 ? (
                    "nobody active this month"
                  ) : (
                    <>
                      <Count value={report.n} /> people, variable{" "}
                      <Money
                        floor={report.floor}
                        micros={report.variable.totalMicros}
                      />
                    </>
                  )}
                </span>
              </p>
              {tooFew || report.n === 0 ? null : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">Plan</TableHead>
                      <TableHead scope="col">Cost per person</TableHead>
                      <TableHead scope="col">Margin</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.plans.map((plan) => (
                      <TableRow key={plan.plan}>
                        <TableCell>
                          <ShownCode value={plan.plan} />
                        </TableCell>
                        <TableCell>
                          <Money micros={plan.live?.meanCostMicros ?? null} />
                        </TableCell>
                        <TableCell>
                          {plan.live?.margin === undefined ? (
                            <TooFew />
                          ) : (
                            <span className="tabular-nums">
                              {(plan.live.margin * 100).toFixed(0)}%
                              {plan.live.marginInterval?.lower ===
                              undefined ? null : (
                                <span className="text-muted-foreground">
                                  {" "}
                                  (at least{" "}
                                  {(
                                    plan.live.marginInterval.lower * 100
                                  ).toFixed(0)}
                                  %)
                                </span>
                              )}
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          );
        })
      )}
      {unpriced.length === 0 ? null : (
        <p className="type-caption text-muted-foreground">
          No candidate plan yet in{" "}
          {unpriced.map(({ market }, index) => (
            <span key={market}>
              {index === 0 ? "" : ", "}
              <ShownCode value={market} />
            </span>
          ))}
          .
        </p>
      )}
    </Panel>
  );
}

function AlertsPanel({ dashboard }: { readonly dashboard: Dashboard }) {
  const { firing, historyCount, precision } = dashboard.alerts.data;
  const judged = precision.filter(
    (rule) => rule.real + rule.falseAlarm + rule.unsure > 0
  );
  return (
    <Panel
      id="alerts"
      note="What is firing, what fired in 30 days, and each rule's precision from your verdicts."
      title="Alerts"
    >
      {firing.length === 0 ? (
        <p className="type-supporting-body text-muted-foreground">
          Nothing is firing.
        </p>
      ) : (
        <ul className="space-y-1">
          {firing.map((alert) => (
            <li className="type-supporting-body" key={alert.row}>
              <ShownCode value={alert.rule} /> <ShownCode value={alert.name} />{" "}
              in <ShownCode value={alert.scope} />, a {alert.severity}
              {alert.since === null ? "" : " since "}
              {alert.since === null ? null : (
                <Instant at={Date.parse(alert.since)} />
              )}
            </li>
          ))}
        </ul>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Rule</TableHead>
            <TableHead scope="col">Verdicts</TableHead>
            <TableHead scope="col">Precision</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {judged.length === 0 ? (
            <NothingHere columns={3}>
              No verdicts yet. Give one with pnpm ctl alerts verdict.
            </NothingHere>
          ) : (
            judged.map((rule) => (
              <TableRow key={rule.row}>
                <TableCell>
                  <ShownCode value={rule.rule} />
                </TableCell>
                <TableCell className="tabular-nums">
                  {rule.real} real, {rule.falseAlarm} false, {rule.unsure}{" "}
                  unsure
                </TableCell>
                <TableCell>
                  {rule.precision === null ? (
                    <span className="text-muted-foreground">
                      after 10 real or false
                    </span>
                  ) : (
                    <span className="tabular-nums">
                      {(rule.precision.share * 100).toFixed(0)}%{" "}
                      <span className="text-muted-foreground">
                        ({(rule.precision.low * 100).toFixed(1)}% to{" "}
                        {(rule.precision.high * 100).toFixed(1)}%, Wilson 95%)
                      </span>
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      <p className="type-caption text-muted-foreground">
        {historyCount.toLocaleString("en-US")} alert events in 30 days.
      </p>
    </Panel>
  );
}

function KpisPanel({ dashboard }: { readonly dashboard: Dashboard }) {
  const { days, folded, invites, signup } = dashboard.kpis;
  const last = days.at(-1);
  // Which days the hourly fold covers, from the clock alone (a day that holds rows would say when a
  // market's few were active, DY5): a day folds once it has ended in every zone (2026-11-30).
  const foldedLine = `Folded through ${folded}: a day folds once it has ended everywhere, about 36 hours after it ends in UTC. A day with nobody active, or under the floor, shows nothing.`;
  return (
    <Panel
      id="kpis"
      note="The company's numbers from the nightly fold. Where only you and your testers are served, every figure shows; elsewhere each is held to its own floor: a count needs 5 people, a share 20."
      title="Company and customer numbers"
    >
      <p className="type-caption text-muted-foreground">{foldedLine}</p>
      {last === undefined ? (
        <p className="type-supporting-body text-muted-foreground">
          No folded day to show in the last 7 days.
        </p>
      ) : (
        <>
          <p className="type-caption text-muted-foreground">
            Latest day shown: {last.day}
          </p>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Tile label="People that day">
              <Count value={last.peopleDau.value} />
            </Tile>
            <Tile label="People in 7 days">
              <Count value={last.peopleWau.value} />
            </Tile>
            <Tile label="People in 28 days">
              <Count value={last.peopleMau28.value} />
            </Tile>
            <Tile label="Sign-ups">
              <Count value={last.signups.value} />
            </Tile>
            <Tile label="Activated">
              {last.activationRate.value === null ? (
                <TooFew />
              ) : (
                `${(last.activationRate.value * 100).toFixed(0)}%`
              )}
            </Tile>
            <Tile label="Engaged sessions">
              {last.engagedShare.value === null ? (
                <TooFew />
              ) : (
                `${(last.engagedShare.value * 100).toFixed(0)}%`
              )}
            </Tile>
            <Tile label="Value events">
              <Count value={last.valueEvents.value} />
            </Tile>
            <Tile label="Cost per active person">
              <Money
                floor={last.floor}
                micros={last.costPerActiveMicros.value}
              />
            </Tile>
          </dl>
        </>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Invites by</TableHead>
            <TableHead scope="col">Issued</TableHead>
            <TableHead scope="col">Accepted</TableHead>
            <TableHead scope="col">In 48 hours</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {invites.length === 0 ? (
            <NothingHere columns={4}>No invites in 30 days.</NothingHere>
          ) : (
            invites.map((funnel) => (
              <TableRow key={funnel.issuer}>
                <TableCell>
                  <ShownCode value={funnel.issuer} />
                </TableCell>
                <TableCell>
                  <Count value={funnel.issued} />
                </TableCell>
                <TableCell>
                  <Count value={funnel.accepted} />
                </TableCell>
                <TableCell>
                  {funnel.acceptedIn48h.value === null ? (
                    <TooFew />
                  ) : (
                    `${(funnel.acceptedIn48h.value * 100).toFixed(0)}%`
                  )}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      <p className="type-caption text-muted-foreground">
        The sign-up page in 30 days: <Count value={signup.views} /> views,{" "}
        <Count value={signup.taps} /> taps, <Count value={signup.proofs} />{" "}
        numbers proved.
      </p>
    </Panel>
  );
}

/**
 * The founders' real-time view (the founders asked for one, 11 November,
 * BG2-OPS): models, tools, resources, cost per person and margins, speed with its certificate,
 * alerts with their precision, and the company's numbers, each from the operator API's own answer.
 * Counts and codes only, never anyone's words; a figure under its floor says "too few". The Live
 * panel follows the 5-second stream through one same-origin script (OPS3-1); the page reads itself
 * again each minute, or every 30 seconds with scripts off, and writes one ledger row a minute.
 */
export default async function OperatorDashboardPage({
  searchParams,
}: PageProps<"/ops/dashboard">) {
  const now = await openOperatorView("dashboard", undefined, {
    oncePerMinute: true,
  });
  const params = await searchParams;
  const span = windowFrom(params.window);
  const theme = themeFrom(params.theme);
  const market = queryCode(params.market);
  const dashboard = await readDashboard(now, { window: span, market });
  // A market nobody is served in is a wrong address, not an empty dashboard.
  if (dashboard === undefined) notFound();
  return (
    <OperatorFrame
      current="dashboard"
      note="Live counts for the founders. Counts and codes only, never anyone's words. A figure under its floor says too few."
      theme={theme}
      title="Dashboard"
    >
      <noscript>
        <meta content={String(refreshSeconds)} httpEquiv="refresh" />
      </noscript>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <Choices
          label="Window"
          options={windows.map((each) => ({
            label: each,
            href: hrefOf({ span: each, market, theme }),
            current: each === span,
          }))}
        />
        <Choices
          label="Market"
          options={[
            {
              label: "all",
              href: hrefOf({ span, market: undefined, theme }),
              current: market === undefined,
            },
            ...dashboard.markets.map((each) => ({
              label: each,
              href: hrefOf({ span, market: each, theme }),
              current: each === market,
            })),
          ]}
        />
        <Choices
          label="Look"
          options={themes.map((each) => ({
            label: each,
            href: hrefOf({ span, market, theme: each }),
            current: each === theme,
          }))}
        />
      </div>
      <p className="type-caption text-muted-foreground">
        Read at <Instant at={now} />. The Live panel follows the feed every 5
        seconds and the page reads itself again each minute, or every{" "}
        {refreshSeconds} seconds with scripts off.
      </p>
      <nav aria-label="Panels" className="overflow-x-auto">
        <ul className="flex gap-1">
          {panelLinks.map(({ id, label }) => (
            <li key={id}>
              <a
                className="inline-block rounded-lg px-2 py-0.5 type-label whitespace-nowrap text-muted-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                href={`#${id}`}
              >
                {label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div className="grid gap-4 lg:grid-cols-2">
        <LivePanel market={market} />
        <NowPanel dashboard={dashboard} />
        <SpeedPanel dashboard={dashboard} />
        <ModelsPanel dashboard={dashboard} />
        <ToolsPanel dashboard={dashboard} />
        <CountersPanel dashboard={dashboard} />
        <ResourcesPanel dashboard={dashboard} />
        <MoneyPanel dashboard={dashboard} />
        <AlertsPanel dashboard={dashboard} />
        <KpisPanel dashboard={dashboard} />
      </div>
    </OperatorFrame>
  );
}
