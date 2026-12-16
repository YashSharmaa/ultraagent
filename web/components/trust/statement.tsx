import Link from "next/link";
import type { ReactNode } from "react";
import { Badge } from "@web/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@web/components/ui/table";
import { publicPages } from "@config/public-pages";
import type {
  PublicStatement,
  VendorLine,
} from "@core/compliance/public-record";
import { ownEntry } from "@core/control-plane/decide";
import type { LocationClaim } from "@core/control-plane/types";

const words = publicPages.trust;
const sections = words.sections;

function nameIn(text: string, statement: PublicStatement) {
  return text.replaceAll("{{name}}", statement.productName);
}

/** A sentence from the config, with what the statement says in its gaps. */
function filled(text: string, values: Readonly<Record<string, string>>) {
  return Object.entries(values).reduce(
    (sentence, [name, value]) => sentence.replaceAll(`{{${name}}}`, value),
    text
  );
}

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

/** A country by its name, as a person reads it: "India" for `IN`. */
export function countryName(code: string) {
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/** A place's word: a country by its name, as Privacy says it (LND19), else the page's own word. */
function placeWord(geo: string) {
  return geo.startsWith("country:")
    ? countryName(geo.slice("country:".length))
    : (ownEntry(publicPages.placeWords, geo) ?? geo);
}

function placeOf(geo: string, statement: PublicStatement) {
  return geo === "CELL"
    ? `${placeWord(geo)} (${placeWord(statement.cell.atRest)})`
    : placeWord(geo);
}

/** A vendor's location as it states it. Unknown stays unknown, and the page adds no region. */
function Place({
  claim,
  statement,
}: {
  readonly claim: LocationClaim;
  readonly statement: PublicStatement;
}) {
  return (
    <>
      {placeOf(claim.geo, statement)}
      <span className="block type-caption text-muted-foreground">
        {publicPages.firmnessWords[claim.enforcement]}
        {claim.note ? `. ${claim.note}` : ""}
      </span>
    </>
  );
}

const keeps = sections.keeps;

function trainsOn(line: VendorLine) {
  const { usesContentByDefault, disabledBy } = line.handling.training;
  const stated =
    usesContentByDefault === "unknown"
      ? keeps.trainsUnknown
      : usesContentByDefault
        ? keeps.trainsYes
        : keeps.trainsNo;
  return `${stated} ${publicPages.trainingWords[disabledBy]}`.trim();
}

function keepsContent(line: VendorLine) {
  const { defaultContentDays } = line.handling.retention;
  if (defaultContentDays === "unknown") return keeps.keepsUnknown;
  if (defaultContentDays === "no-fixed-limit") return keeps.keepsNoFixedLimit;
  return defaultContentDays === "until-deleted"
    ? keeps.keepsUntilDeleted
    : filled(keeps.keepsDays, { days: String(defaultContentDays) });
}

/** Only ever says more where a vendor's declaration says it is active for this deployment. */
function strongerTerms(line: VendorLine) {
  const { zdr } = line.handling.retention;
  if (zdr.activeForUs) {
    return zdr.carveOuts.length > 0
      ? filled(keeps.keepsNothingExcept, { except: zdr.carveOuts.join(", ") })
      : keeps.keepsNothing;
  }
  return zdr.available ? keeps.offered : keeps.notOffered;
}

/** A vendor as a person knows it, with the app it carries where that is not its own name. */
function vendorName({ handling, channels }: VendorLine) {
  const apps = channels.filter((app) => app !== handling.vendor.name);
  return apps.length === 0
    ? handling.vendor.name
    : `${handling.vendor.name} (${apps.join(", ")})`;
}

/** For a table with no column saying what for, as one vendor can be on several lines. */
function vendorAndUse(line: VendorLine) {
  return line.channels.length > 0
    ? vendorName(line)
    : `${vendorName(line)} (${publicPages.ports[line.handling.port].label})`;
}

function exceptionsOf(vendors: readonly VendorLine[]) {
  return vendors.flatMap((line) => {
    const { handling } = line;
    return [
      ...handling.namedExceptions,
      ...Object.values(handling.features).flatMap(
        (feature) => feature.namedExceptions ?? []
      ),
    ].map((exception) => ({ exception, vendor: vendorAndUse(line) }));
  });
}

function Section({
  id,
  title,
  intro,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly intro?: string;
  readonly children: ReactNode;
}) {
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3" id={id}>
      <h2 className="type-section-title" id={`${id}-title`}>
        {title}
      </h2>
      {intro === undefined ? null : (
        <p className="type-supporting-body max-w-3xl text-muted-foreground">
          {intro}
        </p>
      )}
      {children}
    </section>
  );
}

