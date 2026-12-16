import Link from "next/link";
import { Fragment } from "react";
import controlPlane from "@config/control-plane";
import { siteCopy } from "@config/copy";
import {
  contacts,
  outsideLinks,
  type PolicySection,
  publicPages,
  recordLink,
  recordWords,
  sectionIdOf,
  textsOf,
  typographic,
} from "@config/public-pages";
import { landingSite } from "@config/settings";
import { fillName } from "@core/turn/entry";

const { links } = publicPages.policies;
const { onThisPage } = publicPages.trust;

export function named(text: string) {
  return fillName(controlPlane, text);
}

// The day a page's words last changed.
const longDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** When a policy's words last changed, from `landingSite.pages`, by the policy's path there. */
function updatedOf(datedAs: string) {
  const page = landingSite.pages.find((each) => each.path === datedAs);
  if (page === undefined) return undefined;
  return {
    iso: page.updated,
    text: longDate.format(new Date(`${page.updated}T00:00:00Z`)),
  };
}

const mailboxes: readonly string[] = Object.values(contacts);
// Google's own policy, wherever the Limited Use statement names it (G8).
const outside = new Map<string, string>(Object.entries(outsideLinks));
const linkPattern = new RegExp(
  `(${[...mailboxes, recordWords, ...outside.keys()].map((each) => each.replaceAll(".", "\\.")).join("|")})`,
  "u"
);

/**
 * A paragraph with each contact address made a link that opens the reader's mail, each name of
 * someone else's page a link to it (`outsideLinks`), and, where `record` is given, its first
 * mention of the public record a link to that section of `/trust`.
 */
function Linked({
  text,
  record,
}: {
  readonly text: string;
  readonly record: string | undefined;
}) {
  let recordLinked = record === undefined;
  // Each address and name is said once in a paragraph, and the record linked once, so each keys
  // its link.
  return text.split(linkPattern).map((piece) => {
    if (mailboxes.includes(piece))
      return (
        <a
          className="underline underline-offset-3"
          href={`mailto:${piece}`}
          key={piece}
        >
          {piece}
        </a>
      );
    const away = outside.get(piece);
    if (away !== undefined)
      return (
        <a className="underline underline-offset-3" href={away} key={piece}>
          {piece}
        </a>
      );
    if (piece === recordWords && !recordLinked) {
      recordLinked = true;
      return (
        <Link
          className="underline underline-offset-3"
          href={record ?? "/trust"}
          key={piece}
        >
          {piece}
        </Link>
      );
    }
    return piece;
  });
}

/** Words as the page shows them: the name filled in, and typographic quotes. */
function shown(text: string) {
  return typographic(named(text));
}

/**
 * A paragraph's wrapping: "pretty", so no line ends on one word alone, except where it names an
 * address, which cannot break and would end its lines early (as on the landing site).
 */
function wrapOf(text: string) {
  return mailboxes.some((mailbox) => text.includes(mailbox))
    ? "type-supporting-body"
    : "type-supporting-body text-pretty";
}

/** One section: its lead, then its list (each item's label first, in bold), then its close. */
function PolicyPart({ section }: { readonly section: PolicySection }) {
  const { heading } = section;
  const leads = section.paragraphs ?? [];
  const items = section.items ?? [];
  // The section's first mention of the record is the link (design review 1), counted over the
  // lead, the list and the close in the order they are read (`textsOf`).
  const first = textsOf(section).findIndex((each) =>
    each.includes(recordWords)
  );
  const said = (text: string, at: number) => (
    <Linked
      record={at === first ? recordLink("/trust", heading) : undefined}
      text={shown(text)}
    />
  );
  return (
    <section className="space-y-3">
      {heading === undefined ? null : (
        <h2
          className="type-section-title scroll-mt-6"
          id={sectionIdOf(named(heading))}
        >
          {shown(heading)}
        </h2>
      )}
      {leads.map((paragraph, at) => (
        <p className={wrapOf(paragraph)} key={paragraph}>
          {said(paragraph, at)}
        </p>
      ))}
      {items.length === 0 ? null : (
        <ul className="list-disc space-y-2 pl-5">
          {items.map((item, at) => (
            <li className={wrapOf(item.text)} key={item.text}>
              {item.label === undefined ? null : (
                <>
                  <strong className="font-semibold">
                    {shown(item.label)}
                  </strong>{" "}
                </>
              )}
              {said(item.text, leads.length + at)}
            </li>
          ))}
        </ul>
      )}
      {(section.closing ?? []).map((paragraph, at) => (
        <p className={wrapOf(paragraph)} key={paragraph}>
          {said(paragraph, leads.length + items.length + at)}
        </p>
      ))}
    </section>
  );
}

/**
 * The headings of a long page, each a link to its section, as the public record lists its own
 * (`web/components/trust/statement.tsx`), so a phone reader can go straight to one.
 */
function Contents({ headings }: { readonly headings: readonly string[] }) {
  return (
    <nav aria-label={onThisPage}>
      <ul className="type-supporting-body flex flex-wrap gap-x-4 gap-y-1">
        {headings.map((heading) => (
          <li key={heading}>
            <a
              className="underline underline-offset-3"
              href={`#${sectionIdOf(named(heading))}`}
            >
              {shown(heading)}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * A policy page: its title, the day its words last changed where `landingSite.pages` dates it
 * (`datedAs`), then its sections, with the list of its headings after the opening, where it has
 * any. It links back to this deployment's record and to nothing on the landing site (OSS5).
 */
export function PolicyPage({
  title,
  sections,
  datedAs,
}: {
  readonly title: string;
  readonly sections: readonly PolicySection[];
  readonly datedAs?: string;
}) {
  const updated = datedAs === undefined ? undefined : updatedOf(datedAs);
  const headings = sections.flatMap((section) =>
    section.heading === undefined ? [] : [section.heading]
  );
  // The list follows the opening, the one section with no heading, where the page has one.
  const contents = headings.length > 1;
  const opening = sections[0]?.heading === undefined;
  return (
    <main className="mx-auto max-w-2xl space-y-6 bg-background px-4 py-8 text-foreground">
      <header className="space-y-2">
        <h1 className="type-page-title">{named(title)}</h1>
        {updated === undefined ? null : (
          <p className="type-caption text-muted-foreground">
            {named(siteCopy.updated)}{" "}
            <time dateTime={updated.iso}>{updated.text}</time>
          </p>
        )}
      </header>
      {contents && !opening ? <Contents headings={headings} /> : null}
      {sections.map((section, at) => (
        <Fragment key={section.heading ?? textsOf(section)[0]}>
          <PolicyPart section={section} />
          {contents && opening && at === 0 ? (
            <Contents headings={headings} />
          ) : null}
        </Fragment>
      ))}
      <p className="flex flex-wrap gap-x-4 type-caption text-muted-foreground">
        <Link className="underline underline-offset-3" href="/trust">
          {links.back}
        </Link>
      </p>
    </main>
  );
}
