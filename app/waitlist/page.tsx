import type { Metadata } from "next";
import Link from "next/link";
import { Alert, AlertDescription } from "@web/components/ui/alert";
import { Button } from "@web/components/ui/button";
import { Input } from "@web/components/ui/input";
import { Label } from "@web/components/ui/label";
import { WorldMascot } from "@web/components/world/mascot";
import controlPlane from "@config/control-plane";
import { fillName } from "@core/turn/entry";

const { copy } = controlPlane;
const page = copy.waitlistPage;
const lead = copy.waitlistLead;

function named(text: string) {
  return fillName(controlPlane, text);
}

export const metadata: Metadata = {
  title: named(page.heading),
};

/**
 * One of the page's own lines, or nothing, and whether it answers the landing site's form (a
 * `lead_` result, JWL7). What the address says is never shown.
 */
function resultOf(raw: string | string[] | undefined) {
  const result = Array.isArray(raw) ? raw[0] : raw;
  const fromLead = Object.entries(lead.results).find(
    ([key]) => `lead_${key}` === result
  );
  if (fromLead) {
    return { words: fromLead[1], joined: fromLead[0] === "joined", lead: true };
  }
  const words = Object.entries(page.results).find(
    ([key]) => key === result
  )?.[1];
  return words === undefined
    ? undefined
    : { words, joined: words === page.results.joined, lead: false };
}

/**
 * Where a waitlist decline points. A person's own number is asked only at / and /i/<invite>
 * (sign-up), /account/signin, /waitlist, and once in a chat's first contact through the channel's
 * share-my-number button (`agent/lib/messaging/onboarding.ts`), and the waitlist's consent only at
 * /waitlist, in the sign-up page's own waitlist box (OBW2), and in the landing site's form, which
 * posts `POST /waitlist/lead` (JWL1, JWL5), because
 * asking in a thread is itself marketing in some places (decision 24). What
 * is typed here reaches `join` or `leave`, and only `join` for a place that keeps a list stores
 * anything. It works with no script at all.
 */
export default async function WaitlistPage({
  searchParams,
}: PageProps<"/waitlist">) {
  const result = resultOf((await searchParams).result);
  // A place kept on the list: the mascot, content, above the line that says so (LND3).
  const joined = result?.joined === true;
  // An answer to the landing site's form asks for no number on top (cold check W13).
  const forNumber = result?.lead !== true;
  return (
    <main className="flex items-center justify-center bg-background px-5 py-10 text-foreground">
      <section className="w-full max-w-md space-y-8">
        <div className="space-y-4">
          <h1 className="type-page-title">{named(page.heading)}</h1>
          {joined ? <WorldMascot pose="rest" /> : null}
          {result === undefined ? null : (
            <Alert>
              <AlertDescription>
                {named(result.words)}
                {result.lead ? (
                  <>
                    {" "}
                    <Link className="underline underline-offset-3" href="/">
                      {named(lead.backLink)}
                    </Link>
                  </>
                ) : null}
              </AlertDescription>
            </Alert>
          )}
          {forNumber
            ? page.body.map((paragraph) => (
                <p
                  key={paragraph}
                  className="type-supporting-body text-muted-foreground"
                >
                  {named(paragraph)}
                </p>
              ))
            : null}
        </div>
        {forNumber ? (
          <form action="/waitlist/join" className="space-y-4" method="post">
            <div className="space-y-2">
              <Label htmlFor="waitlist-number">{page.numberLabel}</Label>
              <Input
                aria-describedby="waitlist-number-hint"
                autoComplete="tel"
                id="waitlist-number"
                name="number"
                required
                type="tel"
              />
              <p
                className="type-caption text-muted-foreground"
                id="waitlist-number-hint"
              >
                {page.numberHint}
              </p>
            </div>
            {/* Optional, and nothing is kept when it is left blank (CBT8). */}
            <div className="space-y-2">
              <Label htmlFor="waitlist-email">{page.emailLabel}</Label>
              <Input
                aria-describedby="waitlist-email-hint"
                autoComplete="email"
                id="waitlist-email"
                maxLength={254}
                name="email"
                type="email"
              />
              <p
                className="type-caption text-muted-foreground"
                id="waitlist-email-hint"
              >
                {page.emailHint}
              </p>
            </div>
            <div className="flex items-start gap-2">
              <input
                className="mt-0.5 size-4 shrink-0 accent-primary"
                id="waitlist-consent"
                name="consent"
                required
                type="checkbox"
                value="yes"
              />
              <Label
                className="type-supporting-body"
                htmlFor="waitlist-consent"
              >
                {named(page.consent)}
              </Label>
            </div>
            <Button type="submit">{page.join}</Button>
          </form>
        ) : null}
        {/* Leaving is the second thing this screen does, so it waits behind its own heading. */}
        <details>
          <summary className="type-supporting-body">
            <h2 className="type-supporting-body">{page.leaveHeading}</h2>
          </summary>
          <form
            action="/waitlist/leave"
            className="space-y-4 pt-3"
            method="post"
          >
            <div className="space-y-2">
              <Label htmlFor="waitlist-leave-number">{page.leaveLabel}</Label>
              <Input
                autoComplete="tel"
                id="waitlist-leave-number"
                name="number"
                required
                type="tel"
              />
            </div>
            <Button type="submit" variant="outline">
              {page.leave}
            </Button>
          </form>
        </details>
        {/* The landing site's list keeps an email, and leaving it is as easy (JWL8). */}
        <details>
          <summary className="type-supporting-body">
            <h2 className="type-supporting-body">{lead.leaveHeading}</h2>
          </summary>
          <form
            action="/waitlist/lead/leave"
            className="space-y-4 pt-3"
            method="post"
          >
            <div className="space-y-2">
              <Label htmlFor="waitlist-leave-email">{lead.leaveLabel}</Label>
              <Input
                autoComplete="email"
                id="waitlist-leave-email"
                maxLength={254}
                name="email"
                required
                type="email"
              />
            </div>
            <Button type="submit" variant="outline">
              {lead.leave}
            </Button>
          </form>
        </details>
        <p className="type-caption text-muted-foreground">
          <Link className="underline underline-offset-3" href="/trust">
            {page.handledLink}
          </Link>
        </p>
      </section>
    </main>
  );
}
