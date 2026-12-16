import Link from "next/link";
import type { ReactNode } from "react";
import { Button } from "@web/components/ui/button";
import { cn } from "@web/components/class-names";
import controlPlane from "@config/control-plane";
import { firingBanner } from "../_lib/banner";
import type { OperatorView } from "../_lib/view";

const sections: readonly {
  readonly view: OperatorView;
  readonly href: string;
  readonly label: string;
}[] = [
  { view: "overview", href: "/ops", label: "Overview" },
  { view: "dashboard", href: "/ops/dashboard", label: "Dashboard" },
  { view: "markets", href: "/ops/markets", label: "Markets" },
  { view: "adapters", href: "/ops/adapters", label: "Adapters" },
  { view: "decisions", href: "/ops/decisions", label: "Decisions" },
  { view: "audit", href: "/ops/audit", label: "Audit" },
  { view: "traces", href: "/ops/traces", label: "Traces" },
  { view: "slo", href: "/ops/slo", label: "SLOs" },
  { view: "portal", href: "/ops/portal", label: "Sign-up" },
  { view: "waitlist", href: "/ops/waitlist", label: "Waitlist" },
  { view: "cost", href: "/ops/cost", label: "Cost" },
  { view: "incidents", href: "/ops/incidents", label: "Incidents" },
  { view: "rights", href: "/ops/rights", label: "Rights" },
  { view: "prompts", href: "/ops/prompts", label: "Prompts" },
  { view: "feedback", href: "/ops/feedback", label: "Feedback" },
];

/**
 * The frame of every console page. Links do not prefetch, because rendering a page writes a row
 * on the ledger, and a row should mean someone looked. Nothing here needs a script: the nav and
 * the sign-out are a link and a form, and the first key press reaches the skip link. While an
 * alert page fires, a banner names its rule and scope, as codes (decision OV13). A page may
 * be shown dark, as the dashboard is when asked, by the same tokens the rest of the app's dark
 * look uses; with no script, the address says which.
 */
export function OperatorFrame({
  current,
  title,
  note,
  theme = "light",
  children,
}: {
  readonly current: OperatorView;
  readonly title: string;
  readonly note?: string;
  readonly theme?: "light" | "dark";
  readonly children: ReactNode;
}) {
  const { pages } = firingBanner();
  return (
    <div
      className={cn(
        "min-h-svh bg-background text-foreground",
        theme === "dark" ? "dark scheme-dark" : "scheme-light"
      )}
      data-theme={theme}
    >
      <a
        className="sr-only type-label focus:not-sr-only focus:inline-block focus:rounded-lg focus:bg-background focus:px-3 focus:py-2 focus:ring-3 focus:ring-ring/50"
        href="#operator-main"
      >
        Skip to the page
      </a>
      <header className="border-b">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3">
          <p className="type-label">
            {controlPlane.product.name} operator console. Read only, but for a
            founder&apos;s prompt changes and changes to the waitlist.
          </p>
          <form action="/ops/session" method="post">
            <input name="intent" type="hidden" value="sign_out" />
            <Button size="sm" type="submit" variant="outline">
              Sign out
            </Button>
          </form>
        </div>
        <nav
          aria-label="Console sections"
          className="mx-auto max-w-7xl overflow-x-auto px-4 pb-2"
        >
          <ul className="flex gap-1">
            {sections.map(({ view, href, label }) => (
              <li key={view}>
                <Link
                  aria-current={view === current ? "page" : undefined}
                  className={cn(
                    "inline-block rounded-lg px-2.5 py-1 type-label whitespace-nowrap outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                    view === current ? "bg-muted" : "text-muted-foreground"
                  )}
                  href={href}
                  prefetch={false}
                >
                  {label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </header>
      {pages.length === 0 ? null : (
        <div
          className="border-b border-destructive/40 bg-destructive/10"
          role="alert"
        >
          <p className="mx-auto max-w-7xl px-4 py-2 type-label">
            Alert page firing:{" "}
            {pages.map((page) => `${page.rule} in ${page.scope}`).join(", ")}.
            See pnpm ctl alerts.
          </p>
        </div>
      )}
      <main
        className="mx-auto max-w-7xl space-y-6 px-4 py-6 focus:outline-none"
        id="operator-main"
        tabIndex={-1}
      >
        <div className="space-y-1">
          <h1 className="type-page-title">{title}</h1>
          {note === undefined ? null : (
            <p className="type-supporting-body max-w-3xl text-muted-foreground">
              {note}
            </p>
          )}
        </div>
        {children}
      </main>
    </div>
  );
}
