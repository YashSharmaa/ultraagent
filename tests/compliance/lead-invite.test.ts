/**
 * A waitlist lead's own link (WLA1, WLA2, WLA9), on the real config with made-up standings: the
 * place it gives at proof goes only where the number's own market takes its own testers, its places
 * are not stopped and no rail that moves money is open, never bounded by the market's own invite cap,
 * and read as the founders' own place under the file's one ceiling; and an email domain is blocked
 * with its subdomains, never a look-alike.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { railsOpenIn } from "@core/control-plane/decide";
import { waitlistInvite } from "@config/settings";
import {
  givenByFounders,
  inviteHours,
  leadGrantRefusal,
  leadIssuer,
} from "@core/beta/invite";
import {
  domainOfEmail,
  isBlockableDomain,
  isUnderDomain,
} from "@core/portal/form";

type Status = "internal" | "beta" | "waitlist" | "live";

const now = Date.parse("2026-12-12T12:00:00Z");

/** Australia at the given standing, with nothing in its way unless a test puts it there. */
function worldWith(
  au: Status,
  change: {
    readonly holds?: boolean;
    readonly stopped?: boolean;
    readonly rails?: boolean;
    readonly cap?: number;
  } = {}
) {
  const markets = controlPlane.markets;
  const auMarket = markets.au;
  if (!auMarket) throw new Error("no au market");
  return {
    plane: {
      ...controlPlane,
      markets: {
        ...markets,
        au: {
          ...auMarket,
          status: au,
          regimes: ["iso27001"],
          holds:
            change.holds === true
              ? [
                  {
                    id: "test-hold",
                    ceiling: "waitlist" as const,
                    reason: "A hold for the test.",
                  },
                ]
              : [],
          features: {
            ...auMarket.features,
            paymentRails: change.rails === true,
          },
          payments:
            change.rails === true
              ? { ...auMarket.payments, railsAt: [au] }
              : auMarket.payments,
          beta: {
            ...auMarket.beta,
            inviteCap: change.cap ?? 0,
            placesStopped: change.stopped === true,
          },
        },
      },
    },
    now,
  };
}

const refusal = (world: ReturnType<typeof worldWith>) =>
  leadGrantRefusal({
    world,
    market: "au",
    railsOn: railsOpenIn(world.plane, "au"),
  });

describe("the place a lead's own link gives at proof (WLA2)", () => {
  it("is given where the number's own market takes its own testers, whatever its invite cap", () => {
    expect(refusal(worldWith("internal"))).toBeUndefined();
    expect(refusal(worldWith("beta"))).toBeUndefined();
    // A cap of nought refuses a code (LB2), and never a lead's place: the file's ceiling bounds it.
    expect(refusal(worldWith("internal", { cap: 0 }))).toBeUndefined();
  });

  it("is refused where the market takes no testers, or a hold is on it: no market is raised and no seat made", () => {
    for (const status of ["waitlist", "live"] as const) {
      expect(refusal(worldWith(status))).toBe("beta.market_closed_to_testers");
    }
    expect(refusal(worldWith("internal", { holds: true }))).toBe(
      "beta.market_closed_to_testers"
    );
  });

  it("is refused where its places are stopped, or a rail that moves money is open", () => {
    expect(refusal(worldWith("internal", { stopped: true }))).toBe(
      "beta.places_stopped"
    );
    expect(refusal(worldWith("internal", { rails: true }))).toBe(
      "beta.rails_on"
    );
  });

  it("is the founders' own place, bounded by the one ceiling, one a lead", () => {
    const issuer = leadIssuer("ab".repeat(16));
    expect(issuer).toBe(`lead:${"ab".repeat(8)}`);
    expect(
      givenByFounders({
        market: "au",
        expiresAt: now + 1000,
        acceptedAt: undefined,
        revokedAt: undefined,
        issuedBy: issuer,
      })
    ).toBe(true);
    expect(
      givenByFounders({
        market: "au",
        expiresAt: now + 1000,
        acceptedAt: undefined,
        revokedAt: undefined,
        issuedBy: "friends:0123456789abcdef",
      })
    ).toBe(false);
  });

  it("lasts as long as a code may, and 168 hours unless a founder says otherwise", () => {
    expect(waitlistInvite.usualHours).toBe(168);
    expect(waitlistInvite.mostHours).toBe(inviteHours.most);
  });
});

describe("an email domain a founder blocks (WLA9)", () => {
  it("takes its subdomains and never a look-alike", () => {
    expect(isUnderDomain("corp.example", "corp.example")).toBe(true);
    expect(isUnderDomain("mail.corp.example", "corp.example")).toBe(true);
    expect(isUnderDomain("Mail.Corp.Example", "corp.example")).toBe(true);
    expect(isUnderDomain("notcorp.example", "corp.example")).toBe(false);
    expect(isUnderDomain("corp.example.net", "corp.example")).toBe(false);
  });

  it("reads an address's domain, lower case", () => {
    expect(domainOfEmail("Someone@Mail.Corp.Example")).toBe(
      "mail.corp.example"
    );
    expect(domainOfEmail("nobody")).toBeUndefined();
  });

  it("is a hostname with at least one dot, at most 253 characters", () => {
    expect(isBlockableDomain("corp.example")).toBe(true);
    expect(isBlockableDomain("mail.corp-1.example")).toBe(true);
    for (const bad of [
      "localhost",
      "corp..example",
      "-corp.example",
      "corp.example-",
      "corp example",
      "someone@corp.example",
      `${"a".repeat(64)}.example`,
      `${"abcdefghi.".repeat(26)}example`,
    ]) {
      expect(isBlockableDomain(bad)).toBe(false);
    }
  });

  it("never names a personal-mail domain as one a founder may block", () => {
    for (const personal of waitlistInvite.personalDomains) {
      expect(isBlockableDomain(personal)).toBe(true);
    }
    expect(waitlistInvite.personalDomains).toContain("gmail.com");
  });
});