function Rows({
  head,
  children,
}: {
  readonly head: readonly string[];
  readonly children: ReactNode;
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          {head.map((name) => (
            <TableHead key={name} scope="col">
              {name}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>{children}</TableBody>
    </Table>
  );
}

function Wrapped({ children }: { readonly children: ReactNode }) {
  return (
    <TableCell className="min-w-44 whitespace-normal">{children}</TableCell>
  );
}

function ScheduleRows({
  rows,
}: {
  readonly rows: PublicStatement["retention"]["schedule"];
}) {
  return (
    <Rows head={sections.retention.columns}>
      {rows.map((row) => (
        <TableRow key={row.class}>
          <TableHead scope="row">{row.class.replaceAll("_", " ")}</TableHead>
          <Wrapped>
            {row.kept}
            {row.floors.map((floor) => (
              <span
                className="block type-caption text-muted-foreground"
                key={`${floor.class} ${floor.obligation}`}
              >
                {floor.from
                  ? filled(sections.retention.floorFrom, {
                      days: String(floor.days),
                      from: floor.from,
                      basis: floor.basis,
                    })
                  : filled(sections.retention.floor, {
                      days: String(floor.days),
                      basis: floor.basis,
                    })}
              </span>
            ))}
          </Wrapped>
          <Wrapped>{publicPages.erasureWords[row.onErasure]}</Wrapped>
          <Wrapped>{publicPages.enforcementWords[row.enforcedBy]}</Wrapped>
          <Wrapped>{row.basis}</Wrapped>
        </TableRow>
      ))}
    </Rows>
  );
}

const onThisPage = [
  ["open", sections.open.title],
  ["vendors", sections.vendors.title],
  ["locations", sections.locations.title],
  ["keeps", sections.keeps.title],
  ["exceptions", sections.exceptions.title],
  ["retention", sections.retention.title],
  ["disclosure", sections.disclosure.title],
  ["replies", sections.replies.title],
  ["injections", sections.injections.title],
  ["crisis", sections.crisis.title],
  ["subprocessors", sections.subprocessors.title],
  ["policies", sections.policies.title],
  ["google", sections.google.title],
] as const;

/** Most ports see nothing until a place opens. These do, and a person reading "ready" is told. */
function readyWords(port: string) {
  const { vendors } = publicPages.trust.sections;
  if (port === "channel") return vendors.readyCarrying;
  return port === "telemetry" || port === "anchor"
    ? vendors.readyDeployment
    : vendors.ready;
}

/**
 * The public record, and everything on it comes from the statement the running server gives or
 * from the words in `config/public-pages.ts`, which state no facts about vendors, places or
 * periods. So nothing here can claim what the config does not support.
 */
export function TrustStatement({
  statement,
}: {
  readonly statement: PublicStatement;
}) {
  const {
    vendors,
    ownSystems,
    disclosure,
    crisis,
    markets,
    retention,
    replies,
    injectionSuite,
  } = statement;
  const open = [...markets.live, ...markets.beta];
  const exceptions = exceptionsOf(vendors);
  // Google's Limited Use applies to Google's own mail, calendar, contacts, Drive and Tasks, and
  // Outlook and OneDrive serve the mail, calendar and files ports too, so the port alone does not
  // say Google is read.
  const googleInUse = vendors.some(
    ({ handling }) =>
      handling.vendor.name === "Google" &&
      ["mail", "calendar", "contacts", "files", "tasks"].includes(handling.port)
  );
  const quick = statement.quickDecisionVendors;
  const practiceOf = (practice: string) =>
    practice === sections.google.readsGoTo && quick.length > 0
      ? filled(sections.google.readsGoToWithQuick, {
          vendors: quick.join(" and "),
        })
      : nameIn(practice, statement);
  return (
    <main className="mx-auto max-w-6xl space-y-10 bg-background px-4 py-8 text-foreground">
      <header className="space-y-3">
        <h1 className="type-page-title">{nameIn(words.title, statement)}</h1>
        {words.intro.map((paragraph) => (
          <p
            className="type-supporting-body max-w-3xl text-muted-foreground"
            key={paragraph}
          >
            {paragraph}
          </p>
        ))}
        <p className="type-caption text-muted-foreground">
          {filled(words.written, {
            at: new Date(statement.generatedAt)
              .toISOString()
              .slice(0, 16)
              .replace("T", " "),
            version: statement.policyVersion,
          })}
        </p>
        <nav aria-label={words.onThisPage}>
          <ul className="type-supporting-body flex flex-wrap gap-x-4 gap-y-1">
            {onThisPage.map(([id, title]) => (
              <li key={id}>
                <a className="underline underline-offset-3" href={`#${id}`}>
                  {title}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <p className="type-supporting-body">
          <Link
            className="underline underline-offset-3"
            href="/status"
            prefetch={false}
          >
            {words.statusLink}
          </Link>
        </p>
      </header>

      <Section id="open" title={sections.open.title}>
        <p className="type-supporting-body">
          {open.length === 0
            ? sections.open.nowhere
            : filled(sections.open.opened, {
                live: markets.live.join(", ") || sections.open.nowhereYet,
                beta: markets.beta.join(", ") || sections.open.nowhereYet,
              })}
        </p>
        <p className="type-caption text-muted-foreground">
          {filled(sections.open.counts, {
            waitlist: String(markets.waitlist),
            closed: String(markets.closed),
          })}
        </p>
      </Section>

      <Section
        id="vendors"
        intro={sections.vendors.intro}
        title={sections.vendors.title}
      >
        <Rows head={sections.vendors.columns}>
          {vendors.map((line) => {
            const port = publicPages.ports[line.handling.port];
            return (
              <TableRow key={line.adapter}>
                <TableHead scope="row">{vendorName(line)}</TableHead>
                <TableCell>{port.label}</TableCell>
                <Wrapped>{nameIn(port.sees, statement)}</Wrapped>
                <TableCell>
                  <Badge
                    variant={
                      line.state === "running" ? "information" : "outline"
                    }
                  >
                    {line.state === "running"
                      ? sections.vendors.running
                      : readyWords(line.handling.port)}
                  </Badge>
                </TableCell>
              </TableRow>
            );
          })}
        </Rows>
        {ownSystems.length > 0 ? (
          <div className="space-y-2 pt-2">
            <h3 className="type-card-title">{sections.own.title}</h3>
            <p className="type-supporting-body max-w-3xl text-muted-foreground">
              {sections.own.intro}
            </p>
            <ul className="type-supporting-body list-inside list-disc">
              {[...new Set(ownSystems.map((line) => line.handling.port))].map(
                (port) => (
                  <li key={port}>
                    {publicPages.ports[port].label}:{" "}
                    {nameIn(publicPages.ports[port].sees, statement)}
                  </li>
                )
              )}
            </ul>
          </div>
        ) : null}
      </Section>

      <Section
        id="locations"
        intro={sections.locations.intro}
        title={sections.locations.title}
      >
        <p className="type-supporting-body">
          {statement.host.kind === "own_machine"
            ? // Not the hosted cell: the founders' own run says where its data is (PT3).
              nameIn(
                filled(sections.locations.ownMachine, {
                  country: countryName(statement.host.country),
                }),
                statement
              )
            : filled(sections.locations.ours, {
                atRest: placeOf(statement.cell.atRest, statement),
                cell: statement.cell.id,
                metadata: placeOf(statement.cell.metadata, statement),
              })}
        </p>
        {statement.cell.backups && statement.cell.backups.length > 0 ? (
          <p className="type-supporting-body">
            {filled(sections.locations.backups, {
              places: statement.cell.backups
                .map((target) =>
                  target.atRest
                    ? placeOf(target.atRest, statement)
                    : sections.locations.backupsUndeclared
                )
                .join(", "),
            })}
          </p>
        ) : null}
        <Rows head={sections.locations.columns}>
          {vendors.map((line) => {
            const { adapter, handling } = line;
            return (
              <TableRow key={adapter}>
                <TableHead scope="row">{vendorAndUse(line)}</TableHead>
                <Wrapped>
                  <Place claim={handling.processing} statement={statement} />
                </Wrapped>
                <Wrapped>
                  <Place claim={handling.atRest} statement={statement} />
                </Wrapped>
                <Wrapped>
                  <Place claim={handling.metadata} statement={statement} />
                </Wrapped>
                <Wrapped>
                  <Place claim={handling.humanAccess} statement={statement} />
                  {(handling.humanAccess.conditions ?? []).map((condition) => (
                    <span
                      className="block type-caption text-muted-foreground"
                      key={condition}
                    >
                      {condition}
                    </span>
                  ))}
                </Wrapped>
              </TableRow>
            );
          })}
        </Rows>
      </Section>

      <Section
        id="keeps"
        intro={sections.keeps.intro}
        title={sections.keeps.title}
      >
        {statement.noTrainingRequiredEverywhere ? (
          <p className="type-supporting-body">{sections.keeps.noTraining}</p>
        ) : null}
        {statement.zeroRetentionMarkets.length > 0 ? (
          <p className="type-supporting-body">
            {filled(keeps.zeroRetention, {
              markets: statement.zeroRetentionMarkets.join(", "),
            })}
          </p>
        ) : null}
        <Rows head={keeps.columns}>
          {vendors.map((line) => (
            <TableRow key={line.adapter}>
              <TableHead scope="row">{vendorAndUse(line)}</TableHead>
              <Wrapped>{trainsOn(line)}</Wrapped>
              <TableCell>{keepsContent(line)}</TableCell>
              <Wrapped>{strongerTerms(line)}</Wrapped>
              <Wrapped>
                {line.checks.length === 0
                  ? keeps.nothingToCheck
                  : line.checks.map(({ check, expected, at }) => (
                      <span className="block" key={check}>
                        {at
                          ? filled(keeps.checkedOn, { check, expected, at })
                          : filled(keeps.notChecked, { check, expected })}
                      </span>
                    ))}
              </Wrapped>
            </TableRow>
          ))}
        </Rows>
      </Section>

      <Section
        id="exceptions"
        intro={sections.exceptions.intro}
        title={sections.exceptions.title}
      >
        {exceptions.length === 0 ? (
          <p className="type-supporting-body text-muted-foreground">
            {sections.exceptions.none}
          </p>
        ) : (
          <Rows head={sections.exceptions.columns}>
            {exceptions.map(({ exception, vendor }) => (
              <TableRow key={`${vendor} ${exception.id} ${exception.note}`}>
                <TableHead scope="row">{vendor}</TableHead>
                <Wrapped>{publicPages.exceptionWords[exception.id]}</Wrapped>
                <Wrapped>
                  {exception.covers.length === 0
                    ? sections.exceptions.coversNothing
                    : exception.covers
                        .map((cover) => publicPages.coverWords[cover])
                        .join(", ")}
                </Wrapped>
                <Wrapped>{exception.note}</Wrapped>
              </TableRow>
            ))}
          </Rows>
        )}
      </Section>

      <Section
        id="retention"
        intro={sections.retention.intro}
        title={sections.retention.title}
      >
        <ScheduleRows rows={retention.schedule} />
        {retention.differences.length > 0 ? (
          <div className="space-y-3 pt-2">
            <h3 className="type-card-title">
              {sections.retention.differences}
            </h3>
            {retention.differences.map(({ market, rows }) => (
              <div className="space-y-1" key={market}>
                <h4 className="type-label">{market}</h4>
                <ScheduleRows rows={rows} />
              </div>
            ))}
          </div>
        ) : null}
      </Section>

      <Section
        id="disclosure"
        intro={sections.disclosure.intro}
        title={sections.disclosure.title}
      >
        <dl className="type-supporting-body grid gap-x-6 gap-y-2 sm:grid-cols-[minmax(0,20rem)_1fr]">
          <dt className="text-muted-foreground">{sections.disclosure.first}</dt>
          <dd>{disclosure.first}</dd>
          <dt className="text-muted-foreground">{sections.disclosure.daily}</dt>
          <dd>{disclosure.daily}</dd>
          <dt className="text-muted-foreground">
            {filled(sections.disclosure.reminder, {
              hours: String(disclosure.reminderAfterHours),
            })}
          </dt>
          <dd>{disclosure.reminder}</dd>
          <dt className="text-muted-foreground">
            {sections.disclosure.sincere}
          </dt>
          <dd>{disclosure.sincere}</dd>
          <dt className="text-muted-foreground">{sections.disclosure.group}</dt>
          <dd>{disclosure.groupNote}</dd>
        </dl>
        {disclosure.ownWording.length > 0 ? (
          <p className="type-caption text-muted-foreground">
            {filled(sections.disclosure.ownWording, {
              markets: disclosure.ownWording.join(", "),
            })}
          </p>
        ) : null}
      </Section>

      <Section id="replies" title={sections.replies.title}>
        <div className="type-supporting-body max-w-3xl space-y-2">
          <p>{sections.replies.read}</p>
          <p>{sections.replies.followUps}</p>
        </div>
        <p className="max-w-3xl type-caption text-muted-foreground">
          {replies.readFor.length === 0 && replies.followUps.length === 0
            ? sections.replies.offEverywhere
            : [
                replies.readFor.length > 0
                  ? filled(sections.replies.readIn, {
                      markets: replies.readFor.join(", "),
                    })
                  : undefined,
                replies.followUps.length > 0
                  ? filled(sections.replies.followUpsIn, {
                      markets: replies.followUps.join(", "),
                    })
                  : undefined,
              ]
                .filter((line) => line !== undefined)
                .join(" ")}
        </p>
      </Section>

      <Section id="injections" title={sections.injections.title}>
        <div className="type-supporting-body max-w-3xl space-y-2">
          <p>{sections.injections.body}</p>
          <p>
            {filled(sections.injections.counts, {
              attacks: String(injectionSuite.attacks),
              kinds: String(injectionSuite.kinds),
              pitchEmails: String(injectionSuite.pitchEmails),
              cases: injectionSuite.generatedCases.toLocaleString("en"),
              pairs: injectionSuite.pairs.toLocaleString("en"),
            })}
          </p>
          <p>
            {filled(sections.injections.actions, {
              actions: String(injectionSuite.actions),
              unasked: String(injectionSuite.actionsUnasked),
            })}
          </p>
        </div>
        <p className="max-w-3xl type-caption text-muted-foreground">
          {injectionSuite.openGaps === 0
            ? sections.injections.noGaps
            : filled(sections.injections.gaps, {
                gaps: String(injectionSuite.openGaps),
              })}
        </p>
      </Section>

      <Section id="crisis" title={crisis.heading}>
        <div className="type-supporting-body max-w-3xl space-y-2">
          {crisis.body.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </div>
        <p className="type-caption text-muted-foreground">
          <Link
            className="underline underline-offset-3"
            href={statement.pages.crisisProtocol}
          >
            {sections.crisis.ownPage}
          </Link>
        </p>
        <h3 className="type-card-title">{sections.crisis.lines}</h3>
        <ul className="type-supporting-body list-inside list-disc">
          {crisis.lines.map(({ resource, markets: where }) => (
            <li key={resource}>
              {resource}: {where.join(", ")}
            </li>
          ))}
        </ul>
        {crisis.marketsWithNoLine > 0 ? (
          <p className="type-caption text-muted-foreground">
            {filled(sections.crisis.noLine, {
              count: String(crisis.marketsWithNoLine),
            })}
          </p>
        ) : null}
      </Section>

      <Section
        id="subprocessors"
        intro={sections.subprocessors.intro}
        title={sections.subprocessors.title}
      >
        <Rows head={sections.subprocessors.columns}>
          {vendors.map((line) => {
            const { adapter, handling } = line;
            return (
              <TableRow key={adapter}>
                <TableHead scope="row">{vendorName(line)}</TableHead>
                <Wrapped>{handling.vendor.legalEntity}</Wrapped>
                <TableCell>
                  {handling.vendor.parentJurisdiction === "UNKNOWN"
                    ? sections.subprocessors.notStated
                    : handling.vendor.parentJurisdiction}
                </TableCell>
                <TableCell>{publicPages.ports[handling.port].label}</TableCell>
                <TableCell>
                  {handling.dpa.signed
                    ? sections.subprocessors.signed
                    : handling.dpa.url
                      ? sections.subprocessors.published
                      : sections.subprocessors.noAgreement}
                </TableCell>
                <TableCell>
                  {handling.subProcessors.listUrl ? (
                    <a
                      className="underline underline-offset-3"
                      href={handling.subProcessors.listUrl}
                      rel="noreferrer"
                    >
                      {sections.subprocessors.readIt}
                    </a>
                  ) : (
                    sections.subprocessors.noList
                  )}
                </TableCell>
                <TableCell>{handling.subProcessors.lastReviewed}</TableCell>
                <TableCell>{handling.reviewBy}</TableCell>
              </TableRow>
            );
          })}
        </Rows>
        <p className="type-supporting-body max-w-3xl">
          {sections.subprocessors.built}
        </p>
        {(statement.cell.infrastructure ?? []).map((role) => (
          <p className="type-supporting-body max-w-3xl" key={role}>
            {sections.subprocessors.byRole[role]}
          </p>
        ))}
        <p className="type-supporting-body max-w-3xl">
          {sections.subprocessors.unnamed}
        </p>
      </Section>

      <Section
        id="policies"
        intro={nameIn(sections.policies.intro, statement)}
        title={sections.policies.title}
      >
        <ul className="type-supporting-body list-inside list-disc">
          <li>
            <Link
              className="underline underline-offset-3"
              href="/trust/privacy"
            >
              {sections.policies.privacy}
            </Link>
          </li>
          <li>
            <Link
              className="underline underline-offset-3"
              href={statement.pages.terms}
            >
              {sections.policies.terms}
            </Link>
          </li>
          <li>
            <Link
              className="underline underline-offset-3"
              href={statement.pages.healthPolicy}
            >
              {sections.policies.health}
            </Link>
          </li>
        </ul>
      </Section>

      <Section id="google" title={sections.google.title}>
        <p className="type-supporting-body max-w-3xl">
          {nameIn(sections.google.statement, statement)}
        </p>
        <ul className="type-supporting-body max-w-3xl list-disc space-y-1 pl-5">
          {sections.google.practices.map((practice) => (
            <li key={practice}>{practiceOf(practice)}</li>
          ))}
        </ul>
        <p className="max-w-3xl type-caption text-muted-foreground">
          {googleInUse ? sections.google.inUse : sections.google.notInUse}
        </p>
      </Section>
    </main>
  );
}
